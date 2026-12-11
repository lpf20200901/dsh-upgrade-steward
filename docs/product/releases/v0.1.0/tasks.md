# v0.1.0 任务账（tasks.md）

> 只记"要做的动作"和执行状态；结论成文后进 01~05。

## propose

- [x] 竞品与本生态同类调研（市场清单 + 官方更新源实测）→ `01-变更说明.md` 一、二节
- [x] 立项一页纸 `vision.md`
- [x] `backlog.md` / `DECISIONS.md` / `flow.json`
- [x] `01-变更说明.md` 初稿（3 项要做 / 5 条不做 / 6 条判据 / 3 条反对意见）
- [x] **用户定稿**（两版切片、面板 5 列、选择器三档+可展开）

## design

- [x] `02-设计与决策.md`（面板结构、数据来源、三条依据 + 四态、上游卡三期、快照格式、测试策略）
- [x] 上游卡接入口径定稿（v0.1.0 只接覆盖范围，正文与触点扫描押后）
- [x] 验掉「ASAR 读路径」：裸 node 读不到 asar → 自写 asar 头解析，读 `0.2.2-rc.5` 成功
- [x] 验掉「渠道值存储位置」：`resources/app-update.yml`（`channel: stable`、feed 指向 `download.deepseek.com/dsh-desk/feeds/win-x64/`）
- [x] 验掉「`app.getVersion()`」：等价物 = asar 内 `package.json` 的 version（宿主内跑时直接读，测试进程走 asar 解析）
- [ ] 验掉「GitHub 限流」（60 次/小时/IP）：未触发过；先按 24h 缓存兜，等真踩到再补认证口径
- [x] 拆 build 任务（见下）

## build

- [x] 骨架：`package.json` / `cordis.patch.yml` / `src/plugin.mjs` / `client/client.js`（main + sidebar.panellist）
- [x] `src/collect.mjs`：内核版本（含 asar）、外壳版本、插件清单与来源类型
- [x] `src/versions.mjs`：三档解析 + 全部版本（GitHub Releases）+ npm latest + 24h 缓存
- [x] `src/compat.mjs`：移植判定（`includePrerelease: true`、`workspace:*` 折算、非字符串范围算失败）
- [x] `src/upstream.mjs`：读 cards 快照算「N 段 / 有卡 X / 无卡 Y」，走不到必落 `uncovered`
- [x] `src/snapshot.mjs`：快照写入 / 列表 / 保留 10 份
- [x] 面板渲染：三段式、四态色与依据、离线降级、选择器三档 + 可展开
- [x] 测试：`test/core-tests.mjs` 18 断言全绿 + `test/live-smoke.mjs` 真机只读采集通过
- [ ] **真机验收**：装进 profile → 重启 → 打开侧栏图标，确认路由与主栏页面（需用户重启，本会话结束时再做）
- [x] README（中英）+ LICENSE + 致谢 + `scripts/install-local.ps1`（dry-run 默认）

