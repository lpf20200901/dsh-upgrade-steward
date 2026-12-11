/**
 * 工作台升级（官方桌面版通道）的测试。跑法：`node test/workbench-tests.mjs`。
 *
 * 钉住的是"哪些能升、哪些必须拒绝"：
 *   · feed 只有折叠块写法 → 解析必须拿到 path/sha512；
 *   · 缺 sha512 / size / https 一律拒绝下载（不拿没校验的 300MB 去装）；
 *   · 只有 feed 上的版本才有安装包：拿 GitHub 版本号列表里的 alpha 来要 → 拒绝并说清原因；
 *   · 下载后哈希不符 → 删掉半个文件、不留假成功。
 */

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  compareVersions,
  downloadInstaller,
  launchInstaller,
  parseFeed,
  planWorkbench,
  verifyInstaller,
} from '../src/workbench.mjs';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'us-wb-'));
let passed = 0;
const failed = [];
const pending = [];

function check(name, fn) {
  try {
    fn();
    passed += 1;
  } catch (error) {
    failed.push(`${name}: ${error?.message ?? error}`);
  }
}

function checkAsync(name, fn) {
  pending.push(
    Promise.resolve()
      .then(fn)
      .then(() => { passed += 1; })
      .catch((error) => { failed.push(`${name}: ${error?.message ?? error}`); }),
  );
}

const FEED_TEXT = `# dsh-feed-origin: stable
version: 0.2.2-rc.5
files:
  - url: >-
      https://download.deepseek.com/dsh-desk/bin/win-x64/stable/deepseek-harness-0.2.2-rc.5-win-x64.exe
    size: 299594368
    sha512: >-
      fuoQRNZstCSpgmXpmrUrEtx4+dQ0VJg0zkBtMBFqP8E772upeG6Wx3aR+3D2mD57QGCqa+S7u8h5l1x1l6SxIg==
path: >-
  https://download.deepseek.com/dsh-desk/bin/win-x64/stable/deepseek-harness-0.2.2-rc.5-win-x64.exe
sha512: >-
  fuoQRNZstCSpgmXpmrUrEtx4+dQ0VJg0zkBtMBFqP8E772upeG6Wx3aR+3D2mD57QGCqa+S7u8h5l1x1l6SxIg==
stagingPercentage: 100
releaseDate: '2026-11-18T10:15:27.912Z'
`;

const feed = parseFeed(FEED_TEXT);

check('feed：折叠块被拼成一条地址，releaseDate 去掉引号', () => {
  assert.equal(feed.version, '0.2.2-rc.5');
  assert.equal(feed.path, 'https://download.deepseek.com/dsh-desk/bin/win-x64/stable/deepseek-harness-0.2.2-rc.5-win-x64.exe');
  assert.match(feed.sha512, /^fuoQRNZstCSpgmXpmrUrEtx4\+dQ0VJg0/);
  assert.equal(feed.releaseDate, '2026-11-18T10:15:27.912Z');
  assert.equal(feed.stagingPercentage, '100');
});

check('版本比较：预发布数字按数值比，大于按段比', () => {
  assert.equal(compareVersions('0.2.2-rc.5', '0.2.2-rc.10'), -1);
  assert.equal(compareVersions('0.2.2-rc.5', '0.2.2-rc.5'), 0);
  assert.equal(compareVersions('0.2.3-alpha.4', '0.2.2-rc.5'), 1);
  assert.equal(compareVersions('0.2.2', '0.2.2-rc.5'), 1);
});

check('计划：同版本也允许（手动重装），但标 same 不标 newer', () => {
  const plan = planWorkbench({ installedVersion: '0.2.2-rc.5', feed });
  assert.equal(plan.ok, true);
  assert.equal(plan.plan.same, true);
  assert.equal(plan.plan.newer, false);
  assert.equal(plan.plan.channel, 'stable');
  assert.equal(plan.plan.size, 299594368);
});

check('计划：低版本已装时 newer=true', () => {
  const plan = planWorkbench({ installedVersion: '0.2.1', feed });
  assert.equal(plan.plan.newer, true);
});

check('计划：拿 feed 之外的版本号要下载 → 拒绝并说明只有 feed 上的才有安装包', () => {
  const plan = planWorkbench({ installedVersion: '0.2.2-rc.5', feed, to: '0.2.3-alpha.4' });
  assert.equal(plan.ok, false);
  assert.match(plan.error, /只有稳定通道 0\.2\.2-rc\.5 有安装包/);
});

