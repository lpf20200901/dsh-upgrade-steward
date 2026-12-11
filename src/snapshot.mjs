/**
 * 升级前快照：只写「升级前能复现本机状态」的最小事实（不复制整个安装目录）。
 *
 * 目录形状（也是 v0.2.0 回退流程要读的格式，schema 固定为 1）：
 *   <stateDir>/snapshots/<YYYYMMDD-HHmmss>/meta.json
 *
 * 为什么记 peer 声明而不是只记版本号：恢复时要能回答"当时它为什么能加载"，
 * 只留版本号，等插件发了新版就再也复原不出来了。
 */

import fs from 'node:fs';
import path from 'node:path';

export const SNAPSHOT_SCHEMA = 1;
const KEEP_DEFAULT = 10;

export function stampOf(date = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
}

export function snapshotsDir(stateDir) {
  return path.join(stateDir, 'snapshots');
}

export function listSnapshots(stateDir) {
  const dir = snapshotsDir(stateDir);
  let names = [];
  try {
    names = fs.readdirSync(dir, { withFileTypes: true })
      .filter((ent) => ent.isDirectory())
      .map((ent) => ent.name)
      .sort()
      .reverse();
  } catch {
    return [];
  }
  return names.map((name) => {
    const meta = path.join(dir, name, 'meta.json');
    let at = null;
    let hostVersion = null;
    try {
      const data = JSON.parse(fs.readFileSync(meta, 'utf8'));
      at = data?.at ?? null;
      hostVersion = data?.host?.version ?? null;
    } catch {
      /* 半截文件也算"有一次快照"，只是读不出细节 */
    }
    return { name, dir: path.join(dir, name), at, hostVersion };
  });
}

/** 写一份快照；keep 是保留份数（默认 10，**超出的最旧那份才删**，绝不先删后写）。 */
export function writeSnapshot(stateDir, payload, { keep = KEEP_DEFAULT, now = new Date() } = {}) {
  const dir = path.join(snapshotsDir(stateDir), stampOf(now));
  fs.mkdirSync(dir, { recursive: true });
  const record = { schema: SNAPSHOT_SCHEMA, at: now.toISOString(), ...payload };
  fs.writeFileSync(path.join(dir, 'meta.json'), `${JSON.stringify(record, null, 2)}\n`, 'utf8');
  const all = listSnapshots(stateDir);
  const removed = [];
  for (const item of all.slice(keep)) {
    try {
      fs.rmSync(item.dir, { recursive: true, force: true });
      removed.push(item.name);
    } catch {
      /* 删不掉旧快照不是升级的阻塞项 */
    }
  }
  return { dir, name: path.basename(dir), at: record.at, count: all.length - removed.length, removed };
}
