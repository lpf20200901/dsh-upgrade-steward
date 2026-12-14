# v1.0.2 任务拆分与状态

## 开发

- [x] `src/versions.mjs`：`NPM_TTL_MS = 30min` + `isFreshNpm()`
- [x] `src/state.mjs`：`upgradeLookup` 对所有已装插件查 npm；`refresh` 透传；缓存按条判新鲜
- [x] `src/api.mjs`：`/state` 接 `refresh`
- [x] `client/client.js`：`load(target, { refresh })`、「重新检查」强制刷新、批量后自动重读
- [x] 单测：core 31 断言、workbench 10 断言全绿
- [x] 真机：`assembleState` 用 target `0.3.0-rc.1` 跑通（blocked 0）

## 部署与验证

- [x] `node scripts/deploy-local.mjs` 写进 `~/.dsh/profiles/desktop`
- [x] profile 内把 memory-delta 升到 1.4.1、product-insight 升到 0.2.1（走本插件执行器）
- [x] steward 本地保持 1.0.2（**不要**用 npm 的 1.0.1 覆盖，否则回退成旧代码）
- [ ] 用户重启 DSH → 面板对 target `0.3.0-rc.1` 复验：无「无解」、旧版行有「升级」、重新检查能拉到 1.0.2 之后的新版

## 发版（待用户点头）

- [ ] 写 `发布说明-v1.0.2.md`（已写）
- [ ] 提交 → 打 tag `v1.0.2` → 推 GitHub/Gitee → 建两个 Release（附件 tgz）
- [ ] npm：Release 发布后 Trusted Publisher 自动发 1.0.2
- [ ] 市场条目：`.tmp-registry` 改 `lpf20200901__dsh-upgrade-steward.yml` 的 tarball 到 v1.0.2 并开 PR
