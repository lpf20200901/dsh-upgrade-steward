/**
 * 版本清单：GitHub Releases（工作台可升版本）与 npm registry（插件可升版本）。
 *
 * 两条纪律：
 *   · **网络只影响"能升到哪"，不影响"本机是什么"** —— 拉不到就返回 cached/error，面板照常显示本地事实；
 *   · 24 小时 TTL 落盘缓存，避免每次开面板都打 API（GitHub 未登录限流 60 次/小时）。
 */

import fs from 'node:fs';
import path from 'node:path';

export const RELEASES_URL = 'https://api.github.com/repos/deepseek-ai/deepseek-harness/releases?per_page=100';
export const NPM_LATEST_URL = (name) => `https://registry.npmjs.org/${name.replace('/', '%2F')}/latest`;
const TTL_MS = 24 * 60 * 60 * 1000;
// npm 的"有没有新版"必须比"工作台有哪些版本"换得更勤：发版当天，24 小时缓存会让面板
// 一直说"已是最新"（用户看到的版本停在旧版，还以为我们没发）。半小时够短，也不会打爆 registry。
export const NPM_TTL_MS = 30 * 60 * 1000;

export function readCache(file) {
  try {
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    return data && typeof data === 'object' ? data : null;
  } catch {
    return null;
  }
}

export function writeCache(file, data) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
    return true;
  } catch {
    return false;
  }
}

export function isFresh(cache, now = Date.now()) {
  const at = cache?.fetchedAt ? Date.parse(cache.fetchedAt) : 0;
  return Number.isFinite(at) && now - at < TTL_MS;
}

/** npm 查询结果按条判断新鲜度（每条自带 fetchedAt）。 */
export function isFreshNpm(entry, now = Date.now()) {
  const at = entry?.fetchedAt ? Date.parse(entry.fetchedAt) : 0;
  return Number.isFinite(at) && now - at < NPM_TTL_MS;
}

/** GitHub release tag 形如 `dsh-v0.2.2-rc.5`；只认能解析成 semver 的。 */
export function tagToVersion(tag, semver) {
  const text = String(tag ?? '').trim().replace(/^dsh-v/, '');
  return semver.valid(text) ? text : null;
}

export function parseReleases(payload, semver) {
  const tags = (Array.isArray(payload) ? payload : [])
    .map((item) => tagToVersion(item?.tag_name, semver))
    .filter(Boolean);
  const sorted = [...new Set(tags)].sort((a, b) => semver.rcompare(a, b));
  const stable = sorted.find((version) => !semver.prerelease(version)) ?? null;
  const prerelease = sorted.find((version) => Boolean(semver.prerelease(version))) ?? null;
  return { all: sorted, stable, prerelease };
}

async function fetchJson(url, { fetchImpl, timeoutMs = 15000 }) {
  const impl = fetchImpl ?? globalThis.fetch;
  if (typeof impl !== 'function') throw new Error('当前环境没有 fetch');
  const controller = typeof AbortController === 'function' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
  try {
    const res = await impl(url, {
      signal: controller?.signal,
      headers: { accept: 'application/json', 'user-agent': 'dsh-upgrade-steward' },
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * 拉 GitHub Releases 并缓存。返回 `{ ...parseReleases, fetchedAt, error? }`。
 * 失败时**不编造**：返回上次缓存并标 `stale`，没缓存就返回 `all: []` + error。
 */
export async function loadWorkbenchVersions({ semver, cacheFile, fetchImpl, timeoutMs, force = false }) {
  const cache = readCache(cacheFile);
  if (!force && cache && isFresh(cache) && Array.isArray(cache.all)) {
    return { ...cache, fresh: true };
  }
  try {
    const payload = await fetchJson(RELEASES_URL, { fetchImpl, timeoutMs });
    const parsed = parseReleases(payload, semver);
    const next = { ...parsed, fetchedAt: new Date().toISOString() };
    writeCache(cacheFile, next);
    return { ...next, fresh: true };
  } catch (error) {
    const message = error?.message ?? String(error);
    return { all: [], stable: null, prerelease: null, fetchedAt: cache?.fetchedAt ?? null, error: message, stale: Boolean(cache) };
  }
}

/** 单个包的 npm 最新版 + 它声明的 peer（判断"升到这版会不会兼容"必须看新版的声明，而不是猜）。 */
export async function loadNpmLatest(name, { fetchImpl, timeoutMs }) {
  const payload = await fetchJson(NPM_LATEST_URL(name), { fetchImpl, timeoutMs });
  if (!payload || typeof payload.version !== 'string') throw new Error('registry 返回里没有 version');
  return { version: payload.version, peerDependencies: payload.peerDependencies ?? {} };
}
