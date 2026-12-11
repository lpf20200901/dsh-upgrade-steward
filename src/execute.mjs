/**
 * 升级执行器（v0.2.0 第一批）：**只做插件升级**，工作台升级留给后续版本。
 *
 * 三条不可让步的纪律：
 *   1. 任何执行都先落日志再动手 —— 进程被杀也不会留下"做过但没记"的操作；
 *   2. 只允许操作 profile 里**已声明的依赖**，包名与版本都过白名单正则（拒绝 `--registry` 之类的注入）；
 *   3. 同一时刻只允许一个操作（锁文件带 pid + 时间，过期自动可抢回）。
 *
 * 这一层不碰宿主对象：pnpm 命令怎么找、怎么起，由调用方注入 `runner`，
 * 所以测试可以用假 runner 把「做了什么」钉死，不需要真的装东西。
 */

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const NAME_RE = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/i;
const VERSION_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const LOCK_STALE_MS = 10 * 60 * 1000;
const TAIL_LIMIT = 4000;

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value, null, 2), 'utf8');
}

/** 已声明的依赖（含 dev/optional）——只有这些名字允许被升级。 */
export function declaredDependencies(profileDir) {
  const manifest = readJson(path.join(profileDir, 'package.json')) ?? {};
  const names = new Set();
  for (const field of ['dependencies', 'devDependencies', 'optionalDependencies']) {
    const block = manifest[field];
    if (block && typeof block === 'object') for (const name of Object.keys(block)) names.add(name);
  }
  return names;
}

/**
 * 校验一次插件升级请求。返回 `{ ok: true, plan }` 或 `{ ok: false, error }`。
 * 这里把所有"能不能做"的判断做完，`runPlan` 只管执行，不再做决策。
 */
export function planPluginUpgrade({ profileDir, name, to, from = null, allowed }) {
  if (typeof name !== 'string' || !NAME_RE.test(name)) return { ok: false, error: `包名不合法：${String(name)}` };
  if (typeof to !== 'string' || !VERSION_RE.test(to)) return { ok: false, error: `目标版本不合法：${String(to)}` };
  if (from && (!VERSION_RE.test(from) || from === to)) return { ok: false, error: '当前版本与目标版本相同，不用升级' };
  const declared = allowed ?? declaredDependencies(profileDir);
  if (!declared.has(name)) return { ok: false, error: `${name} 不在这个 profile 的依赖里（不替你装新插件）` };
  return {
    ok: true,
    plan: { kind: 'plugin', name, from: from ?? null, to, profileDir },
  };
}

/** 锁：同一时刻只跑一个操作。过期的锁（>10 分钟）视为崩溃残留，可以抢。 */
export function acquireLock(stateDir, { pid = process.pid, now = Date.now(), staleMs = LOCK_STALE_MS } = {}) {
  const file = path.join(stateDir, 'operations', '.lock');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const current = readJson(file);
  if (current && typeof current.at === 'number' && now - current.at < staleMs) {
    return { ok: false, error: `另一个操作正在跑（pid ${current.pid ?? '?'}，开始于 ${new Date(current.at).toLocaleTimeString()}）` };
  }
  writeJson(file, { pid, at: now });
  return { ok: true, file };
}

export function releaseLock(lock) {
  if (!lock?.file) return;
  try {
    fs.rmSync(lock.file, { force: true });
  } catch {
    /* 释放失败不影响结果：过期锁会被抢 */
  }
}

/** 锁的现状（给面板显示"有没有人在跑"），不判断过期——过期判断只在 acquireLock 里做。 */
export function readLockState(stateDir) {
  const current = readJson(path.join(stateDir, 'operations', '.lock'));
  if (!current || typeof current.at !== 'number') return { held: false };
  return { held: true, pid: current.pid ?? null, since: new Date(current.at).toISOString() };
}

function journalPath(stateDir, now) {
  const stamp = new Date(now).toISOString().replace(/[:.]/g, '-');
  const suffix = Math.random().toString(36).slice(2, 6);
  return path.join(stateDir, 'operations', `${stamp}-${suffix}.json`);
}

export function listOperations(stateDir, limit = 20) {
  const dir = path.join(stateDir, 'operations');
  let names = [];
  try {
    names = fs.readdirSync(dir).filter((item) => item.endsWith('.json') && !item.startsWith('.'));
  } catch {
    return [];
  }
  return names
    .sort()
    .reverse()
    .slice(0, limit)
    .map((item) => {
      const record = readJson(path.join(dir, item));
      return record ? { id: item.replace(/\.json$/, ''), ...record } : null;
    })
    .filter(Boolean);
}

