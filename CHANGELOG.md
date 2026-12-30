# Changelog

本项目从 `1.14.0` 起进入跨平台标准插件阶段；当前最新发布版本是 **`1.22.0`**（审核中；市场当前可用版 **`1.21.0`**）。

## `1.22.0`

- 发布日期：2026-12-30
- Git 标签：`v1.22.0`（提交 `7dc2948`；功能提交 `105fa34` / `9ea642e` / `7df2155` / `7f8dcaf`）
- 市场提审：Submission `cmy9hww1v00d24901wgizm3nt`，Release `c9ffa03b0c2a120ebe6404c9c`，状态 `pending`（提交 UTC `2026-12-30T02:08:13.118Z`）
- 本地发布包：`hermes-harness-1.22.0.cindy`（401,844 字节，SHA-256 `423355c4e3149617e01d42faaf9b583f2b2b19934bf7c0e3b14f06ab01f06342`）；上传快照 402,290 字节，SHA-256 `57aca5c2b19bda861cae12c66aff5a619ccbcd2ab89a82c6e723712309da9775`
- 平台验证：macOS `npm run verify`（147/147 通过，`release-check OK: hermes-harness@1.22.0`）、`npm run stage`（54 文件）、Linux `10.1.1.55` `npm run verify:remote`（147/147 通过）；GitHub Actions 三平台 CI 运行中
- 主要变更：
  - **M1 同步历史去噪（完成）**：`node/sync-history.cjs` 升级 v2，连续相同的成功且无变化同步合并为一条（`repeatCount`、`firstAt`、`lastAt`，`operationId`/`durationMs` 取最近一次）；变更、失败、警告、备份与签名变化不合并；兼容读取 v1 并压缩迁移，新增 256 KB 文件上限与损坏回退；设置页同步历史显示连续次数与起始时间，四语言文案补齐。
  - **M2 `hermes_status` 参数化与按需刷新（完成）**：`ghost.json` 为 `hermes_status` 增加可选 boolean 参数 `refresh` / `compact` 并同步四语言工具描述；`main.js` 按 `refresh:true` 强制刷新 `status`（25s 超时）和 `connectionHealth({ refresh: true, light: true })`，按 `compact:true` 仅返回精简摘要（不含完整 `status.output`、原始 `publish.sync` 与模型清单），无参数保持向后兼容；`connectionHealth` 在 `light:true` + `refresh:true` 时刷新状态缓存且仍不探测本机 Gateway。
  - **M3 脱敏支持包导出（完成）**：新增 `node/support-bundle.cjs`（`schemaVersion`、`platform`、白名单非密钥配置、健康摘要、健康/同步/诊断历史与最新脱敏报告，上限 256 KB 超出截断并标记 `truncated` / `truncatedSections`，深度脱敏且不读 `.env`/保险库/auth）；worker 新增 `exportSupportBundle` RPC，主页面转发 `export-support-bundle`；设置页诊断操作栏新增“导出支持包”下载按钮与四语言文案。
  - **M4 跨平台边界与可访问性收口（完成）**：`node/paths.cjs` 的 `cindyDataDirs` 在显式设置 `CINDY_DATA_DIR` 时仅使用列出的目录，不再追加平台默认 Cindy 目录；设置页 `status-badge` / `health-state` 增加 `role="status"`，`message` / `health-summary` / `health-history` / `diagnostics-history` / `sync-history` 增加 `aria-live="polite"`；补齐 Windows 模拟隔离测试与可访问性布局断言，四份 README 与发布记录同步更新。

## `1.21.0`

