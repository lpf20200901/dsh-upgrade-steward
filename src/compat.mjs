/**
 * 准入判定：插件声明的 dsh 版本要求 × 目标工作台版本。
 *
 * ⚠️ 判定逻辑**逐字照抄**内核 `@deepseek-ai/dsh-app-boot` 的 `evaluatePluginCompatibility()`
 * （只认 `@deepseek-ai/dsh*` peer、`workspace:*` 折算、`includePrerelease: true`）。
 * 别在这里"顺手改进"规则 —— 我们的结论必须和内核一致，否则界面会骗人。
 * 与 `tools/bin/dsh-upgrade-preflight.mjs --json` 的契约测试钉住了这一点。
 */

import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const isDshPeer = (name) => name === '@deepseek-ai/dsh' || name.startsWith('@deepseek-ai/dsh-');
const WORKSPACE_FORMS = ['workspace:^', 'workspace:~', 'workspace:*'];

export function readJsonIfExists(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

/**
 * 借宿主 profile 自带的 semver（零依赖，也不自带一份会漂的语义）。
 * 拿不到就返回 null —— 调用方必须把它当"判不了"，不能当成"通过"。
 */
export function loadSemver(profileDir) {
  if (!profileDir) return null;
  let req = null;
  try {
    req = createRequire(path.join(profileDir, 'package.json'));
  } catch {
    return null;
  }
  for (const spec of ['semver', 'semver/index.js', 'semver/classes/index.js']) {
    try {
      const mod = req(spec);
      if (mod && typeof mod.satisfies === 'function') return mod;
    } catch {
      /* 试下一个入口 */
    }
  }
  return null;
}

export function evaluatePeers(peerDependencies, target, semver) {
  const dshPeers = {};
  for (const [name, range] of Object.entries(peerDependencies ?? {})) {
    if (!isDshPeer(name)) continue;
    dshPeers[name] = range;
  }
  const failing = {};
  for (const [name, range] of Object.entries(dshPeers)) {
    if (typeof range !== 'string') {
      failing[name] = `${JSON.stringify(range)}（不是字符串，内核会直接报错）`;
      continue;
    }
    const requirement = WORKSPACE_FORMS.includes(range) ? target : range;
    if (requirement.trim() === '' || !semver.satisfies(target, requirement, { includePrerelease: true })) {
      failing[name] = range;
    }
  }
  return { dshPeers, failing };
}

/**
 * 后果分代（内核两代行为相反，判据是内核源码而不是版本号——这里只做版本线推断，
 * 因为读当前内核源码只能证明**当前**这一代；换线的真相要等真机验过。）
 */
export function consequenceOf(target, semver) {
  const major = semver.major(target);
  const minor = semver.minor(target);
  const line = `${major}.${minor}`;
  const deny = major > 0 || minor >= 2;
  return deny
    ? {
        level: '禁用',
        text: `这条线（${line}.x）不兼容会把插件整行禁用、不再加载（生存检查：升级后看 stderr 的 “disabling profile plugin”）`,
      }
    : {
        level: '警告',
        text: `这条线（${line}.x）只写兼容性警告、仍会尝试加载；坏了的表现是运行时错误`,
      };
}

/** cordis.patch.yml 里手工装进来的插件（不在 profile 清单里，例如 insert 块）。 */
function handInstalledNames(profileDir, knownNames) {
  let text = '';
  try {
    text = fs.readFileSync(path.join(profileDir, 'cordis.patch.yml'), 'utf8');
  } catch {
    return [];
  }
  const out = new Set();
  const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const mentioned = (name) => new RegExp(`(^|[^\\w@./-])${esc(name)}($|[^\\w-])`, 'm').test(text);
  const walk = (dir, prefix) => {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!ent.isDirectory()) continue;
      const name = prefix ? `${prefix}/${ent.name}` : ent.name;
      if (ent.name.startsWith('@')) {
        walk(path.join(dir, ent.name), name);
        continue;
      }
      if (knownNames.has(name)) continue;
      if (mentioned(name)) out.add(name);
    }
  };
  try {
    walk(path.join(profileDir, 'node_modules'), '');
  } catch {
    /* 没有 node_modules */
  }
  return [...out];
}

