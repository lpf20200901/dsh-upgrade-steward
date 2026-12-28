/**
 * 核心纯逻辑的测试。跑法：`node test/core-tests.mjs`（零依赖，自己数断言）。
 *
 * 这些用例要钉住的东西（对应 01-变更说明 的判据）：
 *   · 判定语义与内核一致（includePrerelease: true；`workspace:*` 折算；非字符串范围算失败）；
 *   · 「没有卡」必须是 uncovered，绝不能落成 ok（四态完整性）；
 *   · 快照不互相覆盖、保留份数生效。
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { consequenceOf, evaluatePeers, inspectPlugins, loadSemver } from '../src/compat.mjs';
import { planSegments } from '../src/upstream.mjs';
import { listSnapshots, writeSnapshot } from '../src/snapshot.mjs';
import { assembleState } from '../src/state.mjs';
import { parseReleases, tagToVersion } from '../src/versions.mjs';
import { createRoutes } from '../src/api.mjs';

let passed = 0;
const failed = [];
// ⚠️ 异步用例必须收集起来统一等：直接 `checkAsync(...)` 而不 await 的话，
// 它们会在下面的「断言全绿」和 `rmSync(tmp)` **之后**才跑完 —— 失败也照样 exit 0（假绿）。
const pending = [];
let chain = Promise.resolve();
function check(name, fn) {
  try {
    fn();
    passed += 1;
    if (process.env.TRACE) console.log(`  ✓ ${name}`);
  } catch (error) {
    failed.push(`${name}: ${error?.message ?? error}`);
  }
}
function checkAsync(name, fn) {
  const job = chain.then(async () => {
    try {
      await fn();
      passed += 1;
      if (process.env.TRACE) console.log(`  ✓ ${name}`);
    } catch (error) {
      failed.push(`${name}: ${error?.message ?? error}`);
    }
  });
  chain = job;
  pending.push(job);
  return job;
}

/* ---------------------------------------------------------------- semver 语义 */
const REAL_PROFILE = path.join(os.homedir(), '.dsh', 'profiles', 'desktop');
const semver = loadSemver(REAL_PROFILE);
if (semver) {
  check('能从本机 profile 借到 semver', () => assert.equal(typeof semver?.satisfies, 'function'));
} else if (process.env.DSH_REQUIRE_SEMVER === '1') {
  // 本地跑全量时要求借到（CI/干净机器上没有 DSH，默认跳过）
  check('本机 profile 里能找到 semver（DSH_REQUIRE_SEMVER=1）', () => {
    throw new Error('没在 ~/.dsh/profiles/desktop 里找到 semver');
  });
} else {
  console.log('  skip 本机没有 DSH profile 可借 semver（CI 上正常跳过；本地装过 DSH 就会跑）');
}

