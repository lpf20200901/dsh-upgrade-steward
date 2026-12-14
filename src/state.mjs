/**
 * 把一个面板需要的全部事实拼成一份 state（纯组装，不做任何写操作）。
 *
 * 三条渲染纪律（对应 01-变更说明 的判据）：
 *   1. 四态：ok / upgrade / blocked / uncovered —— `uncovered` 不是绿，是"没有已知问题记录"；
 *   2. 网络失败只影响"能升到哪"，本机事实照常显示；
 *   3. 每条结论都带 `why`（依据），不出现"孤零零一个红灯"。
 */

import path from 'node:path';

import { hostInfo, shellInfo } from './collect.mjs';
import { collectProfile, inspectPlugins, loadSemver, readJsonIfExists } from './compat.mjs';
import { planSegments, loadCards } from './upstream.mjs';
import { isFreshNpm, loadNpmLatest, loadWorkbenchVersions, readCache, writeCache } from './versions.mjs';
import { listSnapshots } from './snapshot.mjs';

const STATE_LABEL = {
  ok: '可用',
  upgrade: '需升级插件',
  blocked: '无解（内核会禁用）',
  uncovered: '未覆盖',
  unknown: '读不到',
};

function outcomeOf(plugin, coverage) {
  if (!plugin.installed) return { state: 'unknown', why: plugin.reason };
  if (plugin.exempted) return { state: 'ok', why: `${plugin.reason}（profile 里有豁免，内核会放行）` };
  if (!plugin.hasPeers) return { state: 'uncovered', why: plugin.reason };
  if (Object.keys(plugin.failing).length === 0) {
    if (coverage.total === 0) return { state: 'ok', why: plugin.reason };
    if (coverage.uncovered === 0) return { state: 'ok', why: plugin.reason };
    return { state: 'uncovered', why: `声明满足目标版本，但这段跳跃（${coverage.from} → ${coverage.to}）上游没有版本卡` };
  }
  return { state: 'blocked', why: plugin.reason };
}

/**
 * 版本缺失的插件：查 npm 最新版，看它的**声明**能不能覆盖目标版本。
 * 只有"新版本自己声明支持"才算有救（这是 upgrade 的唯一依据）。
 */
async function upgradeLookup(plugins, { target, semver, fetchImpl, timeoutMs, cacheFile, now, refresh = false }) {
  const cache = readCache(cacheFile) ?? {};
  const npmCache = cache.npm && typeof cache.npm === 'object' ? cache.npm : {};
  const result = new Map();
  if (!semver) return { result, cache, dirty: false };

  let dirty = false;
  const newerThanInstalled = (version, installed) => {
    try {
      return Boolean(version) && Boolean(installed) && Boolean(semver.valid(version)) && semver.gt(version, installed);
    } catch {
      return false;
    }
  };
  for (const plugin of plugins) {
    if (!plugin.installed || plugin.exempted) continue;
    const blocked = Object.keys(plugin.failing ?? {}).length > 0;
    const cached = npmCache[plugin.name];
    // 每条 npm 结果按自己的 fetchedAt 判新鲜（30 分钟），"重新检查"还能强制绕过缓存：
    // 面板说"已是最新"而我们其实刚发版，会被当成没发出去。
    const cacheUsable = !refresh && isFreshNpm(cached, now) && !(blocked && !newerThanInstalled(cached.version, plugin.installed));
    if (cacheUsable) {
      result.set(plugin.name, cached);
      continue;
    }
    try {
      const latest = await loadNpmLatest(plugin.name, { fetchImpl, timeoutMs });
      npmCache[plugin.name] = { ...latest, fetchedAt: new Date(now).toISOString() };
      dirty = true;
      result.set(plugin.name, latest);
    } catch (error) {
      result.set(plugin.name, { version: null, error: error?.message ?? String(error) });
    }
  }
  return { result, cache: { ...cache, npm: npmCache, fetchedAt: new Date(now).toISOString() }, dirty };
}

