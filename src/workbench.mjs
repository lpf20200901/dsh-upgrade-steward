/**
 * 工作台（DSH 桌面版）升级：只做官方桌面版这一条真实通道。
 *
 * 事实来源（2026-12-11 实测）：
 *   · 官方更新器读 `https://download.deepseek.com/dsh-desk/feeds/win-x64/stable.yml`
 *     —— electron-updater 的 YAML：`version` / `path` / `sha512`(base64) / `size`，安装包是 NSIS。
 *   · 只有 `stable.yml` 存在；`latest.yml` / `alpha.yml` / `beta.yml` / `rc.yml` 全 404。
 *     GitHub releases 里能列出 45 个版本号，但**没有资产**；alpha 的 bin 路径实测也 404。
 *     所以"可下载的版本"以 feed 为准，不能拿版本号列表冒充可安装。
 *
 * 这一层不碰宿主对象：网络与启动安装器都由调用方正门面注入，测试可替换。
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

export const FEED_BASE = 'https://download.deepseek.com/dsh-desk/feeds/win-x64/';
export const CHANNELS = ['stable'];

/** 拉官方 feed（stable 是唯一存在的通道），解析成对象。 */
export async function fetchFeed({ channel = 'stable', fetchImpl = fetch, timeoutMs = 15000 } = {}) {
  if (!CHANNELS.includes(channel)) return { ok: false, error: `不支持的通道：${channel}（目前只有 stable 有 feed）` };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(`${FEED_BASE}${channel}.yml`, { signal: controller.signal });
    if (!response.ok) return { ok: false, error: `官方 feed 返回 HTTP ${response.status}` };
    const text = await response.text();
    const feed = parseFeed(text);
    if (!feed.version) return { ok: false, error: '官方 feed 里没有 version' };
    return { ok: true, channel, feed };
  } catch (error) {
    const reason = error?.name === 'AbortError' ? `超过 ${timeoutMs}ms 没有响应` : (error?.message ?? String(error));
    return { ok: false, error: `拉官方 feed 失败：${reason}` };
  } finally {
    clearTimeout(timer);
  }
}