if (semver) {
  const PRE = { includePrerelease: true };
  check('宿主 0.2.x 满足 ^0.2.0-rc.1', () => assert.equal(semver.satisfies('0.2.2-rc.5', '^0.2.0-rc.1', PRE), true));
  check('宿主 0.1.7 不满足 ^0.2.0-rc.1', () => assert.equal(semver.satisfies('0.1.7-rc.2', '^0.2.0-rc.1', PRE), false));
  check('上界写成发布版的预发布仍会放行（内核已知行为，别"修"）', () => assert.equal(semver.satisfies('0.2.0-rc.2', '>=0.1.2-rc.1 <0.2.0', PRE), true));

  check('workspace:* 折算成目标版本', () => {
    const { dshPeers, failing } = evaluatePeers({ '@deepseek-ai/dsh': 'workspace:*' }, '0.2.2-rc.5', semver);
    assert.deepEqual(Object.keys(dshPeers), ['@deepseek-ai/dsh']);
    assert.deepEqual(failing, {});
  });
  check('非字符串范围算失败', () => {
    const { failing } = evaluatePeers({ '@deepseek-ai/dsh': ['^0.1.0'] }, '0.2.2-rc.5', semver);
    assert.match(failing['@deepseek-ai/dsh'], /不是字符串/);
  });
  check('非 dsh 的 peer 不参与判定', () => {
    const { dshPeers } = evaluatePeers({ react: '^18' }, '0.2.2-rc.5', semver);
    assert.deepEqual(dshPeers, {});
  });
  check('0.2.x 线推断为"禁用"', () => assert.equal(consequenceOf('0.2.2-rc.5', semver).level, '禁用'));
  check('0.1.x 线推断为"警告"', () => assert.equal(consequenceOf('0.1.7-rc.2', semver).level, '警告'));
  check('tag 解析：dsh-v 前缀', () => assert.equal(tagToVersion('dsh-v0.2.2-rc.5', semver), '0.2.2-rc.5'));
  check('tag 解析：不是版本就不认', () => assert.equal(tagToVersion('nightly', semver), null));
  check('releases 分稳定与预发布', () => {
    const parsed = parseReleases([
      { tag_name: 'dsh-v0.2.2-rc.5' },
      { tag_name: 'dsh-v0.2.1' },
      { tag_name: 'dsh-v0.1.9' },
    ], semver);
    assert.equal(parsed.stable, '0.2.1');
    assert.equal(parsed.prerelease, '0.2.2-rc.5');
    assert.deepEqual(parsed.all, ['0.2.2-rc.5', '0.2.1', '0.1.9']);
  });
}

/* ------------------------------------------------------------------ 假 profile */
function makeProfile(root, plugins) {
  fs.mkdirSync(path.join(root, 'node_modules'), { recursive: true });
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({
    dependencies: Object.fromEntries(plugins.map((item) => [item.name, '^' + item.version])),
    dsh: { profile: { bundles: [] } },
  }), 'utf8');
  for (const plugin of plugins) {
    const dir = path.join(root, 'node_modules', ...plugin.name.split('/'));
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({
      name: plugin.name,
      version: plugin.version,
      peerDependencies: plugin.peers,
    }), 'utf8');
  }
}

/**
 * 给 assembleState 钉死一个"宿主版本"。
 * 不钉的话 hostInfo 会从环境变量 DSH_INSTALL_DIR（或进程位置）读本机真实工作台版本，
 * 测试断言就跟着本机版本变：本机升到 0.3.0-rc.2 后，0.2.3 不再算"更高的版本"，用例假红。
 * 传 env: {} 再配上这个假安装目录 = 0.2.x 宿主，任何机器上结果都一样。
 */
function pinHost(root, version) {
  const dir = path.join(root, 'node_modules', '@deepseek-ai', 'dsh');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: '@deepseek-ai/dsh', version }), 'utf8');
  return root;
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'us-test-'));
if (semver) checkAsync('假 profile 的插件被正确分档', async () => {
  const root = path.join(tmp, 'profile');
  makeProfile(root, [
    { name: 'good-plugin', version: '1.0.0', peers: { '@deepseek-ai/dsh': '^0.2.0-rc.1' } },
    { name: 'stale-plugin', version: '1.2.0', peers: { '@deepseek-ai/dsh': '^0.1.7-rc.1' } },
    { name: 'no-peer', version: '0.3.0', peers: {} },
  ]);
  const result = inspectPlugins(root, '0.2.2-rc.5', semver);
  assert.equal(result.plugins.length, 3);
  const good = result.plugins.find((p) => p.name === 'good-plugin');
  const stale = result.plugins.find((p) => p.name === 'stale-plugin');
  const bare = result.plugins.find((p) => p.name === 'no-peer');
  assert.deepEqual(good.failing, {});
  assert.equal(Object.keys(stale.failing).length, 1);
  assert.equal(bare.hasPeers, false);
  assert.equal(result.consequence.level, '禁用');
});

