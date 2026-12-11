# v0.2.0 任务账（tasks.md）

> 第一批 = 插件升级执行器（工作台升级执行器留第二批）。变更说明见 `01-变更说明.md`。

## build

- [x] `src/execute.mjs`：计划校验（包名/版本正则、必须在 profile 依赖里）、锁、先日志后动手、回退计划、pnpm 定位
- [x] 路由：`/plan`、`/execute`（要 `confirm: true`）、`/operations`、`/rollback`、`/services`（宿主服务探测）
- [x] 面板：行内「升级」（二次确认）、「操作记录」卡片（状态 / from→to / 回退按钮）
- [x] 测试：执行器 6 条用例（注入拒绝、先日志、失败留痕、锁、回退门槛、没有 pnpm 不硬来）
- [x] **修掉测试假绿**：`checkAsync` 原来没被 await，异步用例在汇总之后才跑、失败也 exit 0（`collectProfile is not defined` 就是这样被藏住的）
- [x] 修掉降级路径真 bug：`state.mjs` 用了未导入的 `collectProfile` / `readJsonIfExists` → 改从 `compat.mjs` 共用
- [x] **真机验收**：重启后 `/operations` 有新路由、面板出现「操作记录」卡片、`/services` 报出宿主没有 `desktopPnpm`（已验）
- [x] 按 `/services` 结果决定通道：**接插件市场自己的升级接口**（`/dsh-market/update`、`/dsh-market/rollback`），pnpm 通道保留但本机跑不了
- [x] 市场通道真机跑通：`@liustack/modlens` 3.27.6 → **3.28.1**（200 + 热加载 + 留回退点）
- [x] 修掉 202 返回嵌套（`operation.operationId`）与「HTTP 202」误报；`AGENTS_RUNNING` / `OPERATION_BUSY` 翻成人话


## 第二批（进行中）

- [x] **回退真通道**：接宿主自带的包管理器 —— `ctx.get('profileContext').packageManager` 给出 `{ command, args, env }`
      （市场内部 `hostPackageManagerOf` 读的就是这条，本机实测它跑得起 pnpm），执行器改成"宿主命令优先、pnpm 兜底"；
      市场通道升级成功后补记一条本机日志（`/record`），回退时用它把 `from` 那个版本真装回去
- [x] **真机闭环（2026-12-11 15:40）**：`/services` 报 `fromHost:true`、命令是 `DeepSeek Harness.exe --expose-internals …pnpm.mjs`；
      `@michengai/dsh-im-connect` 1.0.60 → 回退 1.0.58（exitCode 0，约 7s）→ 再升回 1.0.60，面板「操作记录」三条都在、可回退项带「回退」按钮
- [x] **用它真升三个包（2026-12-11 15:46）**：`dsh-cost-meter` 1.9.102→1.9.108、`dsh-context` 0.90.1→0.93.0、
      `dsh-memory-delta` 1.3.4→1.4.0，全部 exitCode 0、读回版本一致；pnpm 跑完没把 `file:` 装的 dsh-upgrade-steward 当 extraneous 删掉
- [x] 修掉计数自相矛盾：头部「市场可升级」原来直接数市场清单长度（刚升完的还留在清单里），改成只数"和已装版本不同"的
- [x] **工作台升级执行（官方桌面版 v1，2026-12-11）**：`src/workbench.mjs`（feed 解析 / 判定 / 下载 / sha512 校验 / 启动安装器）、
      路由 `/workbench/plan|download|install`、面板「查官方安装包 → 下载或重装 → 启动安装器」；测试 10 条；真机 feed 实测可用
- [ ] 工作台升级回退：安装包级别没有"装回旧版"的官方通道 → 需要保留旧安装包并引导用户手动装（另写 01）
- [ ] 社区版工作台升级：新版只有安装器、且本机已卸载社区版 → 用户定"这一版先不做，以后有空再说"
- [x] **批量升级（2026-12-11）**：`POST /batch` 按顺序逐条跑同一个执行器（每条自己的日志与锁、一条失败不影响后面、上限 20 条）；
      面板「全部升级（N）」两次确认 + 一条汇总（成功/失败名单）+ 自动刷新操作记录
- [x] **批量真机验收（2026-12-11 16:20）**：先退 im-connect 到 1.0.58，面板点「全部升级（2）」→ 汇总"成功 2 / 失败 0"，
      `dshmarket 1.85.2→1.88.0`、`@michengai/dsh-im-connect 1.0.58→1.0.60` 都装成，操作记录各一条且带回退；
      `dshmarket` 自升（原以为风险高）实测没出问题，升完市场 API 仍 200
- [x] 批量后自动重读状态（原来表格停在旧版本上，容易被当成"没生效"）
- [ ] 工作台安装包清理提示（下载后占 300 MB，用完要提醒删 / 自动删）
