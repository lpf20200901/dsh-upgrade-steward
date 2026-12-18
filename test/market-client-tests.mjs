/**
 * 市场通道的客户端契约测试（走查 client/client.js 源码——它是浏览器 classic script，没法直接 import）。
 *
 * 钉住的是 v1.0.3 修的那个坑（DSH 0.3.0-rc.3 + 市场 dshmarket 1.88.3 的「发布等待期」）：
 *   · 升级目标必须来自市场自己的 /dsh-market/updates（updateAvailable / eligibleVersion），
 *     不能拿 npm 最新版顶（最新版还在等待期时，市场会 409 staleTarget）；
 *   · 调 /dsh-market/update 时必须把 eligibleVersion 一起带上；
 *   · 等待期里的版本要在行里说清楚为什么现在没有「升级」按钮。
 *
 * 跑法：`node test/market-client-tests.mjs`（零依赖，自己数断言）。
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const src = fs.readFileSync(path.join(here, '..', 'client', 'client.js'), 'utf8');

let passed = 0;
const failed = [];
function check(name, fn) {
  try {
    fn();
    passed += 1;
    if (process.env.TRACE) console.log(`  ✓ ${name}`);
  } catch (error) {
    failed.push(`${name}: ${error?.message ?? error}`);
  }
}

check('读市场真实的可升级口径：/dsh-market/updates，不再只靠 api/v1 summary', () => {
  assert.ok(src.includes("const LEGACY_UPDATES = '/dsh-market/updates'"), '缺 LEGACY_UPDATES 常量');
  assert.ok(src.includes('fetch(LEGACY_UPDATES'), '没有任何地方在读 /dsh-market/updates');
  assert.ok(!src.includes('/dsh-market/api/v1/updates/summary'), '还在读 api/v1 summary（它没有 eligibleVersion/heldUpdate）');
});

check('市场给了 eligibleVersion 就必须写进 /dsh-market/update 的请求体', () => {
  assert.ok(src.includes("const payload = { name: plugin.name, confirmAgentsRunning: true };"), 'payload 的底子变了');
  assert.ok(src.includes('payload.eligibleVersion = mu.eligibleVersion'), '没把 eligibleVersion 带进 payload');
  assert.ok(src.includes("body: JSON.stringify(payload)"), '请求体不再是 payload');
});

check('有市场数据时目标版本完全听市场的（updateAvailable 才行，优先 eligibleVersion）', () => {
  assert.ok(
    src.includes('if (mu) return mu.updateAvailable ? (mu.eligibleVersion || mu.latest || null) : null;'),
    'upgradeTargetOf 的市场分支不对',
  );
  assert.ok(
    src.includes('if (marketReady) return null;'),
    '市场通道在时不能回退到 npm 的 upgradeTo（会被等待期 409 打回）',
  );
});

check('等待期里的最新版要有解释，不只是一个破折号', () => {
  assert.ok(src.includes('const heldNoteOf = (plugin) => {'), '缺 heldNoteOf');
  assert.ok(src.includes('还在等待期'), '文案里没有「还在等待期」');
  assert.ok(src.includes('heldNoteOf(plugin) ||'), '行里没有用 heldNoteOf');
});

check('成功分支会重读市场口径（否则表格停在上一次的版本上）', () => {
  assert.ok(src.includes('readMarketUpdates();'), '升级成功后没重读 /dsh-market/updates');
  assert.ok(src.includes('load(target, { refresh: true })'), '升级成功后没强制刷新 state');
});

/* ---------------------------------------------------------------- 插件信息卡（学 dsh-context） */
{
  const pkg = JSON.parse(fs.readFileSync(path.join(here, '..', 'package.json'), 'utf8'));
  check('插件信息卡：有标题与三行信息（插件 / GitHub / 插件设置）', () => {
    assert.ok(src.includes('function pluginInfoCard(') && src.includes("'插件信息'") && src.includes("'GitHub'") && src.includes("'插件设置'") && src.includes("'打开插件设置'"));
  });
  check('插件信息卡：插件名与版本对得上 package.json', () => {
    assert.ok(src.includes("name: 'dsh-upgrade-steward'") && src.includes("version: '" + pkg.version + "'"));
  });
  check('插件信息卡：GitHub 仓库链接正确', () => {
    assert.ok(src.includes("github: 'lpf20200901/dsh-upgrade-steward'") && src.includes("'https://github.com/' + PLUGIN_INFO.github"));
  });
  check('插件信息卡：设置按钮走 pluginNavigation.openBundle', () => {
    assert.ok(src.includes("ctx.get('pluginNavigation')") && src.includes('nav.openBundle(name)'));
  });
  check('插件信息卡：组件树里确实挂了它（带 openSettings）', () => {
    assert.ok(src.includes('pluginInfoCard(props && props.openSettings)') && src.includes('Object.assign({}, props, { t, openSettings })'));
  });
}

if (failed.length) {
  console.error(`\n${failed.length} 条失败：`);
  for (const line of failed) console.error('  ✗ ' + line);
  process.exit(1);
}
console.log(`market-client-tests: ${passed} 断言全绿`);