export async function assembleState({
  paths,
  target: requestedTarget = null,
  fetchImpl = globalThis.fetch,
  timeoutMs = 15000,
  now = Date.now(),
  cardsFile,
  semver: semverOverride = null,
  env = process.env,
  refresh = false,
} = {}) {
  const host = hostInfo(paths, env);
  const shell = shellInfo(paths, env);
  const semver = semverOverride ?? loadSemver(paths.profileDir);
  const notes = [];
  if (!semver) notes.push('profile 里找不到 semver：判不了兼容性（不做乐观假设）');

  // 读不到工作台版本时**不能往下走**：semver 收到 null 会直接抛（面板 500）。
  // 这不是乐观假设的问题，是"没有基准"——如实降级：插件列出来，状态一律 unknown。
  const hostVersion = semver && typeof host.version === 'string' ? semver.valid(host.version) : null;
  if (!hostVersion) {
    notes.push('读不到工作台版本：没有基准就判不了兼容性（不猜）');
    const collected = paths.profileDir ? collectProfile(paths.profileDir) : null;
    const plugins = (collected?.entries ?? []).map((entry) => {
      const pkg = readJsonIfExists(path.join(paths.profileDir, 'node_modules', ...entry.name.split('/'), 'package.json'));
      return {
        name: entry.name,
        listed: entry.listed,
        pinned: entry.pinned ?? null,
        installed: pkg?.version ?? null,
        peers: pkg?.peerDependencies ?? {},
        failing: {},
        hasPeers: false,
        exempted: false,
        state: 'unknown',
        stateLabel: '读不到工作台版本',
        why: '没有工作台版本作基准，无法判断这个版本上会不会被拒载',
        upgradeTo: null,
        latestVersion: null,
        latestError: null,
      };
    });
    const summary = { total: plugins.length, ok: 0, upgrade: 0, blocked: 0, uncovered: 0, unknown: plugins.length };
    return {
      ok: true,
      degraded: true,
      generatedAt: new Date(now).toISOString(),
      host,
      shell,
      target: null,
      versions: { all: [], stable: null, prerelease: null, fetchedAt: null, error: '读不到工作台版本，无法比较', stale: false, queue: [] },
      coverage: { total: 0, covered: 0, uncovered: 0, segments: [], from: null, to: null, error: '读不到当前或目标版本' },
      consequence: null,
      summary,
      plugins,
      snapshots: { count: listSnapshots(paths.stateDir).length, last: null },
      notes,
    };
  }

  const cacheFile = path.join(paths.stateDir, 'versions-cache.json');

  const versions = await loadWorkbenchVersions({ semver, cacheFile, fetchImpl, timeoutMs });
  if (versions.error) notes.push(`工作台版本清单没拉到：${versions.error}${versions.stale ? '（用的是上次缓存）' : ''}`);

  const target = requestedTarget && semver?.valid(requestedTarget) ? requestedTarget : hostVersion;
  const snapshot = loadCards(cardsFile);
  const coverageBase = planSegments(snapshot, hostVersion, target, semver);
  const coverage = { ...coverageBase, from: hostVersion, to: target };

  const inspected = inspectPlugins(paths.profileDir, target, semver);
  const basePlugins = inspected?.plugins ?? [];

  const lookups = await upgradeLookup(basePlugins, { target, semver, fetchImpl, timeoutMs, cacheFile, now, refresh });

  const plugins = basePlugins.map((plugin) => {
    const base = outcomeOf(plugin, coverage);
    let state = base.state;
    let why = base.why;
    let upgradeTo = null;
    const latest = lookups.result.get(plugin.name);
    // "能升"不再只服务于"被拒载"这一种情况：装的是旧版、npm 上有新版，也要把目标版本
    // 亮出来（否则面板永远显示"—"，用户以为我们没有新版）。
    let newer = false;
    try {
      newer = Boolean(semver) && Boolean(latest?.version) && Boolean(plugin.installed) && semver.gt(latest.version, plugin.installed);
    } catch {
      newer = false;
    }
    if (newer) {
      const peers = latest.peerDependencies ?? {};
      const declared = Object.entries(peers).filter(([name]) => name === '@deepseek-ai/dsh' || name.startsWith('@deepseek-ai/dsh-'));
      const covers = declared.length === 0 || declared.every(([, range]) => {
        const requirement = ['workspace:^', 'workspace:~', 'workspace:*'].includes(range) ? target : range;
        try {
          return typeof range === 'string' && semver.satisfies(target, requirement, { includePrerelease: true });
        } catch {
          return false;
        }
      });
      if (covers) {
        upgradeTo = latest.version;
        if (state === 'blocked') {
          state = 'upgrade';
          why = `${plugin.installed} 的声明不覆盖 ${target}；${latest.version} 的声明覆盖它`;
        }
      } else if (state === 'blocked') {
        why = `${why}；npm 上最新 ${latest.version} 也没声明支持 ${target}`;
      }
    }
    return {
      ...plugin,
      state,
      stateLabel: STATE_LABEL[state] ?? state,
      why,
      upgradeTo,
      latestVersion: latest?.version ?? null,
      latestError: latest?.error ?? null,
    };
  });

  if (lookups.dirty) writeCache(cacheFile, lookups.cache);

  const summary = { total: plugins.length, ok: 0, upgrade: 0, blocked: 0, uncovered: 0, unknown: 0 };
  for (const plugin of plugins) summary[plugin.state] = (summary[plugin.state] ?? 0) + 1;

  const snapshots = listSnapshots(paths.stateDir);
  const newer = host.version
    ? versions.all.filter((version) => semver && semver.gt(version, host.version))
    : [];

  return {
    ok: true,
    generatedAt: new Date(now).toISOString(),
    host,
    shell,
    target,
    versions: {
      all: versions.all,
      stable: versions.stable,
      prerelease: versions.prerelease,
      fetchedAt: versions.fetchedAt ?? null,
      error: versions.error ?? null,
      stale: Boolean(versions.stale),
      queue: newer,
    },
    coverage,
    consequence: inspected?.consequence ?? null,
    summary,
    plugins,
    snapshots: { count: snapshots.length, last: snapshots[0] ?? null },
    notes,
  };
}
