# 升级管家（dsh-upgrade-steward）

> DSH 工作台的升级副驾：**先把风险摊开，再问你升不升**；你点了头，它才动 profile。

## 它解决什么

DSH 内核升级时会重新校验每个插件的 `peerDependencies`，不达标的插件会被**静默禁用**
（0.2.x 起整行 disabled，界面上看起来就是"插件不见了"）。而社区走廊的经验既不全、又不一定对得上你机器上的版本。
所以升不升这件事，缺的不是一个按钮，而是**一张说清风险的表**。

升级管家把三件事串起来：

1. **预检**：目标版本视图 + 每个插件的四态判定（`可用` / `可升级` / `升级后禁用` / `未覆盖`），每格都带依据。
2. **执行**：单个或**批量**升级已装插件；每次写操作都先落日志再动手，可回退。
3. **工作台升级**：只认官方 feed 上的版本 —— 下载、`sha512` 校验、拉起官方安装器。

## 现在能做什么（v1.0.0）

**预检（只读）**

- 只读采集：工作台内核版本（含 `app.asar` 内读取）、外壳版本、当前 profile 的全部第三方插件
- 判定语义与内核一致：只认 `@deepseek-ai/dsh` / `@deepseek-ai/dsh-*` 两类 peer、`workspace:*` 折算、
  `includePrerelease: true`（与 `dsh-app-boot` 的 `evaluatePluginCompatibility()` 逐字一致）
- 四态：`ok` / `upgrade` / `blocked` / `uncovered`（上游没有覆盖 → 明确写"未覆盖"，绝不假装通过）
- 目标版本选择器：当前 / 最新稳定 / 最新预发布 / 全部版本（含 GitHub Release 与 npm 版本）
- 升级前快照（保留最近 10 份）

**插件升级与回退（写路径）**

- 单个升级 / **批量升级**：逐条走**同一个执行器**（每条自己的日志与锁，一条失败不中断后面，上限 20 条）
- 升级走插件市场自己的通道；**回退**用宿主自带的包管理器把旧版本真装回去
  （与市场内部用的是同一条命令）
- 只升市场认可的「成熟版」：市场有「发布等待期」时，行里会写「最新 X 还在等待期（约 … 后可装）」，
  升级请求会带上市场算出来的 `eligibleVersion`（不带上会被市场 409 `staleTarget` 打回）
- 每次写操作先写日志再动手；只有真的知道旧版本时才给回退按钮

**工作台升级（官方桌面版）**

- 只把官方 feed（`download.deepseek.com/dsh-desk/feeds/win-x64/stable.yml`）上的版本当作"可安装"：
  下载 → `sha512` + `size` 校验 → 拉起官方安装器
- GitHub Releases 的标签列表**不算**可安装版本（没有资产，点了必 404）
- 不提供工作台级别的回退：官方安装器只往前装

## 路线

- **v1.0.0**：预检 + 插件升级/回退 + 批量 + 工作台安装包通道（当前）
- **v1.1.0**：工作台安装包档案（回退素材）+ 社区版工作台升级
- **v1.2.0**：升级策略（如"预发布只在我点确认时"）与定时检查

## 安装

```powershell
# 插件市场装（推荐，装完完全退出 DSH 再启动）
# 或在 profile 里按包名装（npm）：
cd ~/.dsh
dsh plugin --profile desktop add dsh-upgrade-steward
# 或钉某个 tag：
dsh plugin --profile desktop add "github:lpf20200901/dsh-upgrade-steward#v1.0.0"
```

> `cordis.patch.yml` 已包含 `- insert:` 行；市场/CLI 安装时由宿主合并，手装时随目录一起拷过去。
> 装完要**完全退出 DSH 再启动**：路由与侧栏图标只在启动时注册。

## 判定边界（重要，别误解）

- **"可用"只回答"目标版本上会不会被内核拒载"**，不保证插件行为在新内核上完全正确。接口语义变化、运行时 bug 不在此列。
- **"未覆盖" ≠ 有问题**：它表示上游走廊里没有从当前版本到目标版本的卡，我们**没有依据**下结论，需要人工判断。
- 上游走廊最高只到 `0.2.0-rc.1`；本机在 `0.2.2-rc.5` —— **跨预发布小步（如 rc.1 → rc.5）本来就没有卡**，
  这是真实缺口，不是我们的 bug。
- 工作台升级只走"下载 + 校验 + 官方安装器"；安装器替换 DSH 那一步由官方程序完成，我们不接管安装目录。

## 测试

```powershell
node test/core-tests.mjs       # 29 断言：语义 / 分档 / 走廊 / 快照 / 执行器
node test/workbench-tests.mjs  # 10 断言：feed 解析 / 版本比较 / 校验 / 下载拒绝
node test/live-smoke.mjs       # 只读冒烟：对本机 profile 出一份 state
```

## 借鉴与致谢

- 判定语义照抄 DSH 内核 `@deepseek-ai/dsh-app-boot` 的 `evaluatePluginCompatibility()` 与 `semver` 的
  `includePrerelease` 行为；这是**接口契约**，不是代码借用。
- 上游版本卡来自 [oh-my-dsh/dsh-plugin-upgrade-skill](https://github.com/oh-my-dsh/dsh-plugin-upgrade-skill)（MIT）。
  本插件**不包含、不调用**它的任何文件：只读工作区里我们自己的派生快照
  （`tools/data/dsh-upgrade-skill/cards.json`，只存事实、不存上游原文）；上游出跨版本通则，我们做本机准入执行。
- 面板形态参考同作者插件 `dsh-product-insight` 的"主栏全屏页 + 侧栏图标"模式。
- 上述项目名只作来源说明；彼此无关联、无背书。

## 许可

MIT