/** 极简 YAML：只吃 electron-updater 那两种写法（`key: value` 与 `key: >-` 折叠块），多行块按行拼接。 */
export function parseFeed(text) {
  const out = {};
  const lines = String(text).split(/\r?\n/);
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (!line.trim() || line.startsWith('#')) continue;
    const match = /^([A-Za-z0-9_]+):\s*(.*)$/.exec(line);
    if (!match) continue; // 缩进行（files[] 里的 url/size 等）不在这里取
    const [, key, rawValue] = match;
    if (rawValue === '>-' || rawValue === '>' || rawValue === '|') {
      const parts = [];
      while (index + 1 < lines.length && /^\s+\S/.test(lines[index + 1])) {
        parts.push(lines[index + 1].trim());
        index += 1;
      }
      out[key] = parts.join('');
    } else {
      out[key] = rawValue.trim().replace(/^['"]|['"]$/g, '');
    }
  }
  // size 只出现在 `files:` 那条里（缩进行），顶层没有 —— 取第一个数字即可
  if (!out.size) {
    const sizeLine = lines.find((line) => /^\s+size:\s*\d+\s*$/.test(line));
    if (sizeLine) out.size = sizeLine.split(':')[1].trim();
  }
  return out;
}

function compareVersions(a, b) {
  const parse = (value) => {
    const [core, pre = ''] = String(value).replace(/^v/, '').split('-');
    return {
      nums: core.split('.').map((part) => Number(part) || 0),
      pre: pre ? pre.split('.') : [],
    };
  };
  const left = parse(a);
  const right = parse(b);
  const length = Math.max(left.nums.length, right.nums.length);
  for (let index = 0; index < length; index += 1) {
    const l = left.nums[index] ?? 0;
    const r = right.nums[index] ?? 0;
    if (l !== r) return l > r ? 1 : -1;
  }
  // 主版本相同：没有预发布段的更大（semver：1.0.0 > 1.0.0-rc.1）
  if (!left.pre.length && !right.pre.length) return 0;
  if (!left.pre.length) return 1;
  if (!right.pre.length) return -1;
  const preLength = Math.max(left.pre.length, right.pre.length);
  for (let index = 0; index < preLength; index += 1) {
    const l = left.pre[index];
    const r = right.pre[index];
    if (l === undefined) return -1;
    if (r === undefined) return 1;
    const lNum = /^\d+$/.test(l);
    const rNum = /^\d+$/.test(r);
    if (lNum && rNum) {
      if (Number(l) !== Number(r)) return Number(l) > Number(r) ? 1 : -1;
      continue;
    }
    if (l !== r) return l > r ? 1 : -1;
  }
  return 0;
}

export { compareVersions };

/**
 * 一次"工作台能不能升"的判定：以 feed 为准。
 * `to` 缺省 = feed 里的版本；给了 `to` 就必须与 feed 版本一致才允许下载（只有 feed 上的版本才有安装包）。
 */
export function planWorkbench({ installedVersion, feed, to = null } = {}) {
  if (!feed || typeof feed !== 'object') return { ok: false, error: '拿不到官方 feed' };
  const version = typeof feed.version === 'string' ? feed.version.trim() : '';
  if (!version) return { ok: false, error: 'feed 里没有 version' };
  const url = typeof feed.path === 'string' ? feed.path.trim() : '';
  if (!/^https:\/\//.test(url)) return { ok: false, error: 'feed 里没有可下载的安装包地址（path 缺失或不是 https）' };
  const sha512 = typeof feed.sha512 === 'string' ? feed.sha512.trim() : '';
  if (!sha512) return { ok: false, error: 'feed 里没有 sha512，校验不了，不下载' };
  const size = Number(feed.size);
  if (!Number.isFinite(size) || size <= 0) return { ok: false, error: 'feed 里没有有效 size，校验不了，不下载' };

  if (to !== null && to !== version) {
    return {
      ok: false,
      error: `只有稳定通道 ${version} 有安装包；${String(to)} 在 feed 上没有可下载文件（版本号列表不等于可安装）`,
    };
  }
  const current = typeof installedVersion === 'string' ? installedVersion : '';
  const comparison = current ? compareVersions(version, current) : 1;
  return {
    ok: true,
    plan: {
      kind: 'workbench',
      channel: 'stable',
      from: current || null,
      to: version,
      url,
      size,
      sha512,
      releaseDate: typeof feed.releaseDate === 'string' ? feed.releaseDate : null,
      // 只有比已装新才值得下；相同时界面显示"已是最新"，不拦着用户手动重装
      newer: comparison > 0,
      same: comparison === 0,
    },
  };
}

/** sha512 比对：feed 给的是 base64，文件算出来也是 base64。 */
export function verifyInstaller(file, { size, sha512 } = {}) {
  if (typeof file !== 'string' || !fs.existsSync(file)) return { ok: false, error: '安装包文件不存在' };
  const stat = fs.statSync(file);
  if (Number.isFinite(size) && stat.size !== size) {
    return { ok: false, error: `大小对不上：期望 ${size}，实际 ${stat.size}（下载可能没完成）` };
  }
  const actual = crypto.createHash('sha512').update(fs.readFileSync(file)).digest('base64');
  if (actual !== sha512) return { ok: false, error: 'sha512 对不上：下载内容与官方 feed 不一致，已拒绝' };
  return { ok: true, size: stat.size, sha512: actual };
}

/** 安装包落地目录：本机 C 盘紧张，优先放 D:\Cache（存在才用），否则退回系统临时目录。 */
export function resolveDownloadDir({ env = process.env } = {}) {
  const override = env.DSH_UPGRADE_STEWARD_DOWNLOAD_DIR;
  if (typeof override === 'string' && override.trim()) return override.trim();
  const preferred = 'D:\\Cache\\dsh-upgrade-steward';
  try {
    if (fs.existsSync('D:\\Cache')) {
      fs.mkdirSync(preferred, { recursive: true });
      return preferred;
    }
  } catch (error) {
    // 盘不可写就退回临时目录
  }
  return path.join(os.tmpdir(), 'dsh-upgrade-steward');
}

/** 安装包落地目录：临时区，按版本分文件，不放进 profile。 */
export function installerPath(dir, version) {
  return path.join(dir, `deepseek-harness-${version}-win-x64.exe`);
}

/**
 * 下载并校验。`fetchImpl` 默认全局 fetch（Node 24 有）。
 * 返回 `{ ok, file, size, verified }`；失败不留半个文件冒充好的。
 */
export async function downloadInstaller(plan, { dir, fetchImpl = fetch, onProgress = () => {} } = {}) {
  if (!plan || !plan.url) return { ok: false, error: '没有下载计划' };
  fs.mkdirSync(dir, { recursive: true });
  const file = installerPath(dir, plan.to);
  const temp = `${file}.part`;
  let response;
  try {
    response = await fetchImpl(plan.url);
  } catch (error) {
    return { ok: false, error: `下载失败：${error?.message ?? String(error)}` };
  }
  if (!response.ok || !response.body) {
    return { ok: false, error: `下载失败：HTTP ${response.status}` };
  }
  const total = Number(response.headers?.get?.('content-length')) || plan.size || 0;
  const out = fs.createWriteStream(temp);
  let written = 0;
  try {
    for await (const chunk of response.body) {
      out.write(chunk);
      written += chunk.length;
      if (total) onProgress({ written, total });
    }
  } catch (error) {
    out.destroy();
    fs.rmSync(temp, { force: true });
    return { ok: false, error: `下载中断：${error?.message ?? String(error)}` };
  }
  await new Promise((resolve) => out.end(resolve));
  const verified = verifyInstaller(temp, { size: plan.size, sha512: plan.sha512 });
  if (!verified.ok) {
    fs.rmSync(temp, { force: true });
    return { ok: false, error: verified.error };
  }
  fs.rmSync(file, { force: true });
  fs.renameSync(temp, file);
  return { ok: true, file, size: verified.size };
}

/**
 * 启动安装器。**先退出 DSH 再由安装器接管**才是干净路径，
 * 所以我们不在这里杀进程：把安装器 detached 起起来，界面负责告诉用户"点完下一步它会替换 DSH"。
 */
export function launchInstaller(file, { spawnImpl = spawn } = {}) {
  if (typeof file !== 'string' || !fs.existsSync(file)) return { ok: false, error: '安装包不存在，先下载' };
  try {
    const child = spawnImpl(file, [], { detached: true, stdio: 'ignore', windowsHide: false });
    child.unref?.();
    return { ok: true, pid: child.pid ?? null };
  } catch (error) {
    return { ok: false, error: `启动安装器失败：${error?.message ?? String(error)}` };
  }
}
