// 开发态部署：把仓库里的文件覆盖到 profile 的 node_modules/dsh-upgrade-steward。
// 只覆盖、不删目录（DSH 正在运行时删目录会 EPERM）；新文件用 recursive copy 补上。
// 用法：node scripts/deploy-local.mjs [profileDir]
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const profile = process.argv[2] || path.join(os.homedir(), '.dsh', 'profiles', 'desktop');
const target = path.join(profile, 'node_modules', 'dsh-upgrade-steward');
if (!fs.existsSync(target)) {
  console.error('目标目录不存在，先跑 scripts/install-local.ps1 -Apply：' + target);
  process.exit(1);
}

const items = ['package.json', 'cordis.patch.yml', 'README.md', 'README.zh.md', 'LICENSE', 'src', 'client'];
for (const item of items) {
  const source = path.resolve(item);
  if (!fs.existsSync(source)) continue;
  fs.cpSync(source, path.join(target, item), { recursive: true, force: true });
}

const repoVersion = JSON.parse(fs.readFileSync(path.resolve('package.json'), 'utf8')).version;
const deployedVersion = JSON.parse(fs.readFileSync(path.join(target, 'package.json'), 'utf8')).version;
console.log(`deployed ${deployedVersion} -> ${target}`);
if (repoVersion !== deployedVersion) {
  console.error(`版本没对上：仓库 ${repoVersion} vs 部署 ${deployedVersion}`);
  process.exit(1);
}
