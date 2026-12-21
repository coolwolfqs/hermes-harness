# Changelog

本项目从 `1.14.0` 起进入跨平台标准插件阶段；当前最新预发/发布版本是 **`1.18.4`**（上一稳定版 `1.18.3`）。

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
