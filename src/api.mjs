/**
 * 三条只读/半只读路由。宿主侧纪律（照抄 dsh-product-insight 踩出来的经验）：
 *   · 只认回环来源、只收 POST、body 上限 64 KiB；
 *   · 不用 `ctx.get` 一次定生死、整段读 `ctx.inject` 包在 try 里（动态包门面读未暴露属性会抛）；
 *   · 抛异常一律转成 `{ ok: false, error }`，绝不让宿主进程见到未捕获异常。
 */

import path from 'node:path';

import { assembleState } from './state.mjs';
import { writeSnapshot } from './snapshot.mjs';
import {
  declaredDependencies,
  listOperations,
  normalizeHostPackageManager,
  planPluginUpgrade,
  planRollback,
  readLockState,
  recordExternalOperation,
  resolvePackageManager,
  runPlan,
} from './execute.mjs';

export const STATE_PATH = '/dsh-upgrade-steward/state';
export const SNAPSHOT_PATH = '/dsh-upgrade-steward/snapshot';
export const PLAN_PATH = '/dsh-upgrade-steward/plan';
export const EXECUTE_PATH = '/dsh-upgrade-steward/execute';
export const BATCH_PATH = '/dsh-upgrade-steward/batch';
export const OPERATIONS_PATH = '/dsh-upgrade-steward/operations';
export const ROLLBACK_PATH = '/dsh-upgrade-steward/rollback';
export const RECORD_PATH = '/dsh-upgrade-steward/record';
export const SERVICES_PATH = '/dsh-upgrade-steward/services';
// 工作台（官方桌面版）升级：feed 判定 → 下载安装包 → 启动安装器
export const WORKBENCH_PLAN_PATH = '/dsh-upgrade-steward/workbench/plan';
export const WORKBENCH_DOWNLOAD_PATH = '/dsh-upgrade-steward/workbench/download';
export const WORKBENCH_INSTALL_PATH = '/dsh-upgrade-steward/workbench/install';

function writeJson(res, status, payload) {
  const text = JSON.stringify(payload);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(text),
    'cache-control': 'no-store',
  });
  res.end(text);
}

export function isLoopbackRequest(req) {
  const address = req?.socket?.remoteAddress;
  return address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1';
}

async function readJsonBody(req, res, limitBytes = 64 * 1024) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limitBytes) {
      writeJson(res, 413, { ok: false, error: '请求体过大' });
      return null;
    }
    chunks.push(chunk);
  }
  const text = Buffer.concat(chunks).toString('utf8').trim();
  if (!text) return {};
  try {
    const parsed = JSON.parse(text);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    writeJson(res, 400, { ok: false, error: '请求体不是 JSON' });
    return null;
  }
}

function guarded(handler) {
  return {
    kind: 'exact',
    // DSH >= 0.2.3 的路由准入：宿主要求会话凭据并做来源检查，不再只靠 handler 自查。
    auth: 'required',
    path: handler.path,
    async handler(req, res) {
      try {
        if (!isLoopbackRequest(req)) return writeJson(res, 403, { ok: false, error: '只允许本机访问' });
        if (req.method !== 'POST') return writeJson(res, 405, { ok: false, error: '只支持 POST' });
        const body = await readJsonBody(req, res);
        if (body === null) return;
        const payload = await handler.run(body);
        writeJson(res, 200, payload);
      } catch (error) {
        writeJson(res, 500, { ok: false, error: `内部错误：${error?.message ?? String(error)}` });
      }
    },
  };
}