checkAsync('没有 semver 时判不了，不假装通过', async () => {
  const root = path.join(tmp, 'profile-nosemver');
  makeProfile(root, [{ name: 'x', version: '1.0.0', peers: { '@deepseek-ai/dsh': '^0.2.0-rc.1' } }]);
  const result = inspectPlugins(root, '0.2.2-rc.5', null);
  assert.equal(result.error.startsWith('profile 里找不到 semver'), true);
});

/* ------------------------------------------------------------------ 上游覆盖 */
const cardsFile = process.env.US_CARDS_FILE
  ? process.env.US_CARDS_FILE
  : path.resolve('..', 'tools', 'data', 'dsh-upgrade-skill', 'cards.json');

if (semver && fs.existsSync(cardsFile)) {
  const snapshot = JSON.parse(fs.readFileSync(cardsFile, 'utf8'));
  check('走廊能走通时每一段都算有卡', () => {
    const plan = planSegments(snapshot, '0.1.2-rc.1', '0.1.5-rc.2', semver);
    assert.equal(plan.reached, true);
    assert.equal(plan.total, plan.covered);
    assert.equal(plan.covered, 6);
    assert.equal(plan.uncovered, 0);
  });
  check('上游自述缺口（0.1.7-rc.1 → 0.1.7-rc.2）算 uncovered', () => {
    const plan = planSegments(snapshot, '0.1.7-rc.1', '0.1.7-rc.2', semver);
    assert.equal(plan.reached, false);
    assert.equal(plan.total, 1);
    assert.equal(plan.covered, 0);
    assert.equal(plan.uncovered, 1);
  });
  check('走不到的段算 uncovered，不能落成 0 段', () => {
    const plan = planSegments(snapshot, '0.2.0-rc.1', '0.2.2-rc.5', semver);
    assert.equal(plan.reached, false);
    assert.equal(plan.total, plan.covered + 1);
    assert.equal(plan.uncovered, 1);
  });
  check('同版本 = 0 段（默认视图）', () => {
    const plan = planSegments(snapshot, '0.2.2-rc.5', '0.2.2-rc.5', semver);
    assert.equal(plan.total, 0);
    assert.equal(plan.error, null);
  });
}

/* ------------------------------------------------------------------ 四态组装 */
if (semver) checkAsync('无卡的高版本目标：插件落 uncovered，不是 ok', async () => {
  const root = path.join(tmp, 'profile-state');
  makeProfile(root, [{ name: 'good-plugin', version: '1.0.0', peers: { '@deepseek-ai/dsh': '^0.2.0-rc.1' } }]);
  const paths = {
    home: tmp,
    dshHome: path.join(tmp, 'dsh'),
    profileName: 'test',
    profileDir: root,
    installDir: pinHost(path.join(tmp, 'host-022-queue'), '0.2.2-rc.5'),
    stateDir: path.join(tmp, 'dsh', 'storages', 'dsh-upgrade-steward'),
  };
  const fakeFetch = async (url) => ({
    ok: true,
    json: async () => (String(url).includes('registry.npmjs.org')
      ? { version: '9.9.9', peerDependencies: {} }
      : [
          { tag_name: 'dsh-v0.2.2-rc.5' },
          { tag_name: 'dsh-v0.2.3' },
        ]),
  });
  const state = await assembleState({
    paths,
    target: '0.2.3',
    fetchImpl: fakeFetch,
    semver,
    now: Date.now(),
    cardsFile: fs.existsSync(cardsFile) ? cardsFile : null,
    env: {},
  });
  assert.equal(state.ok, true);
  assert.equal(state.target, '0.2.3');
  const plugin = state.plugins[0];
  assert.equal(plugin.state, 'uncovered');
  assert.equal(plugin.state === 'ok', false);
  assert.ok(state.versions.queue.includes('0.2.3'));
});