- 发布日期：2026-12-28
- Git 标签：`v1.21.0`（提交 `d07c4c2`；功能提交 `f175a3f`）
- 市场发布：Release `c8504e5da845d3578d49eed54`，审核通过 UTC `2026-12-28T07:55:56.454Z`（`approved` / `available`）
- 平台验证：macOS（`npm run verify` 140/140 通过）、Linux `10.1.1.55`（`npm run verify:remote` 140/140 通过）、GitHub Actions 三平台 CI（run `52251846028` 重跑后 macOS / Windows / Linux 全部通过）；MacBook Pro 市场副本已更新 `1.21.0` 并完成 `hermes_status` 冒烟，MacBook Air 未找到已安装的公开市场实例（`NOT_FOUND`），Dell Pro16 离线待上线后更新
- 本地发布包：`hermes-harness-1.21.0.cindy`（379,355 字节，SHA-256 `5b1d750089fe95339a9e06bb8a4e6786f4e568d73fc561a4fc36007a7e4635b3`）
- 主要变更：
  - **健康历史与趋势（M1）**：新增 `node/health-history.cjs` 与 `health-history.json`（最近 20 条、连续相同状态去重、原子写入 0600、损坏/超大安全回退、文本脱敏）；`connectionHealth` 记录变化并返回 `history` 摘要，新增 `healthHistory` / `clearHealthHistory` RPC 与主页面转发；`runDiagnostics` 附带 `healthHistory`（摘要 + 最近条目），最近 5 条中至少 3 条 blocked 时生成 `recurring-health-failure` 建议；`hermes_status.health` 摘要包含历史计数与最近变化；设置页新增健康历史列表与清空按钮。
  - **健康安全动作与界面引导（M2）**：`connectionHealth.actions` 按状态返回有序去重的安全动作（`sync-provider` / `refresh-models` / `detect-setup` / `run-diagnostics`）；SSH/HTTP 不返回本机探测与写入动作，更新锁仅提供体检；`hermes_status.health` 附带 `actions`；设置页按动作显示同步、刷新模型、重新探测本机和体检按钮，并复用现有维护逻辑。
  - **备份恢复预览与状态同步（M3）**：新增 `node/yaml-diff.cjs` 有界行级差异（先比较前 500 行、最多显示前 80 行变更、CRLF 归一化、每行脱敏）；worker 新增只读 `previewRestoreBackup`，主页面转发 `preview-backup`；设置页新增备份“预览差异”、变更统计与截断提示，恢复仍需二次确认，恢复后刷新备份列表、健康度和同步预览。
  - **页面健康生命周期与工程收口（M4）**：设置页在页面可见/窗口聚焦时静默刷新健康度（隐藏页面不请求），非强制请求复用在途任务，序号保护确保旧响应不覆盖新结果；维护操作完成后刷新健康度；更新四份 README、本规划文档与测试，全量测试 140 项。
- 验证结果：
  - macOS 本机 `npm run verify`：**140/140** 通过，`release-check OK: hermes-harness@1.21.0`
  - Linux `10.1.1.55` `npm run verify:remote -- root@10.1.1.55`：**140/140** 通过
  - `npm run stage`：通过（52 files）；`ghost_forge_pack` 预检与本地打包通过；`ghost_contribution_prepare` 无 blockers，提审后于 `2026-12-28T07:55:56.454Z` 审核通过

## `1.20.0`

- 发布日期：2026-12-24
- Git 标签：`v1.20.0`（提交 `6bc85fd`）
- 市场发布：Release `c03b125486ff4b7568908a724`，审核通过 UTC `2026-12-24T13:58:04.459Z`（`approved` / `available`）
- 平台验证：macOS（`npm run verify` 130/130 通过）、Linux `10.1.1.55`（`npm run verify:remote` 130/130 通过）、GitHub Actions 三平台 CI 全部通过（macOS / Windows / Linux，run `51548815647`）；MacBook Pro 市场副本已更新 `1.20.0` 并完成 `hermes_status` 冒烟，Dell Pro16 与 MacBook Air 离线待上线后更新
- 主要变更：
  - **状态缓存恢复与统一健康度（M1）**：`node/status-cache.cjs` 升级为 v2 并兼容 v1 迁移，失败时保留 `lastSuccess` 快照；失败重试按 30 秒 → 60 秒 → 2 分钟 → 5 分钟封顶指数退避，更新锁保持 15 秒短 TTL；损坏、非法或超大缓存安全回退并可重写；`status` / `connectionHealth` 返回 `lastAttemptAt`、`lastSuccessAt`、`lastSuccess`、`failureCount`、`nextRetryAt`；`hermes_status` 工具附加精简 `health` 摘要且复用本次状态/模型缓存/同步结果，不额外启动 Hermes CLI；诊断报告新增 `statusCache` 摘要与状态恢复建议。
  - **供应商配置漂移检测与同步闭环（M2）**：本机模式只读检测 Hermes profile 与当前 Cindy 供应商在 `base_url`、模型清单、默认模型上的差异（按同步范围）；`connectionHealth.components.providerSync` 区分 `healthy / drift / skipped / unknown / degraded`，附差异类型与数量；发现漂移时健康度降级为 `provider-drift`，设置页显示“立即同步供应商配置”引导；诊断新增 `provider-drift` 建议；SSH/HTTP 保持 `unknown`，无供应商保持 `skipped`，同步后复检恢复健康。
  - **配置导出 / 导入与迁移（M3）**：新增 `node/config-transfer.cjs`、worker `exportConfig` / `previewImportConfig` RPC、主页面转发和设置页导入导出入口；导出 `hermes-harness-config-YYYYMMDD-HHMMSS.json` 仅含 schemaVersion、时间、生成器与白名单非密钥配置字段，不含 Token/密钥/缓存/历史，`allowInsecureHttp` 强制 false；导入预览限制 64 KB、校验版本与字段白名单、返回字段差异与警告（不兼容路径、缺失 hermes/profile/SSH 私钥、明文 HTTP 确认），只填入表单不自动保存；明文 HTTP 导入必须重新勾选风险确认，HTTP 配置导入后需重新填写 Token；补齐 `config-import-fix` 建议与四语言文案。
  - **三平台 CI 与工程收口（M4）**：新增 `.github/workflows/ci.yml`，在 macOS / Windows / Linux 上以 Node.js 24 运行 `npm run verify` 与 `npm run stage`；新增 `test/config-transfer.test.cjs`、状态缓存恢复/退避/迁移/超大文件、漂移闭环、`hermes_status.health` 摘要、导入 HTTP Token 确认等回归测试；更新四份 README、发布记录与本规划文档。