check('计划：缺 sha512 / size / https / version 一律拒绝', () => {
  assert.equal(planWorkbench({ feed: { ...feed, sha512: '' } }).ok, false);
  assert.equal(planWorkbench({ feed: { ...feed, size: '0' } }).ok, false);
  assert.equal(planWorkbench({ feed: { ...feed, path: 'http://x/y.exe' } }).ok, false);
  assert.equal(planWorkbench({ feed: { ...feed, version: '' } }).ok, false);
  assert.equal(planWorkbench({ feed: null }).ok, false);
});

check('校验：大小或哈希不对都拒绝', () => {
  const file = path.join(tmp, 'fake.exe');
  const bytes = Buffer.from('hello installer');
  fs.writeFileSync(file, bytes);
  const sha512 = crypto.createHash('sha512').update(bytes).digest('base64');
  assert.equal(verifyInstaller(file, { size: bytes.length, sha512 }).ok, true);
  assert.match(verifyInstaller(file, { size: bytes.length + 1, sha512 }).error, /大小对不上/);
  assert.match(verifyInstaller(file, { size: bytes.length, sha512: 'nope' }).error, /sha512 对不上/);
  assert.equal(verifyInstaller(path.join(tmp, 'missing.exe'), { size: 1, sha512 }).ok, false);
});

checkAsync('下载：分块写盘、校验通过才落地；哈希不符删掉半成品', async () => {
  const bytes = Buffer.from('installer-bytes');
  const good = crypto.createHash('sha512').update(bytes).digest('base64');
  const chunks = [bytes.subarray(0, 5), bytes.subarray(5)];
  const fetchImpl = async () => ({
    ok: true,
    status: 200,
    headers: { get: () => String(bytes.length) },
    body: (async function* stream() { for (const chunk of chunks) yield chunk; })(),
  });
  const plan = { to: '9.9.9', url: 'https://example.invalid/a.exe', size: bytes.length, sha512: good };
  const dir = path.join(tmp, 'dl');
  const progress = [];
  const result = await downloadInstaller(plan, { dir, fetchImpl, onProgress: (p) => progress.push(p.written) });
  assert.equal(result.ok, true);
  assert.equal(fs.statSync(result.file).size, bytes.length);
  assert.deepEqual(progress, [5, bytes.length]);

  const bad = await downloadInstaller({ ...plan, sha512: 'other' }, { dir, fetchImpl });
  assert.equal(bad.ok, false);
  assert.match(bad.error, /sha512 对不上/);
  assert.equal(fs.existsSync(path.join(dir, 'deepseek-harness-9.9.9-win-x64.exe')), true);
  assert.equal(fs.existsSync(path.join(dir, 'deepseek-harness-9.9.9-win-x64.exe.part')), false);
});

checkAsync('下载：HTTP 非 2xx 直接失败，不写文件', async () => {
  const dir = path.join(tmp, 'dl2');
  const result = await downloadInstaller(
    { to: '1.0.0', url: 'https://example.invalid/a.exe', size: 1, sha512: 'x' },
    { dir, fetchImpl: async () => ({ ok: false, status: 503, headers: { get: () => null }, body: null }) },
  );
  assert.equal(result.ok, false);
  assert.match(result.error, /HTTP 503/);
  assert.equal(fs.existsSync(path.join(dir, 'deepseek-harness-1.0.0-win-x64.exe')), false);
});

check('启动安装器：文件不存在就拒绝，exists 时把 detached 交给 spawn', () => {
  assert.equal(launchInstaller(path.join(tmp, 'nope.exe')).ok, false);
  const file = path.join(tmp, 'ready.exe');
  fs.writeFileSync(file, '');
  const calls = [];
  const result = launchInstaller(file, {
    spawnImpl: (command, args, options) => {
      calls.push({ command, args, options });
      return { pid: 4242, unref() {} };
    },
  });
  assert.equal(result.ok, true);
  assert.equal(result.pid, 4242);
  assert.equal(calls[0].options.detached, true);
  assert.equal(calls[0].options.stdio, 'ignore');
});

await Promise.allSettled(pending);
fs.rmSync(tmp, { recursive: true, force: true });

if (failed.length) {
  console.error(`\n${failed.length} 条失败：`);
  for (const line of failed) console.error('  ✗ ' + line);
  process.exit(1);
}
console.log(`workbench-tests: ${passed} 断言全绿`);