if (semver) checkAsync('旧版但兼容：可升级版本要亮出来，状态仍是可用', async () => {
  const root = path.join(tmp, 'profile-outdated');
  makeProfile(root, [{ name: 'outdated-plugin', version: '1.0.0', peers: { '@deepseek-ai/dsh': '>=0.1.7-rc.1' } }]);
  const paths = {
    home: tmp,
    dshHome: path.join(tmp, 'dsh-outdated'),
    profileName: 'test',
    profileDir: root,
    installDir: pinHost(path.join(tmp, 'host-022-outdated'), '0.2.2-rc.5'),
    stateDir: path.join(tmp, 'dsh-outdated', 'storages', 'dsh-upgrade-steward'),
  };
  const fakeFetch = async (url) => ({
    ok: true,
    json: async () => (String(url).includes('registry.npmjs.org')
      ? { version: '1.1.0', peerDependencies: { '@deepseek-ai/dsh': '>=0.1.7-rc.1' } }
      : [{ tag_name: 'dsh-v0.2.2-rc.5' }]),
  });
  const state = await assembleState({ paths, fetchImpl: fakeFetch, semver, now: Date.now(), env: {} });
  const plugin = state.plugins.find((item) => item.name === 'outdated-plugin');
  assert.equal(plugin.state, 'ok');
  assert.equal(plugin.upgradeTo, '1.1.0');
  assert.equal(plugin.latestVersion, '1.1.0');
});

if (semver) checkAsync('被拒载且缓存里没有更高版：重问 npm，不死守旧缓存', async () => {
  const root = path.join(tmp, 'profile-stale-cache');
  makeProfile(root, [{ name: 'cache-plugin', version: '1.2.0', peers: { '@deepseek-ai/dsh': '^0.1.7-rc.1' } }]);
  const stateDir = path.join(tmp, 'dsh-stale', 'storages', 'dsh-upgrade-steward');
  fs.mkdirSync(stateDir, { recursive: true });
  fs.writeFileSync(path.join(stateDir, 'versions-cache.json'), JSON.stringify({
    fetchedAt: new Date().toISOString(),
    npm: { 'cache-plugin': { version: '1.2.0', fetchedAt: new Date().toISOString() } },
  }), 'utf8');
  const paths = {
    home: tmp,
    dshHome: path.join(tmp, 'dsh-stale'),
    profileName: 'test',
    profileDir: root,
    installDir: pinHost(path.join(tmp, 'host-022-stale'), '0.2.2-rc.5'),
    stateDir,
  };
  let npmHits = 0;
  const fakeFetch = async (url) => {
    if (String(url).includes('registry.npmjs.org')) npmHits += 1;
    return {
      ok: true,
      json: async () => (String(url).includes('registry.npmjs.org')
        ? { version: '1.3.0', peerDependencies: { '@deepseek-ai/dsh': '>=0.2.0-rc.1' } }
        : [{ tag_name: 'dsh-v0.2.2-rc.5' }]),
    };
  };
  const state = await assembleState({ paths, fetchImpl: fakeFetch, semver, now: Date.now(), env: {} });
  const plugin = state.plugins.find((item) => item.name === 'cache-plugin');
  assert.equal(npmHits, 1);
  assert.equal(plugin.state, 'upgrade');
  assert.equal(plugin.upgradeTo, '1.3.0');
});

/* ------------------------------------------------------------------ 快照 */
check('快照：写两份就有两份，且不互相覆盖', () => {
  const stateDir = path.join(tmp, 'snap');
  const first = writeSnapshot(stateDir, { host: { version: '0.2.2-rc.5' } }, { now: new Date(2026, 0, 1, 10, 0, 0) });
  const second = writeSnapshot(stateDir, { host: { version: '0.2.3' } }, { now: new Date(2026, 0, 1, 10, 5, 0) });
  assert.notEqual(first.dir, second.dir);
  const all = listSnapshots(stateDir);
  assert.equal(all.length, 2);
  assert.equal(all[0].hostVersion, '0.2.3'); // 新的在前
});

