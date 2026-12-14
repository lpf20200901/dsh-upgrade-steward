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
- [x] 用户重启 DSH → 面板对 target `0.3.0-rc.1` 复验：无「无解」、旧版行有「升级」、重新检查能拉到最新版
  （2026-12-14 实机：把 memory-delta 退回 1.4.0 后立刻出现 `1.4.0 → 1.4.1 升级`，验完恢复 1.4.1）

## 发版

- [x] 写 `发布说明-v1.0.2.md`（已写）
- [x] 提交 `f60e808` → 打 tag `v1.0.2`（tag 对象 `3fbf84d`）→ 推 GitHub/Gitee（`ls-remote` 一致）
- [x] GitHub Release v1.0.2（08:26:22Z，附件 73,439 字节 uploaded，digest 与本地 sha256 一致）
- [x] npm：Trusted Publisher 自动发 `1.0.2`（08:28:45Z，`latest`）
- [x] Gitee 发行版 v1.0.2（tgz 附件后补上传）
- [x] 市场条目：`.tmp-registry` 的 `lpf20200901__dsh-upgrade-steward.yml` 改到 v1.0.2（commit `6771b54d4`），PR #22408 标题已改、check `in_progress` 等待中
- [ ] 等 PR #22408 合并 → 市场收录 v1.0.2

