/**
 * 采集本机事实：DSH home / profile / 安装目录 / 工作台版本 / 渠道。
 *
 * 事实来源（都是"本机已有文件"，不靠猜）：
 *   · `$DSH_HOME`（内核的覆盖变量；桌面版常常没设 → 退回 `~/.dsh`）
 *   · `$DSH_PROFILE_DIR` / `$DSH_PROFILE`（宿主自己导出的当前 profile）
 *   · `$DSH_INSTALL_DIR` 指向安装包里的 `@deepseek-ai/dsh` 目录，它的 package.json 版本 = 跑着的版本
 *     （依据 dsh-doc `references/locate-docs.md`：该文件 name 为 `@deepseek-ai/dsh` 时，version 即当前 CLI 包）
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { readJsonIfExists } from './compat.mjs';

export function resolvePaths(env = process.env, home = os.homedir()) {
  const expand = (value) => (typeof value === 'string' && value.trim() ? value.trim().replace(/^~/, home) : '');
  const dshHome = expand(env.DSH_HOME) || path.join(home, '.dsh');
  const profileDir = expand(env.DSH_PROFILE_DIR);
  return {
    home,
    dshHome,
    profileName: expand(env.DSH_PROFILE) || 'desktop',
    profileDir: profileDir || path.join(dshHome, 'profiles', 'desktop'),
    installDir: expand(env.DSH_INSTALL_DIR),
    stateDir: path.join(dshHome, 'storages', 'dsh-upgrade-steward'),
  };
}

/** 安装目录形如 `<app>/resources/app.asar/dsh/node_modules/@deepseek-ai/dsh`。 */
export function locateAsar(installDir) {
  if (!installDir) return null;
  const marker = 'app.asar';
  const index = installDir.indexOf(marker);
  if (index < 0) return null;
  const asarPath = installDir.slice(0, index + marker.length);
  const inner = installDir.slice(index + marker.length).replace(/^[\\/]+/, '').replace(/\\/g, '/');
  return { asarPath, inner, appRoot: path.dirname(path.dirname(asarPath)) };
}

/**
 * 读 asar 内的文件。插件跑在 Electron 宿主里时 `fs` 已被打过 asar 补丁，
 * 但**测试进程是裸 node**，读不到 → 所以这里自己解 asar 头，两条路都通。
 */
export function readAsarJson(asarPath, entryPath) {
  let fd = null;
  try {
    fd = fs.openSync(asarPath, 'r');
    const head = Buffer.alloc(16);
    fs.readSync(fd, head, 0, 16, 0);
    const pickleSize = head.readUInt32LE(4);
    const jsonLength = head.readUInt32LE(12);
    const headerBuf = Buffer.alloc(jsonLength);
    fs.readSync(fd, headerBuf, 0, jsonLength, 16);
    const header = JSON.parse(headerBuf.toString('utf8'));
    const base = 8 + pickleSize;
    let cur = header.files;
    let node = null;
    for (const segment of entryPath.split('/')) {
      const next = cur?.[segment];
      if (!next) return null;
      node = next;
      cur = next.files ?? next;
    }
    if (typeof node?.size !== 'number' || node.unpacked) return null;
    const buf = Buffer.alloc(node.size);
    fs.readSync(fd, buf, 0, node.size, base + Number(node.offset));
    return JSON.parse(buf.toString('utf8').replace(/\0+$/, ''));
  } catch {
    return null;
  } finally {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        /* 关不上也不影响读到的内容 */
      }
    }
  }
}

/**
 * 安装目录候选。`DSH_INSTALL_DIR` 是内核导出的捷径，但**桌面版宿主进程里常常没有它**
 * （实测官方版 0.2.2 就没设），所以再按进程自身位置兜底：
 * `process.resourcesPath`（Electron 主进程）→ 从 `process.execPath` 往上找 `resources/app.asar`。
 * 全是"读本机已有文件"，找不到就返回空数组（交给上层降级，不猜）。
 */