/** 已装插件清单：direct（写进 dependencies）/ bundle / 手工（只在 cordis.patch.yml 里出现）。 */
export function collectProfile(profileDir) {
  const manifest = readJsonIfExists(path.join(profileDir, 'package.json'));
  if (!manifest) return null;
  const deps = manifest.dependencies ?? {};
  const bundles = manifest.dsh?.profile?.bundles ?? [];
  const known = new Set([...Object.keys(deps), ...bundles]);
  const isCore = (name) => name.startsWith('@deepseek-ai/');
  const entries = [];
  for (const name of Object.keys(deps)) {
    if (!isCore(name)) entries.push({ name, listed: 'dependencies', pinned: deps[name] });
  }
  for (const name of bundles) {
    if (!(name in deps) && !isCore(name)) entries.push({ name, listed: 'bundle', pinned: null });
  }
  for (const name of handInstalledNames(profileDir, known)) {
    entries.push({ name, listed: '手装（不在 profile 清单里）', pinned: null });
  }
  return { manifest, entries };
}

/**
 * 逐插件体检（纯函数，不联网）。
 * 每条记录只保留"判定需要的证据"：装了什么版本、声明了什么范围、哪一条没过、有没有 profile 豁免。
 */
export function inspectPlugins(profileDir, target, semver) {
  const collected = profileDir ? collectProfile(profileDir) : null;
  if (!collected) return null;
  if (!semver) return { error: 'profile 里找不到 semver，判不了（不做乐观假设）' };
  // 没有有效目标版本时 semver 会直接抛（typeof null === 'object'）——这里先挡住。
  if (typeof target !== 'string' || !semver.valid(target)) {
    return { error: '没有有效的目标版本，判不了兼容性', target: null, consequence: null, plugins: [] };
  }
  const compat = readJsonIfExists(path.join(profileDir, 'compatibility.json'));
  const plugins = [];
  for (const { name, listed, pinned } of collected.entries) {
    const pkg = readJsonIfExists(path.join(profileDir, 'node_modules', ...name.split('/'), 'package.json'));
    const rec = {
      name,
      listed,
      pinned: pinned ?? null,
      installed: pkg?.version ?? null,
      peers: {},
      failing: {},
      hasPeers: false,
      exempted: false,
      reason: '',
    };
    if (!pkg) {
      rec.reason = '读不到它的 package.json（可能没装上）';
      plugins.push(rec);
      continue;
    }
    const { dshPeers, failing } = evaluatePeers(pkg.peerDependencies, target, semver);
    rec.peers = dshPeers;
    rec.failing = failing;
    rec.hasPeers = Object.keys(dshPeers).length > 0;
    const table = compat?.exemptions ?? compat;
    const exempt = table?.[`${name}@${pkg.version}`];
    rec.exempted = Array.isArray(exempt) && exempt.includes(target);
    if (!rec.hasPeers) {
      rec.reason = '没有声明对 dsh 的版本要求 —— 内核不会拦它，但也没有任何兼容承诺';
    } else if (Object.keys(failing).length === 0) {
      rec.reason = shortPeers(dshPeers);
    } else {
      const ranges = [...new Set(Object.values(failing).map(String))];
      rec.reason = `要求 ${ranges.join(' / ')}，目标 ${target} 不在其中`;
      if (rec.exempted) rec.reason += '（profile 里有豁免，内核会放行）';
    }
    plugins.push(rec);
  }
  return { target, consequence: consequenceOf(target, semver), plugins };
}

function shortRange(range) {
  const text = String(range);
  return text.length > 52 ? `${text.slice(0, 49)}…` : text;
}

function shortPeers(dshPeers) {
  const direct = dshPeers['@deepseek-ai/dsh'];
  if (direct) return `要求 @deepseek-ai/dsh: ${shortRange(direct)}`;
  const names = Object.keys(dshPeers);
  return `符合 ${names.length} 个 dsh 包的要求（如 ${names[0]}: ${shortRange(dshPeers[names[0]])}）`;
}
