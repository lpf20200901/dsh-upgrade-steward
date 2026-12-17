# v1.0.3 任务清单

- [x] 复现：读 `/dsh-market/updates`、直接 `POST /dsh-market/update` 拿 409 `staleTarget`；
      带 `eligibleVersion` 后 200（2026-12-17）
- [x] 定位根因：市场发布等待期 + 我们目标版本用的是 npm 最新版（`docs/product/DECISIONS.md` 2026-12-17）
- [x] 改 `client/client.js`：读 `/dsh-market/updates`、带 `eligibleVersion`、等待期文案、成功重读
- [x] 新增 `test/market-client-tests.mjs`（5 断言，源码契约）并挂进 `npm test`
- [x] 全量测试：core 31 + workbench 10 + market-client 5 全绿
- [x] 部署 profile（1.0.3）并真机走 UI：skills-manager 1.5.9 → 1.5.15（市场日志 exit=0）
- [ ] 发版 v1.0.3：GitHub / Gitee tag + Release（带 tgz）、npm（Trusted Publisher）、市场条目、推荐目录