check('快照：超过保留份数删最旧的', () => {
  const stateDir = path.join(tmp, 'snap2');
  for (let index = 0; index < 5; index += 1) {
    writeSnapshot(stateDir, { host: { version: 'v' + index } }, { keep: 3, now: new Date(2026, 0, 1, 10, index, 0) });
  }
  const all = listSnapshots(stateDir);
  assert.equal(all.length, 3);
  assert.equal(all[0].hostVersion, 'v4');
  assert.equal(all[2].hostVersion, 'v2');
});

/* ------------------------------------------------- 回归：读不到工作台版本也不许崩 */
if (semver) check('没有目标版本时 inspectPlugins 直接返回 error（不把 null 喂给 semver）', () => {
  const root = path.join(tmp, 'profile-null-target');
  makeProfile(root, [{ name: 'x', version: '1.0.0', peers: { '@deepseek-ai/dsh': '^0.2.0-rc.1' } }]);
  assert.equal(inspectPlugins(root, null, semver).error, '没有有效的目标版本，判不了兼容性');
  assert.equal(inspectPlugins(root, '不是版本', semver).error, '没有有效的目标版本，判不了兼容性');
});

checkAsync('读不到工作台版本时降级为 unknown，而不是 500', async () => {
  const root = path.join(tmp, 'profile-degraded');
  makeProfile(root, [{ name: 'good-plugin', version: '1.0.0', peers: { '@deepseek-ai/dsh': '^0.2.0-rc.1' } }]);
  const paths = {
    home: tmp,
    dshHome: path.join(tmp, 'dsh-degraded'),
    profileName: 'test',
    profileDir: root,
    installDir: '', // 宿主里 DSH_INSTALL_DIR 没设就是这种状态
    stateDir: path.join(tmp, 'dsh-degraded', 'storages', 'dsh-upgrade-steward'),
  };
  const state = await assembleState({ paths, semver, env: {}, fetchImpl: async () => { throw new Error('不该联网'); } });
  assert.equal(state.ok, true);
  assert.equal(state.degraded, true);
  assert.equal(state.target, null);
  assert.equal(state.plugins.length, 1);
  assert.equal(state.plugins[0].state, 'unknown');
  assert.equal(state.summary.unknown, 1);
  assert.equal(state.consequence, null);
});

/* --------------------------------------------------- 执行器：能做什么、不能做什么 */
import { acquireLock, declaredDependencies, listOperations, normalizeHostPackageManager, planPluginUpgrade, planRollback, readLockState, recordExternalOperation, releaseLock, runPlan } from '../src/execute.mjs';

checkAsync('执行器只认 profile 里已声明的依赖', async () => {
  const root = path.join(tmp, 'profile-exec');
  makeProfile(root, [{ name: 'known-plugin', version: '1.0.0', peers: {} }]);
  assert.equal(declaredDependencies(root).has('known-plugin'), true);
  const good = planPluginUpgrade({ profileDir: root, name: 'known-plugin', to: '1.2.0', from: '1.0.0' });
  assert.equal(good.ok, true);
  assert.equal(good.plan.kind, 'plugin');
  assert.equal(planPluginUpgrade({ profileDir: root, name: 'not-installed', to: '1.0.0' }).ok, false);
});

checkAsync('执行器拒绝包名/版本注入与同版本升级', async () => {
  const root = path.join(tmp, 'profile-exec2');
  makeProfile(root, [{ name: 'known-plugin', version: '1.0.0', peers: {} }]);
  for (const name of ['--registry=http://evil', '../../etc/passwd', 'known plugin', '']) {
    assert.equal(planPluginUpgrade({ profileDir: root, name, to: '1.2.0' }).ok, false, name);
  }
  assert.equal(planPluginUpgrade({ profileDir: root, name: 'known-plugin', to: 'not-a-version' }).ok, false);
  assert.equal(planPluginUpgrade({ profileDir: root, name: 'known-plugin', to: '1.0.0', from: '1.0.0' }).ok, false);
});