/**
 * 记录一次"别人替我做了"的升级（插件市场通道）：不跑命令，只落一条日志，
 * 让回退有据可依 —— 回退时会用宿主包管理器把 `from` 装回去。
 */
export function recordExternalOperation(stateDir, { name, from = null, to, profileDir, now = Date.now() } = {}) {
  if (typeof name !== 'string' || !NAME_RE.test(name)) return { ok: false, error: '包名不合法' };
  if (typeof to !== 'string' || !VERSION_RE.test(to)) return { ok: false, error: '目标版本不合法' };
  if (from !== null && (typeof from !== 'string' || !VERSION_RE.test(from))) return { ok: false, error: '原版本不合法' };
  const file = journalPath(stateDir, now);
  const record = {
    kind: 'plugin',
    name,
    from,
    to,
    profileDir,
    startedAt: new Date(now).toISOString(),
    finishedAt: new Date(now).toISOString(),
    status: 'done',
    command: '(插件市场自己的更新通道，由面板外执行)',
    exitCode: 0,
    stdoutTail: '',
    stderrTail: '',
    via: 'market',
  };
  writeJson(file, record);
  return { ok: true, operation: { id: path.basename(file, '.json'), ...record } };
}

/**
 * 执行一次计划。`runner(command, args, options)` 默认走 `spawnPnpm`，测试可注入。
 * 返回 `{ ok, operation }`；**执行失败也返回记录**（失败本身是要展示的事实）。
 */
export async function runPlan(plan, { stateDir, runner = spawnCommand, now = Date.now(), timeoutMs = 15 * 60 * 1000, env = process.env, hostSpawn = null } = {}) {
  const manager = resolvePackageManager({ hostSpawn, env });
  if (!manager.found) {
    return {
      ok: false,
      error: '这台机器既没有宿主包管理器、也找不到 pnpm（DSH 自带的 .desktop-bin 与 PATH 里都没有）：现在只能预检，升级会被拒绝（不自动去装包管理器）',
    };
  }
  const lock = acquireLock(stateDir, { now });
  if (!lock.ok) return { ok: false, error: lock.error };

  const file = journalPath(stateDir, now);
  const base = {
    kind: plan.kind,
    name: plan.name,
    from: plan.from ?? null,
    to: plan.to,
    profileDir: plan.profileDir,
    startedAt: new Date(now).toISOString(),
    finishedAt: null,
    status: 'running',
    command: null,
    exitCode: null,
    stdoutTail: '',
    stderrTail: '',
  };
  writeJson(file, base);

  try {
    const command = buildPnpmCommand(plan, { env, hostSpawn });
    writeJson(file, { ...base, command: command.display });
    const result = await runner(command.file, command.args, {
      cwd: plan.profileDir,
      env: { ...env, ...command.extraEnv },
      timeoutMs,
      shell: command.shell,
    });
    const record = {
      ...base,
      command: command.display,
      finishedAt: new Date().toISOString(),
      status: result.code === 0 ? 'done' : 'failed',
      exitCode: result.code,
      stdoutTail: tail(result.stdout),
      stderrTail: tail(result.stderr),
    };
    writeJson(file, record);
    return { ok: record.status === 'done', operation: { id: path.basename(file, '.json'), ...record } };
  } catch (error) {
    const record = {
      ...base,
      finishedAt: new Date().toISOString(),
      status: 'failed',
      error: error?.message ?? String(error),
    };
    writeJson(file, record);
    return { ok: false, error: record.error, operation: { id: path.basename(file, '.json'), ...record } };
  } finally {
    releaseLock(lock);
  }
}

/** 回退 = 按日志里的 `from` 再装一次；没有 `from` 的记录不能回退（不知道退回哪）。 */
export function planRollback(profileDir, record, allowed) {
  if (!record) return { ok: false, error: '找不到这条操作记录' };
  if (record.kind !== 'plugin') return { ok: false, error: '只支持回退插件升级' };
  if (!record.from) return { ok: false, error: '这条记录没有记下原版本，回退不了（不知道退回哪）' };
  if (record.status !== 'done') return { ok: false, error: '这次操作没成功，不需要回退' };
  const planned = planPluginUpgrade({ profileDir, name: record.name, to: record.from, from: record.to, allowed });
  if (!planned.ok) return planned;
  return { ok: true, plan: { ...planned.plan, kind: 'rollback', rollbackOf: record.id ?? null } };
}

/* ------------------------------------------------------------------ pnpm 调用 */