export function createRoutes({ paths, config, ctx = null }) {
  const cardsFile = config?.cardsFile || null;
  const timeoutMs = Number.isFinite(config?.requestTimeoutMs) ? config.requestTimeoutMs : 15000;
  const options = { paths, config, ctx };

  const state = guarded({
    path: STATE_PATH,
    run: async (body) => {
      // 面板没选择目标版本时传空 = 用当前版本（这是"没选择则默认当前版本"那条需求）
      const target = typeof body?.target === 'string' && body.target.trim() ? body.target.trim() : null;
      // 点「重新检查」时带 refresh：绕过 30 分钟的 npm 缓存，刚发的版本立刻可见
      const refresh = body?.refresh === true;
      return assembleState({ paths, target, timeoutMs, cardsFile, refresh });
    },
  });

  const snapshot = guarded({
    path: SNAPSHOT_PATH,
    run: async () => {
      const info = await assembleState({ paths, target: null, timeoutMs, cardsFile });
      if (!info.ok || !info.host?.version) {
        return { ok: false, error: '读不到工作台版本，拒绝写一份没用的快照' };
      }
      const record = writeSnapshot(paths.stateDir, {
        host: { version: info.host.version, source: info.host.source, installDir: info.host.installDir },
        shell: info.shell,
        target: info.target,
        coverage: { from: info.coverage.from, to: info.coverage.to, covered: info.coverage.covered, total: info.coverage.total },
        plugins: (info.plugins ?? []).map((plugin) => ({
          name: plugin.name,
          version: plugin.installed,
          listed: plugin.listed,
          peers: plugin.peers,
        })),
        profileDir: paths.profileDir,
        dshHome: paths.dshHome,
      });
      return { ok: true, ...record, snapshotDir: path.basename(record.dir) };
    },
  });

  // ---- v0.2.0 执行器：plan 只回答"会跑什么"，execute 才真的动手（必须带 confirm: true）----
  const allowedFor = () => declaredDependencies(paths.profileDir);
  // 官方桌面版不往 PATH 里放 pnpm，但宿主 profile 上下文里公布了一条 `{ command, args, env }`
  // —— 市场就是拿它装插件的；我们走同一条，才能"按版本装回旧版"。
  const hostSpawnOf = () => {
    const ctx = options.ctx;
    if (!ctx || typeof ctx.get !== 'function') return null;
    for (const name of ['profileContext', 'packageManager']) {
      try {
        const spec = name === 'profileContext'
          ? (ctx.get(name)?.packageManager ?? null)
          : ctx.get(name);
        const normalized = normalizeHostPackageManager(spec);
        if (normalized) return normalized;
      } catch (error) {
        // 动态包门面读不到属性会抛；继续试下一个来源
      }
    }
    return null;
  };

  const plan = guarded({
    path: PLAN_PATH,
    run: async (body) => {
      const result = planPluginUpgrade({
        profileDir: paths.profileDir,
        name: body?.name,
        to: body?.to,
        from: typeof body?.from === 'string' ? body.from : null,
        allowed: null,
      });
      if (!result.ok) return { ok: false, error: result.error };
      const { previewCommand } = await import('./execute.mjs');
      const hostSpawn = hostSpawnOf();
      const manager = resolvePackageManager({ hostSpawn, env: process.env });
      return {
        ok: true,
        plan: result.plan,
        command: previewCommand(result.plan, { hostSpawn }),
        pnpm: { found: manager.found, source: manager.source, file: manager.file },
        lock: readLockState(paths.stateDir),
        warning: manager.found
          ? (manager.source === '宿主'
            ? '执行会真的改这个 profile 的 node_modules（走宿主公布的那条包管理器命令）；装完仍需完全重启才生效'
            : '执行会真的改这个 profile 的 node_modules；DSH 运行期间 pnpm 可能卡在重命名重试（装完仍需完全重启才生效）')
          : '找不到宿主包管理器，也没有 pnpm：现在只能预检，升级会被拒绝（不自动去装包管理器）',
      };
    },
  });

  const execute = guarded({
    path: EXECUTE_PATH,
    run: async (body) => {
      if (body?.confirm !== true) return { ok: false, error: '需要 confirm: true（界面上是第二次确认）' };
      if (config?.enableExecute === false) return { ok: false, error: '配置里关掉了执行器（enableExecute: false）' };
      const result = planPluginUpgrade({
        profileDir: paths.profileDir,
        name: body?.name,
        to: body?.to,
        from: typeof body?.from === 'string' ? body.from : null,
        allowed: null,
      });
      if (!result.ok) return { ok: false, error: result.error };
      const outcome = await runPlan(result.plan, { stateDir: paths.stateDir, env: process.env, hostSpawn: hostSpawnOf() });
      if (outcome.ok) {
        return { ok: true, operation: outcome.operation, restartHint: '装完了：完全退出 DSH 再启动才生效' };
      }
      return { ok: false, error: outcome.error ?? '操作失败', operation: outcome.operation ?? null };
    },
  });

  // 批量升级：逐条跑同一个执行器（每条自己的日志、自己的锁），一条失败不影响后面
  const batch = guarded({
    path: BATCH_PATH,
    run: async (body) => {
      if (body?.confirm !== true) return { ok: false, error: '需要 confirm: true（界面上是第二次确认）' };
      if (config?.enableExecute === false) return { ok: false, error: '配置里关掉了执行器（enableExecute: false）' };
      const items = Array.isArray(body?.items) ? body.items.slice(0, 20) : [];
      if (!items.length) return { ok: false, error: '没有要升级的项' };
      const results = [];
      for (const item of items) {
        const planned = planPluginUpgrade({
          profileDir: paths.profileDir,
          name: item?.name,
          to: item?.to,
          from: typeof item?.from === 'string' ? item.from : null,
          allowed: null,
        });
        if (!planned.ok) {
          results.push({ name: item?.name ?? null, ok: false, error: planned.error });
          continue;
        }
        const outcome = await runPlan(planned.plan, {
          stateDir: paths.stateDir,
          env: process.env,
          hostSpawn: hostSpawnOf(),
        });
        results.push({
          name: planned.plan.name,
          from: planned.plan.from ?? null,
          to: planned.plan.to,
          ok: outcome.ok === true,
          error: outcome.ok ? null : (outcome.error ?? '失败'),
          operationId: outcome.operation?.id ?? null,
        });
      }
      const done = results.filter((item) => item.ok).length;
      return {
        ok: done === results.length,
        done,
        failed: results.length - done,
        results,
        restartHint: '全部装完后完全退出 DSH 再启动才生效',
      };
    },
  });

  const operations = guarded({    path: OPERATIONS_PATH,
    run: async () => ({
      ok: true,
      lock: readLockState(paths.stateDir),
      operations: listOperations(paths.stateDir, 20),
    }),
  });

  const rollback = guarded({
    path: ROLLBACK_PATH,
    run: async (body) => {
      if (body?.confirm !== true) return { ok: false, error: '需要 confirm: true' };
      const id = typeof body?.id === 'string' ? body.id : '';
      const record = listOperations(paths.stateDir, 200).find((item) => item.id === id);
      const result = planRollback(paths.profileDir, record, allowedFor());
      if (!result.ok) return { ok: false, error: result.error };
      const outcome = await runPlan(result.plan, { stateDir: paths.stateDir, env: process.env, hostSpawn: hostSpawnOf() });
      return outcome.ok
        ? { ok: true, operation: outcome.operation, restartHint: '回退完成：完全退出 DSH 再启动才生效' }
        : { ok: false, error: outcome.error ?? '回退失败', operation: outcome.operation ?? null };
    },
  });

  // 市场通道升级成功后补记一条日志（别人替我做的升级，也要能回退）
  const record = guarded({
    path: RECORD_PATH,
    run: async (body) => {
      if (config?.enableExecute === false) return { ok: false, error: '配置里关掉了执行器（enableExecute: false）' };
      const result = recordExternalOperation(paths.stateDir, {
        name: body?.name,
        from: typeof body?.from === 'string' ? body.from : null,
        to: body?.to,
        profileDir: paths.profileDir,
      });
      return result.ok ? result : { ok: false, error: result.error };
    },
  });

  // ---- 工作台升级（官方桌面版）：只认官方 feed，只有 feed 上的版本才下载 ----
  const workbenchPlan = guarded({
    path: WORKBENCH_PLAN_PATH,
    run: async (body) => {
      const { fetchFeed, planWorkbench, resolveDownloadDir } = await import('./workbench.mjs');
      const installed = (await assembleState({ paths, target: null, timeoutMs, cardsFile })).host?.version ?? null;
      const feedResult = await fetchFeed({ channel: 'stable' });
      if (!feedResult.ok) return { ok: false, error: feedResult.error };
      const to = typeof body?.to === 'string' && body.to.trim() ? body.to.trim() : null;
      const planned = planWorkbench({ installedVersion: installed, feed: feedResult.feed, to });
      if (!planned.ok) return { ok: false, error: planned.error };
      return {
        ok: true,
        installed,
        plan: planned.plan,
        note: planned.plan.newer
          ? '官方稳定通道有这个版本：可以下载安装包'
          : planned.plan.same
            ? '已经是官方稳定通道的最新版；也可以重装一次'
            : '装的是比稳定通道还新的版本（比如预发布），稳定通道没有更新的可升',
        downloadDir: resolveDownloadDir(),
      };
    },
  });

  const workbenchDownload = guarded({
    path: WORKBENCH_DOWNLOAD_PATH,
    run: async (body) => {
      if (body?.confirm !== true) return { ok: false, error: '需要 confirm: true（下载 300MB 安装包前要明确同意）' };
      const { fetchFeed, planWorkbench, downloadInstaller, resolveDownloadDir } = await import('./workbench.mjs');
      const installed = (await assembleState({ paths, target: null, timeoutMs, cardsFile })).host?.version ?? null;
      const feedResult = await fetchFeed({ channel: 'stable' });
      if (!feedResult.ok) return { ok: false, error: feedResult.error };
      const planned = planWorkbench({ installedVersion: installed, feed: feedResult.feed, to: body?.to ?? null });
      if (!planned.ok) return { ok: false, error: planned.error };
      const outcome = await downloadInstaller(planned.plan, { dir: resolveDownloadDir() });
      if (!outcome.ok) return { ok: false, error: outcome.error };
      return {
        ok: true,
        file: outcome.file,
        size: outcome.size,
        plan: planned.plan,
        hint: '安装包已下载并通过 sha512 校验；点「启动安装器」会打开官方安装程序（装的时候 DSH 会被替换）',
      };
    },
  });

  const workbenchInstall = guarded({
    path: WORKBENCH_INSTALL_PATH,
    run: async (body) => {
      if (body?.confirm !== true) return { ok: false, error: '需要 confirm: true（启动安装器会替换 DSH）' };
      const { launchInstaller, resolveDownloadDir } = await import('./workbench.mjs');
      const dir = resolveDownloadDir();
      const requested = typeof body?.file === 'string' ? path.resolve(body.file) : '';
      // 只允许启动"我们自己下载到临时目录、且名字像官方安装包"的那一个：
      // 否则这条路由就变成"拿个路径就能起任意 exe"的口子。
      const base = path.basename(requested);
      if (path.dirname(requested) !== path.resolve(dir) || !/^deepseek-harness-[0-9A-Za-z.-]+-win-x64\.exe$/.test(base)) {
        return { ok: false, error: '只能启动我们刚下载到临时目录里的官方安装包' };
      }
      const outcome = launchInstaller(requested);
      if (!outcome.ok) return { ok: false, error: outcome.error };
      return {
        ok: true,
        pid: outcome.pid,
        hint: '安装器已启动（pid ' + (outcome.pid ?? '?') + '）：按官方安装程序的提示走完，DSH 会被替换成新版本',
      };
    },
  });

  // 诊断：宿主上到底有哪些服务可用（决定执行器能不能走内核自己的 pnpm 通道）。  // 只读、只回环、不返回任何用户数据。
  const services = guarded({
    path: SERVICES_PATH,
    run: async () => {
      const hostSpawn = hostSpawnOf();
      const manager = resolvePackageManager({ hostSpawn, env: process.env });
      return {
        ok: true,
        services: probeServices(options.ctx),
        packageManager: {
          fromHost: !!hostSpawn,
          command: hostSpawn ? hostSpawn.command : manager.file,
          args: hostSpawn ? hostSpawn.args : [],
          resolved: { found: manager.found, source: manager.source },
        },
      };
    },
  });

  return [state, snapshot, plan, execute, batch, operations, rollback, record, services,
    workbenchPlan, workbenchDownload, workbenchInstall];
}