## `1.19.0`

- 发布日期：2026-12-24
- Git 标签：`v1.19.0`
- 平台验证：macOS（MacBook Pro，113 项全量测试）；Linux `10.1.1.55`（113 项全量测试）；Windows（Dell Pro16，1.19.0 真机安装与 `hermes_status` 冒烟）
- 主要变更：
  - **状态检测提速与降级保护（M1）**：新增脱敏状态缓存 `node/status-cache.cjs` 与 `status-cache.json`（按连接配置与 Token 摘要分键；成功 5 分钟、失败 30 秒、更新锁 15 秒）；本地 `--version` 与 `acp --check` 并行执行；同一连接的并发状态检查单飞合并；过期成功缓存先返回旧结果并后台刷新；`status { refresh: true }` / 设置页“重新检测”“刷新健康状态”强制实时检查；检测到 `.hermes-update-in-progress` 标记或 CLI 更新提示时立即返回 `hermes-update-in-progress`（`retryable: true`，建议 `hermes-update`）；`status` / `diagnostics` 返回脱敏分项耗时 `timings`。
  - **一键连接与傻瓜化配置（M2）**：新增 `discoverSetup`（纯本地路径/profile 探测，不启动 Hermes CLI）与 `testConfig`（保存前验证连接与模型发现）；设置页新增快速连接、使用推荐配置并测试、保存并测试（失败保留输入不保存）、身份摘要、默认折叠的高级选项和一键维护按钮。
  - **统一连接健康度与故障指引（M3）**：新增 `connectionHealth` RPC 与设置页健康度面板，汇总 Hermes、profile、Gateway、模型缓存、供应商同步与更新锁，输出 `healthy` / `degraded` / `blocked`、上次成功、下次刷新与最近失败原因；诊断新增模型缓存状态行，以及冷启动慢、网络/TLS/代理、更新锁、未配置 Cindy 供应商、模型缓存失效等四语言建议。
  - **工程收口（M4）**：新增/更新结构化错误码与四语言文案；补充慢 CLI 超时、更新锁、并行/缓存命中、并发单飞、磁盘缓存复用、损坏缓存恢复、设置页引导/健康度/失败态等回归测试；`HERMES_HARNESS_CLI_TIMEOUT_MS` / `HERMES_HARNESS_ACP_CHECK_TIMEOUT_MS` 可按毫秒覆盖状态检测超时；同步更新四份 README、CHANGELOG、发布记录与 1.19.0 规划。

## `1.18.4`

- 发布日期：2026-12-21
- Git 标签：`v1.18.4`
- 主要变更：
  - `node/worker.cjs` 新增 `resolveHostLabel` 与 `resolveTargetLabel`，在 `status` RPC 返回中附加 `hostLabel` 与 `targetLabel`（`local` 为本机主机名 + profile、`ssh` 为远端主机名 + profile、`http` 为 URL host，不含用户名/凭证）
  - `main.js` 新增 `decoratePublishedModels`，在 `PUT /harnesses` 上报时自动为 `models[].group` 与 `models[].description` 附加 `targetLabel`（保留原有内容、限 200 字），不污染磁盘 `model-cache.json`
  - 补充 2 条单元测试并归档双机 Hermes 延迟复测诊断日志

## `1.18.3` — Stable（稳定版）

- 状态：**Stable / 稳定版**
- 发布日期：2026-12-21
- Git 标签：`v1.18.3`
- 提交：`88aed63 fix: handle skipped no-provider state in syncPreview (1.18.3)`
- 平台验证：macOS（MacBook Pro）+ Windows（Dell Pro16）；Linux 历史回归通过
- 主要变更：
  - `syncPreview()` 补齐 `skipped`（`no-provider-configured`）分支
  - Cindy 未配置任何自定义供应商时，“预览同步”返回 `ok:true, skipped:true, reason:no-provider-configured`，不再报 `provider-not-found`
  - 设置页预览区显示四语言“已跳过/无需修改”提示
  - 同步补齐相关单元测试与 README 说明