/**
 * 找 pnpm：DSH 自带的 `.desktop-bin`（社区版）→ PATH 上的 pnpm → 都没有就如实说没有。
 * 注意官方桌面版常常**不提供 pnpm**（要等宿主给 `desktopPnpm` 通道），
 * 所以这里把"有没有"单独标出来，让路由能返回一句人话而不是一个 ENOENT。
 */
export function resolvePnpm({ env = process.env, exists = fs.existsSync } = {}) {
  const home = env.DSH_HOME || path.join(env.USERPROFILE || env.HOME || '', '.dsh');
  const exe = process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm';
  const bundled = path.join(home, '.desktop-bin', exe);
  if (exists(bundled)) return { file: bundled, found: true, source: 'DSH 自带' };
  const dirs = String(env.PATH || env.Path || '').split(path.delimiter).filter(Boolean);
  for (const dir of dirs) {
    const candidate = path.join(dir, exe);
    if (exists(candidate)) return { file: candidate, found: true, source: 'PATH' };
    const bare = path.join(dir, process.platform === 'win32' ? 'pnpm' : 'pnpm');
    if (process.platform === 'win32' && exists(bare)) return { file: bare, found: true, source: 'PATH' };
  }
  return { file: exe, found: false, source: '没有' };
}

/**
 * 宿主自带的包管理器（市场里的 `profileContext.packageManager`）：
 * 形态是 `{ command, args, env }` —— 一条能跑 pnpm 的启动命令（官方桌面版就是这么装插件的）。
 * 只收字符串字段：子进程环境是 Record<string,string>，别的类型会被静默丢掉。
 */
export function normalizeHostPackageManager(spec) {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) return null;
  const { command, args, env } = spec;
  if (typeof command !== 'string' || command.trim() === '') return null;
  if (!Array.isArray(args) || args.some((arg) => typeof arg !== 'string')) return null;
  const merged = {};
  for (const [key, value] of Object.entries(env ?? {})) {
    if (typeof value === 'string') merged[key] = value;
  }
  return { command: command.trim(), args: [...args], env: merged };
}

/**
 * 决定"用什么去 add"：宿主包管理器优先（官方桌面版唯一可行的一条），
 * 其次才是 DSH 自带的 `.desktop-bin` / PATH 上的 pnpm。
 */
export function resolvePackageManager({ hostSpawn = null, env = process.env, exists = fs.existsSync } = {}) {
  const host = normalizeHostPackageManager(hostSpawn);
  if (host) {
    return { found: true, source: '宿主', file: host.command, baseArgs: host.args, extraEnv: host.env, shell: false };
  }
  const pnpm = resolvePnpm({ env, exists });
  return {
    found: pnpm.found,
    source: pnpm.source,
    file: pnpm.file,
    baseArgs: [],
    extraEnv: {},
    shell: process.platform === 'win32',
  };
}

export function buildPnpmCommand(plan, { env, hostSpawn } = {}) {
  const manager = resolvePackageManager({ hostSpawn, env });
  // 参数全是校验过的 token（包名正则 + 版本正则），所以拼成一条命令串不会成为注入面。
  const args = [...manager.baseArgs, 'add', `${plan.name}@${plan.to}`, '--save-exact'];
  return {
    file: manager.file,
    args,
    display: `${manager.file} ${args.join(' ')}`,
    shell: manager.shell,
    source: manager.source,
    extraEnv: manager.extraEnv,
  };
}

/** 只给界面看的"会跑什么"，不执行。 */
export function previewCommand(plan, { env, hostSpawn } = {}) {
  const manager = resolvePackageManager({ hostSpawn, env });
  if (!manager.found) return `(这台机器找不到 pnpm，也没拿到宿主包管理器：${manager.file})`;
  return buildPnpmCommand(plan, { env, hostSpawn }).display;
}

function tail(text) {
  const value = typeof text === 'string' ? text : '';
  return value.length > TAIL_LIMIT ? value.slice(-TAIL_LIMIT) : value;
}

/** 默认 runner：起子进程，收 stdout/stderr，超时杀掉。 */
export function spawnCommand(file, args, { cwd, env, timeoutMs, shell = false } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(file, args, { cwd, env, shell, windowsHide: true });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`命令超过 ${Math.round(timeoutMs / 1000)}s 没结束，已中止`));
    }, timeoutMs);
    child.stdout?.on('data', (chunk) => { stdout += chunk.toString(); });
    child.stderr?.on('data', (chunk) => { stderr += chunk.toString(); });
    child.on('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });
  });
}