checkAsync('执行：先落日志再动手，成功/失败/抛异常都留记录，锁会释放', async () => {
  const root = path.join(tmp, 'profile-exec3');
  makeProfile(root, [{ name: 'known-plugin', version: '1.0.0', peers: {} }]);
  const stateDir = path.join(tmp, 'exec-state');
  const plan = planPluginUpgrade({ profileDir: root, name: 'known-plugin', to: '1.2.0', from: '1.0.0' }).plan;

  // 假 pnpm：执行器要先"找得到 pnpm"才肯动手；这台机器上真没有 pnpm，所以用临时目录装一个空壳
  const bin = path.join(tmp, 'fake-bin');
  fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(path.join(bin, process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm'), '', 'utf8');
  const env = { ...process.env, PATH: bin, Path: bin, DSH_HOME: path.join(tmp, 'no-dsh-home') };

  const calls = [];
  const okRun = await runPlan(plan, {
    stateDir,
    env,
    runner: async (file, args, options) => {
      calls.push({ file, args, cwd: options.cwd });
      return { code: 0, stdout: 'done', stderr: '' };
    },
  });
  assert.equal(okRun.ok, true);
  assert.deepEqual(calls[0].args, ['add', 'known-plugin@1.2.0', '--save-exact']);
  assert.equal(calls[0].cwd, root);
  assert.equal(okRun.operation.status, 'done');
  assert.equal(readLockState(stateDir).held, false);

  const failRun = await runPlan(plan, { stateDir, env, runner: async () => ({ code: 1, stdout: '', stderr: 'boom' }) });
  assert.equal(failRun.ok, false);
  assert.equal(failRun.operation.status, 'failed');
  assert.equal(failRun.operation.stderrTail, 'boom');

  const thrown = await runPlan(plan, { stateDir, env, runner: async () => { throw new Error('spawn 失败'); } });
  assert.equal(thrown.ok, false);
  assert.match(thrown.error, /spawn 失败/);
  assert.equal(listOperations(stateDir).length, 3);

  // 找不到 pnpm 时**不写日志、不动手**，只回一句人话
  const noPnpm = await runPlan(plan, { stateDir, env: { ...env, PATH: '', Path: '' }, runner: async () => { throw new Error('不该被调用'); } });
  assert.equal(noPnpm.ok, false);
  assert.match(noPnpm.error, /找不到 pnpm/);
  assert.equal(listOperations(stateDir).length, 3);

  // 宿主给了包管理器命令（官方桌面版这条路）：不找 pnpm，直接用它 + `add <name>@<ver> --save-exact`
  const hostCalls = [];
  const hostRun = await runPlan(plan, {
    stateDir,
    env: { ...process.env, PATH: '', Path: '' },
    hostSpawn: { command: 'node', args: ['C:/x/pnpm.cjs'], env: { PNPM_HOME: 'C:/x' } },
    runner: async (file, args, options) => {
      hostCalls.push({ file, args, env: options.env, shell: options.shell });
      return { code: 0, stdout: 'ok', stderr: '' };
    },
  });
  assert.equal(hostRun.ok, true);
  assert.equal(hostCalls[0].file, 'node');
  assert.deepEqual(hostCalls[0].args, ['C:/x/pnpm.cjs', 'add', 'known-plugin@1.2.0', '--save-exact']);
  assert.equal(hostCalls[0].env.PNPM_HOME, 'C:/x');
  assert.equal(hostCalls[0].shell, false);

  // 宿主给的东西不像命令（缺 args / 类型不对）→ 退回 pnpm 探测，不硬跑
  assert.equal(normalizeHostPackageManager({ command: 'node' }), null);
  assert.equal(normalizeHostPackageManager({ command: '', args: [] }), null);
  assert.equal(normalizeHostPackageManager({ command: 'node', args: [1] }), null);
});

check('锁：有活锁时拒绝，过期锁可以抢', () => {
  const stateDir = path.join(tmp, 'lock-state');
  const first = acquireLock(stateDir, { pid: 1, now: 1000 });
  assert.equal(first.ok, true);
  assert.equal(acquireLock(stateDir, { pid: 2, now: 2000 }).ok, false);
  const stolen = acquireLock(stateDir, { pid: 3, now: 1000 + 11 * 60 * 1000 });
  assert.equal(stolen.ok, true);
  releaseLock(stolen);
  assert.equal(readLockState(stateDir).held, false);
});

checkAsync('回退：只认成功的插件升级，且必须有原版本', async () => {
  const root = path.join(tmp, 'profile-exec4');
  makeProfile(root, [{ name: 'known-plugin', version: '1.2.0', peers: {} }]);
  const done = { id: 'x', kind: 'plugin', name: 'known-plugin', from: '1.0.0', to: '1.2.0', status: 'done' };
  const plan = planRollback(root, done);
  assert.equal(plan.ok, true);
  assert.equal(plan.plan.to, '1.0.0');
  assert.equal(planRollback(root, { ...done, status: 'failed' }).ok, false);
  assert.equal(planRollback(root, { ...done, from: null }).ok, false);
  assert.equal(planRollback(root, { ...done, kind: 'workbench' }).ok, false);
});

checkAsync('补记一条「别人替我升的」日志，并按它回退', async () => {
  const stateDir = path.join(tmp, 'market-record-state');
  const root = path.join(tmp, 'profile-exec5');
  makeProfile(root, [{ name: 'known-plugin', version: '1.2.0', peers: {} }]);
  const recorded = recordExternalOperation(stateDir, {
    name: 'known-plugin',
    from: '1.0.0',
    to: '1.2.0',
    profileDir: root,
    now: 1700000000000,
  });
  assert.equal(recorded.ok, true);
  assert.equal(recorded.operation.via, 'market');
  assert.equal(recorded.operation.status, 'done');
  assert.equal(listOperations(stateDir).length, 1);
  // 有 from 才能回退：回退计划 = 把 1.0.0 装回去
  const plan = planRollback(root, { ...recorded.operation }, null);
  assert.equal(plan.ok, true);
  assert.equal(plan.plan.to, '1.0.0');
  // 不知道原版本就不记假回退点
  const noFrom = recordExternalOperation(stateDir, { name: 'known-plugin', from: null, to: '1.2.0', profileDir: root, now: 1700000001000 });
  assert.equal(noFrom.ok, true);
  assert.equal(planRollback(root, { ...noFrom.operation }, null).ok, false);
  // 参数收口：包名 / 版本不合法的写不进去
  assert.equal(recordExternalOperation(stateDir, { name: '../../etc', to: '1.2.0', profileDir: root }).ok, false);
  assert.equal(recordExternalOperation(stateDir, { name: 'known-plugin', to: 'latest', profileDir: root }).ok, false);
});

/* ------------------------------------------------------------------ 收尾 */
// 路由准入：DSH >= 0.2.3 默认要会话凭据 + 来源检查；12 条路由都必须声明 auth: 'required'。
check('12 条路由都是 exact 且声明了宿主路由准入 auth: required', () => {
  const routes = createRoutes({ paths: { stateDir: tmp, profileDir: tmp, dshHome: tmp }, config: {}, ctx: null });
  assert.equal(routes.length, 12);
  assert.ok(routes.every((route) => route.kind === 'exact' && route.auth === 'required'));
});
check('宿主下限抬到 >=0.2.3（engines.dsh 与 peer 一致，不设上界）', () => {
  const pkg = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(pkg.engines?.dsh, '>=0.2.3');
  assert.equal(pkg.peerDependencies?.['@deepseek-ai/dsh'], '>=0.2.3');
});

// 先把所有异步用例等到结果，再清理与汇总 —— 否则失败会落在汇总之后，进程仍然 exit 0。
await Promise.allSettled(pending);
fs.rmSync(tmp, { recursive: true, force: true });

if (failed.length) {
  console.error(`\n${failed.length} 条失败：`);
  for (const line of failed) console.error('  ✗ ' + line);
  process.exit(1);
}
console.log(`core-tests: ${passed} 断言全绿`);