- 验证结论：
  - MacBook Pro 市场副本与本地副本均为 `1.18.3`
  - Dell Pro16 市场副本为 `1.18.3`
  - 两台机器“预览同步”均通过；无供应商场景正确返回 skipped
  - 公开市场状态 `available`，审核通过

## `1.18.2`

- 发布日期：2026-12-21
- 提交：`15a7e6e chore: remove personal/vendor hardcodes and release 1.18.2`
- 主要变更：
  - 清理个人/供应商硬编码
  - 按通用产品逻辑处理不同渠道、不同用户配置
  - 修复 Windows 实测暴露的供应商与预览同步问题

## `1.18.1`

- 发布日期：2026-12-21
- 提交：`e5fbfc2 fix: detect Windows LOCALAPPDATA/hermes and skip unconfigured sync (1.18.1)`
- 主要变更：
  - 检测 Windows `LOCALAPPDATA` 下的 Hermes 实际配置目录
  - 未配置供应商时跳过同步，避免产生无效报错

## `1.18.0`

- 发布日期：2026-12-21
- Git 标签：`v1.18.0`
- 提交：`d15bb2f feat: auto-detect initial default profile and release 1.18.0`
- 主要变更：
  - 首次未配置 `profile` 时自动探测 Hermes profile：优先 `cindy`，否则回退 `default`
  - 新装环境无需手工创建 profile 即可使用
  - MacBook Pro、Dell Pro16、Linux 10.1.1.55 三平台真机验证通过

## `1.17.2`

- Git 标签：`v1.17.2`
- 提交：`aa0b12a`
- 主要变更：
  - 修复 `cmd.exe /d /s /c` 外层双引号包裹
  - `CINDY_DATA_DIR` 按目标平台分隔符拆分

## `1.17.1`

- Git 标签：`v1.17.1`
- 提交：`6cb728e`
- 主要变更：
  - 修复 Windows 测试可移植性与隔离问题
  - NTFS `0600` 权限守卫、Git CRLF 提取、`.cmd` 测试桩
  - `USERPROFILE`/`APPDATA`/`LOCALAPPDATA` 隔离
  - POSIX shell 与 fake ssh 测试在 Windows 跳过

## `1.17.0`

- Git 标签：`v1.17.0`
- 提交：`033d97b`
- 主要变更：
  - 清理并过滤临时 `cindy-remote-*` profile
  - 临时 `config.yaml` 剥离 `platforms` 块
  - 超过 1 小时的孤儿目录自动回收
  - profile 缺失/重命名场景增加四语言引导提示

## `1.16.0`

- Git 标签：`v1.16.0`
- 提交：`b52eab4`
- 主要变更：
  - Hermes `v1.0.8` 增量兼容：透传 `sessionCapabilities.close`，记录 `authMethods.custom`
  - 诊断新增 `capabilitiesSummary` / `httpCapabilities` 摘要
  - 四语言 `structuredError` UI 联动
  - 新增 `scripts/remote-verify.cjs`（`npm run verify:remote`）与 AppleDouble 文件排除

## `1.15.0`

- Git 标签：`v1.15.0`
- 提交：`f96d0de`
- 主要变更：
  - 新增 `scripts/stage-release.cjs`（`npm run stage`）
  - `operationId` 与 `relatedSync` 关联历史
  - `structuredError` 错误映射
  - Hermes `v1.0.7` 核验与 HTTP `/v1/capabilities` 探测

## `1.14.1`

- Git 标签：`v1.14.1`
- 提交：`25308c3`
- 主要变更：
  - 补收 1.14.0 总结与规划文档
  - 修复两处硬编码版本断言

## `1.14.0`

- Git 标签：`v1.14.0`
- 提交：`5ddbb70`
- 主要变更：
  - HTTP ACP `session/list` 分页代理
  - `session/load` / `session/resume` 历史回放
  - 工具调用历史重建为 `tool_call` / `tool_call_update`

## 更早版本（`1.9.0` – `1.13.0`）

- `1.13.0`：跨平台硬化（Windows `.cmd`/原子写/symlink 回退）、ACP `session/fork` 适配、HTTP/SSH 边界增强
- `1.12.0`：宿主 `/app-context` 语言、官方 `release-check`、统一错误码、并发串行化与损坏恢复、主题/窄屏与文档同步
- `1.11.0`：手动刷新模型目录、体检历史报告查看
- `1.10.0`：脱敏报告保存、模型磁盘缓存与后台刷新、同步历史与 YAML 备份恢复、体检建议与历史、HTTP API 增强
- `1.9.0`：SSH 同账号远程工作区、供应商下拉与自动匹配、未保存 profile 联动、缺失提示