export function installDirCandidates(env = process.env) {
  const out = [];
  const push = (value) => {
    if (typeof value === 'string' && value.trim() && !out.includes(value.trim())) out.push(value.trim());
  };
  push(env.DSH_INSTALL_DIR);
  push(env.DSH_APP_DIR);
  try {
    const resources = process.resourcesPath;
    if (typeof resources === 'string' && resources) push(path.join(resources, 'app.asar', 'dsh'));
  } catch {
    /* 裸 node 里没有 resourcesPath */
  }
  try {
    let dir = path.dirname(process.execPath || '');
    for (let depth = 0; depth < 5 && dir; depth += 1) {
      push(path.join(dir, 'resources', 'app.asar', 'dsh'));
      const next = path.dirname(dir);
      if (next === dir) break;
      dir = next;
    }
  } catch {
    /* execPath 不可用就跳过 */
  }
  // 宿主是靠命令行启动的：argv 里常常直接带着 `.../resources/app.asar/dsh/bin/...`
  try {
    for (const arg of process.argv ?? []) {
      const text = String(arg ?? '');
      const index = text.indexOf('app.asar');
      if (index < 0) continue;
      const asarPath = text.slice(0, index + 'app.asar'.length);
      push(path.dirname(asarPath)); // <app>/resources
      push(`${asarPath}${path.sep}dsh`);
    }
  } catch {
    /* argv 不可读就跳过 */
  }
  return out;
}

/** 工作台版本：安装目录候选逐个试（asar 内外都试），其次 profile 里的 `@deepseek-ai/dsh`。 */
export function hostInfo(paths, env = process.env) {
  const candidates = [paths.installDir, ...installDirCandidates(env)].filter(Boolean);
  for (const candidate of candidates) {
    const asar = locateAsar(candidate);
    // 候选可能直接给到 `node_modules/@deepseek-ai/dsh`，也可能给到 `.../app.asar/dsh`
    const localPaths = [candidate, path.join(candidate, 'node_modules', '@deepseek-ai', 'dsh')];
    for (const local of localPaths) {
      const direct = readJsonIfExists(path.join(local, 'package.json'));
      if (direct && typeof direct.version === 'string' && (!direct.name || direct.name === '@deepseek-ai/dsh')) {
        return {
          name: 'DSH 工作台',
          version: direct.version,
          packageName: direct.name ?? '@deepseek-ai/dsh',
          source: '安装目录',
          installDir: local,
          profileDir: paths.profileDir,
        };
      }
    }
    if (asar?.inner) {
      for (const inner of [`${asar.inner}/package.json`, `${asar.inner}/node_modules/@deepseek-ai/dsh/package.json`]) {
        const packed = readAsarJson(asar.asarPath, inner);
        if (packed && typeof packed.version === 'string' && (!packed.name || packed.name === '@deepseek-ai/dsh')) {
          return {
            name: 'DSH 工作台',
            version: packed.version,
            packageName: packed.name ?? '@deepseek-ai/dsh',
            source: '安装目录（asar）',
            installDir: candidate,
            profileDir: paths.profileDir,
          };
        }
      }
    }
  }
  const fromProfile = readJsonIfExists(path.join(paths.profileDir, 'node_modules', '@deepseek-ai', 'dsh', 'package.json'));
  if (fromProfile && typeof fromProfile.version === 'string') {
    return {
      name: 'DSH 工作台',
      version: fromProfile.version,
      packageName: fromProfile.name ?? '@deepseek-ai/dsh',
      source: 'profile',
      installDir: paths.installDir || null,
      profileDir: paths.profileDir,
    };
  }
  return {
    name: 'DSH 工作台',
    version: null,
    packageName: null,
    source: '未知',
    installDir: paths.installDir || null,
    profileDir: paths.profileDir,
    error: '读不到工作台版本（DSH_INSTALL_DIR 没设、进程位置也推不出安装目录、profile 里也没有 @deepseek-ai/dsh）',
  };
}

/** 外壳版本：应用根（asar 内 `package.json`）优先，其次 asar 同级目录；读不到就 null，不编造。 */
export function shellInfo(paths, env = process.env) {
  for (const candidate of [paths.installDir, ...installDirCandidates(env)].filter(Boolean)) {
    const asar = locateAsar(candidate);
    if (!asar) continue;
    const packed = readAsarJson(asar.asarPath, 'package.json');
    const disk = readJsonIfExists(path.join(asar.appRoot, 'package.json'));
    const pkg = packed?.version ? packed : disk;
    if (pkg && typeof pkg.version === 'string') {
      return { version: pkg.version, name: pkg.productName || pkg.name || 'DSH Desktop', channel: 'stable' };
    }
  }
  return null;
}

export function ensureDir(dir) {
  try {
    fs.mkdirSync(dir, { recursive: true });
    return true;
  } catch {
    return false;
  }
}