/**
 * 宿主服务探测：只报"在不在 + 有哪些方法名"，不调用、不返回任何数据。
 * 用途：决定执行器能不能走内核自己的 pnpm 通道（`desktopPnpm`），
 * 或者在界面上如实写"这台只能走自带的 pnpm 命令"。
 */
export function probeServices(ctx) {
  const names = ['desktopPnpm', 'pluginManager', 'profileContext', 'desktopProfiles', 'loader', 'webServer', 'dshHomePath'];
  const out = {};
  if (!ctx || typeof ctx.get !== 'function') return { error: '拿不到 ctx' };
  for (const name of names) {
    try {
      const service = ctx.get(name);
      if (!service) {
        out[name] = { present: false };
        continue;
      }
      out[name] = {
        present: true,
        type: typeof service,
        methods: typeof service === 'object'
          ? Object.keys(service).filter((key) => typeof service[key] === 'function').slice(0, 40)
          : [],
      };
    } catch (error) {
      out[name] = { present: false, error: error?.message ?? String(error) };
    }
  }
  return out;
}

export function registerRoutes(webServer, options, effect) {
  if (!webServer || typeof webServer.register !== 'function') return [];
  const routes = createRoutes(options);
  return routes.map((route) => {
    const dispose = typeof effect === 'function'
      ? effect(() => webServer.register(route), `dsh-upgrade-steward: ${route.path} route`)
      : webServer.register(route);
    return { route, dispose };
  });
}
