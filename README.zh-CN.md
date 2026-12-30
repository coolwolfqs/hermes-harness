# Hermes Harness

把 Hermes Agent 作为 Cindy 的执行引擎（ACP）。支持在本机用独立 profile 运行 Hermes、通过 SSH 在另一台节点上运行，也支持通过 `baseUrl + API Token` 连接局域网地址或公网域名的 Hermes HTTP API Server。

## 使用步骤

1. 安装 Hermes 命令行并配置好 profile。
   - 本机模式默认 profile 为 `cindy`，目录是 `~/.hermes/profiles/cindy`。
   - 模型供应商在 Hermes profile 自己的 `config.yaml` 和 `.env` 中配置。
2. 在 Cindy 中安装或更新本插件，打开插件详情里的设置页（**插件 → Hermes Harness**）。
3. 选择运行模式并保存：
   - **本机**：运行 `hermes -p <profile> acp`，任务的文件读写和命令都作用在本机真实项目目录。
   - **SSH**：通过 `ssh user@host` 在远程节点运行 `hermes acp`，支持端口、私钥、ProxyJump、远端 `hermes` 命令路径和白名单额外参数。会话工作目录会改写成配置的远程目录；未配置时先通过 SSH 查询远端 `$HOME` 并作为默认目录。不传 Cindy 的 MCP 服务（本机工具在节点上不可达）。
   - **HTTP API**：用 `baseUrl` + API Token 连接 Hermes API Server（例如 `https://hermes.example.com`；局域网地址如 `http://192.0.2.10:8642` 也可用，但必须在设置页显式勾选明文 HTTP 风险确认）。ACP 入口把 `session/new`、`session/load`、`session/resume`、`session/fork`、`session/prompt`、工具事件和 `session/request_permission` 转换到 Hermes HTTP API（`/api/sessions`、`/api/sessions/{id}/fork`、`/chat/stream`、`/v1/runs/{id}/approval`）；HTTP 分支会话会继承源会话的模型与推理档位；`session/list` 代理 `/api/sessions`，`session/load` / `session/resume` 会在响应前把 `/api/sessions/{id}/messages` 回放为 ACP 历史更新。模型列表与推理档位来自远端 `/api/model/options`，支持会话内切换模型/档位和文本+内联图片提示。Token 保存在 Cindy 保险库的 `hermes_api_token`，只存在于插件 Node worker 内存中，不写入设置文件，ACP 入口也拿不到；入口通过 worker 的本机回环桥接访问远端。

## 设置项

设置保存在平台用户数据目录（macOS `~/Library/Application Support/cindy-hermes/settings.json`，Linux `$XDG_DATA_HOME/cindy-hermes/settings.json` 或 `~/.local/share/cindy-hermes/settings.json`，Windows `%APPDATA%\cindy-hermes\settings.json`；权限 0600，不包含任何密钥）。同一目录还保存脱敏状态缓存 `status-cache.json`（只含状态摘要与耗时，不保存 Token）和脱敏健康历史 `health-history.json`（最近 20 次状态变化，不保存 Token 或配置全文）。路径解析支持覆盖：`HERMES_HARNESS_SETTINGS` 指定设置文件，`HERMES_HARNESS_RUNTIME` 指定运行时桥接文件，`HERMES_HARNESS_DATA_DIR` 指定插件数据目录，`HERMES_HARNESS_HEALTH_HISTORY` 指定健康历史文件，`HERMES_HOME` 指定 Hermes 根目录（默认 `~/.hermes`）。状态检测超时默认为 `hermes --version` 8 秒、`acp --check` 10 秒，可用 `HERMES_HARNESS_CLI_TIMEOUT_MS` / `HERMES_HARNESS_ACP_CHECK_TIMEOUT_MS` 按毫秒覆盖。旧版 `~/.local/share/cindy-hermes/settings.json` 在新路径不存在时会继续沿用。

| 字段 | 默认值 | 说明 |
|---|---|---|
| `mode` | `local` | `local`、`ssh` 或 `http` |
| `profile` | `cindy` | 本机模式使用的 Hermes profile；设为 `default` 使用 Hermes 默认 profile（不带 `-p`） |
| `hermesPath` | 空 | 可选的 `hermes` 可执行文件绝对路径；保存前会运行 `hermes --version` 校验 |
| `cindyProviderId` | 空 | 要同步的 Cindy 供应商 ID；空值表示自动匹配（跟随 Hermes profile 的 `model.provider`，其次已配置供应商，最后首个有效供应商；没有可用供应商时跳过同步） |
| `syncScope` | `url` | 同步范围：`url` 仅同步地址；`url+models` 同时同步聊天模型清单；`full` 再校正默认模型 |
| `sshHost` | 空 | SSH 模式目标，格式 `user@host`；SSH 模式必填 |
| `sshCwd` | 空 | SSH 模式下的远程会话工作目录（绝对路径）；留空时通过 SSH 查询远端 `$HOME` |
| `sshPort` | 空 | SSH 端口（1–65535）；留空使用默认端口或 ssh 配置 |
| `sshIdentityFile` | 空 | 本机私钥路径，支持绝对路径或 `~/` 开头 |
| `sshProxyJump` | 空 | 跳板机，格式 `user@host` 或 `user@host:port`，对应 `ssh -J` |
| `sshHermesPath` | 空 | 远端 `hermes` 命令名或路径；默认 `hermes` |
| `sshExtraArgs` | 空 | 白名单额外 SSH 参数：`-4/-6/-C/-q/-v` 及受限的 `-o Key=Value`（如 `ConnectTimeout=10`） |
| `sshProfile` | 空 | SSH 远端 profile；留空或 `default` 使用远端默认 profile |
| `baseUrl` | 空 | HTTP API 模式的 Hermes API Server 根地址（优先 `https://`，可带路径前缀） |
| `allowInsecureHttp` | `false` | 使用明文 `http://` 发送 API Token 前必须显式确认风险 |

设置文件不存在时，仍兼容旧的环境变量回退：`HERMES_MODE`、`HERMES_PROFILE`、`HERMES_ACP_HOST`、`HERMES_REMOTE_CWD`、`HERMES_BINARY`、`HERMES_BASE_URL`。已保存的设置优先。HTTP API Token 不会保存进设置文件；请在插件设置页填写（写入 Cindy 保险库）。显式设置 `CINDY_DATA_DIR` 时，供应商同步只扫描列出的目录，不再追加平台默认 Cindy 数据目录（Windows `%APPDATA%\Cindy` / `%LOCALAPPDATA%\Cindy`、macOS `~/Library/Application Support/Cindy`、Linux `$XDG_CONFIG_HOME/Cindy`）。

工具 `hermes_status` 会检查引擎是否可用、ACP 依赖是否就绪，并向 Cindy 上报引擎状态和权限模式。状态检测先读取 `status-cache.json` 或内存缓存（按连接配置与 Token 摘要分键）：成功结果缓存 5 分钟，失败结果从 30 秒起指数退避至上限 5 分钟，Hermes 更新锁 15 秒（失败时保留上次成功快照；旧版 v1 缓存自动迁移）；`status { refresh: true }` / 设置页“重新检测”“刷新健康状态”会强制实时检查。首次检测并行运行 `hermes --version` 与 `hermes acp --check`，同一连接的并发请求合并为一次（single-flight），过期成功缓存会先返回旧结果并在后台刷新。检测到更新标记 `.hermes-update-in-progress` 或 CLI 更新提示时立即返回 `hermes-update-in-progress`（`retryable: true`，建议 `hermes-update`），不会等待完整超时或结束更新进程。返回的 `timings` 记录 `versionMs` / `acpCheckMs` / `totalMs` 等脱敏耗时。返回中的 `sync` 包含结构化诊断：`status`（`ok` / `error`）、`ok`、`lastAttemptAt`、`lastSuccessAt`、`failureCount`、`lastError`、`nextCheckAt`、`providerId`、`baseUrl` 和 `error`；设置页也会显示最近一次同步结果。本机和 SSH 模式的模型列表由 worker 启动一个短生命周期 Hermes ACP 会话，读取 `session/new` 返回的模型清单（SSH 会先解析远端 `$HOME`）。模型目录会落盘到插件数据目录的 `model-cache.json`（权限 0600，不包含凭据）：本机/SSH 的 ACP 缓存有效期为 30 分钟，HTTP API 缓存有效期为 5 分钟；worker 重启后直接复用磁盘缓存；worker 还会按 TTL 到期自动安排后台刷新，刷新失败后按退避间隔重试，刷新期间继续返回旧缓存，刷新失败或返回空目录时回退旧缓存。设置页和 `hermes_status` 会展示模型缓存的来源、更新时间、模型数量以及有效/待刷新状态。设置页还提供“刷新模型列表”按钮，可强制重新拉取目录（跳过 TTL 与失败退避），展示发现的模型清单，刷新失败时仍保留旧缓存。插件不读取 profile 的 `.env` 凭据；HTTP API 模式仅在用户配置了 `baseUrl` + Token 后通过 worker 回环桥接读取 `/api/model/options`，并用 Bearer Token 检查 `/health` 和 `/v1/capabilities`。明文 `http://` 地址必须先在设置页显式确认风险，否则插件拒绝保存、启动桥接和发送 Token。本机 HTTP 桥接仅允许 `/health`、`/api/*` 与 `/v1/*`，拒绝路径穿越、反斜杠及编码穿越路径，远端 API 错误消息会脱敏，SSE 事件缓冲限制为 1 MiB。SSH 目标拒绝以连字符开头，支持方括号 IPv6 主机，并在启动 `ssh` 前做防御性主机校验。HTTP API 检查与模型目录请求会对瞬时网络错误、HTTP 429 和 5xx 最多重试 3 次，鉴权错误立即返回；HTTP ACP 模式的推理档位会按所选模型声明的能力生成，流式思考事件转为 `agent_thought_chunk` 更新，工具进度事件转为运行中的 `tool_call_update`，`/api/model/options` 暂不可用时会回退到落盘的模型缓存。`hermes_status` 返回结果还会附带精简 `health` 摘要（`state`、`reasonCode`、`failureCount`、`lastAttemptAt`、`lastSuccessAt`、`nextRetryAt`、组件状态、供应商漂移类型、安全动作 `actions` 与历史数量/最近变化），复用同一份缓存状态、模型缓存和同步结果，不额外启动 Hermes CLI 进程；不包含凭据或 profile 配置全文。`hermes_status` 还支持两个可选参数：`refresh`（布尔值，绕过状态缓存强制实时检查，并在 `connectionHealth` 的 `light` 模式下同步刷新状态但不探测本机 Gateway）与 `compact`（布尔值，仅返回 `ok`、`mode`、`target`、`version`、`health`、`modelCache`、`sync` 和 `publish` 摘要，不含完整 `status.output`、原始 `publish.sync` 与模型清单）；无参数调用保持现有完整返回向后兼容。

设置页可以把非密钥连接配置导出为 `hermes-harness-config-YYYYMMDD-HHMMSS.json`（仅含 schemaVersion、exportedAt、generator 与白名单配置字段；不导出 API Token、密钥、缓存、日志或历史，`allowInsecureHttp` 始终重置为 false）。导入预览限制 64 KB，校验 schema 版本与字段白名单，列出字段差异与警告（不兼容路径、缺失可执行文件/profile/SSH 私钥、明文 HTTP 确认），只填入表单不会自动保存。导入明文 HTTP 时保持 `allowInsecureHttp: false`，需要重新勾选风险确认；导入 HTTP 配置后需重新填写 API Token 才能保存。

诊断操作栏另提供“导出支持包”按钮（`hermes-harness-support-YYYYMMDD-HHMMSS.json`），汇总平台信息、白名单非密钥配置（`allowInsecureHttp: false`）、健康摘要、健康/同步/诊断历史与最新脱敏诊断报告；总大小限制 256 KB（超出时按旧条目或长报告截断并标记 `truncated: true`），不读取 `.env`、保险库、供应商 auth 或 profile 配置全文，损坏或缺失的历史文件按空历史处理。

插件逻辑页对同步、桥接配置、状态发布和状态检测做单飞串行化，避免启动、设置保存、状态工具和定时检查互相覆盖；定时同步和状态刷新采用抖动间隔，连续失败时指数退避并保留最后一次可用结果。HTTP 模式为建会话、模型目录、审批和取消请求设置超时，SSE 流按连接与空闲超时保护；取消会话时会中止 SSE 并尽力调用远端 `/v1/runs/{id}/stop`，审批请求支持超时并返回拒绝。

## 快速连接与连接健康

- 设置页顶部展示当前机器名、profile 与渠道摘要；**快速连接**提供“自动探测本机 Hermes”和“使用推荐配置并测试”：探测只读取本机路径、Hermes 配置与 profile 列表，不启动 Hermes CLI；推荐配置优先已有 `cindy` profile，其次 `default`，再其次首个已有 profile。
- **保存并测试**会先校验表单与连接（路径/profile、基础状态、模型可发现性），通过后才写入设置；失败时保留用户输入，展示逐项检查结果、错误码与本地化修复建议，不保存。高级项（Hermes 路径、同步范围、预览同步）默认折叠；**一键维护**集中提供重新探测环境、刷新模型目录、预览同步、查看/恢复备份。插件不会修改 Hermes 源码、结束 Hermes 进程、修改系统代理/DNS/TLS 或自动删除更新锁。
- **连接健康度**面板汇总 Hermes、profile、Gateway、模型缓存、供应商同步、更新锁，并显示上次成功时间、下次自动刷新时间、最近失败原因、连续失败次数与下次重试时间；状态分为 `healthy` / `degraded` / `blocked`，并以四语言给出下一步提示。“刷新健康状态”会强制重新检测并重新探测本机 Gateway。诊断报告和健康度都不会默认发起外网探测，只有用户点击“运行体检”时才执行完整检查。面板展示最近 20 条脱敏健康变化（`health-history.json`，连续相同状态去重）和“清空健康历史”按钮，并只显示当前状态可用的安全动作按钮（立即同步、刷新模型、重新探测本机 Hermes/profile、运行体检）；SSH/HTTP 不显示本机探测动作，更新锁只提供体检。页面重新可见或聚焦时静默刷新健康度（隐藏页面不发请求），非强制请求复用在途结果，旧响应不会覆盖新结果。
- 状态检测失败不会清空上次成功快照：`status` 与 `connectionHealth` 都会返回 `lastSuccess`、`lastAttemptAt`、`lastSuccessAt`、`failureCount` 和 `nextRetryAt`；连续失败按 30 秒 → 60 秒 → 2 分钟 → 5 分钟（封顶）指数退避，成功后清零，更新锁仍以 15 秒短 TTL 快速降级。供应商同步健康度区分 `healthy` / `drift` / `skipped` / `unknown` / `degraded`；漂移按所选同步范围只读对比 `base_url`、模型清单与默认模型，不写入 `config.yaml`；发现漂移时健康度面板会显示“立即同步供应商配置”按钮。

## 远程调用（同账号）

插件处于本机或 SSH Hermes 模式时会向 Cindy 声明 `remoteWorkspace: true`，因此 Cindy 可以把执行引擎提供给同账号的其他电脑使用（插件设置里的「允许被远程调用」开关由 Cindy 提供，默认关闭）。

远程任务启动时入口收到 `--cindy-remote-workspace` 参数：

- **本机模式**：在 `${HERMES_HOME:-~/.hermes}/profiles/cindy-remote-*` 下创建本地临时 profile 并启动 Hermes；临时配置同样强制写入 `gateway.standalone: true`，让 named profile 启动自己的短生命周期 gateway，不依赖宿主 gateway 的 multiplex 列表。
- **SSH 模式**：先通过 SSH 在远端节点 `${HERMES_HOME:-~/.hermes}/profiles/cindy-remote-*` 创建临时 profile，再以 `HERMES_HOME` 指向该 profile、`cwd` 指向其空沙箱目录的方式启动远端 Hermes。远端临时配置会强制写入 `gateway.standalone: true`，让临时 named profile 启动自己的短生命周期 gateway，而不是依赖远端默认 gateway 的 multiplex 列表。这样可避免单 profile 远端 gateway 以 `profile_parked (only one profile exists (nothing to multiplex))` 拒绝临时 named profile，同时不修改 Hermes 源码、远端默认 profile 或 systemd gateway 配置。

两种模式的隔离规则一致：

- 强制把 `platform_toolsets.acp` 置空，移除个人 `plugins` / `mcp_servers` / `hooks` 配置，在空沙箱目录中运行。
- 只允许会话 `session/new` 或 `session/fork` 传入的 Cindy HTTP MCP 工具（如 `cindy_exec`、`cindy_helper`）；发现非 MCP 工具调用会立即阻断并让任务失败关闭。
- 通过符号链接复用源 profile 的 `.env`、认证凭据和模型缓存；退出时清理临时 profile 及其 bootstrap 记录。
- 跨账号分享（`--cindy-guest-workspace`）以及 HTTP API 模式下的远程调用仍不支持，会直接拒绝启动。

## Cindy 供应商配置同步

插件常驻运行时会以只读方式查询 Cindy 本地 custom_providers 表中选定的供应商。设置页的供应商下拉列表由 `listCindyProviders` 提供；默认的“自动匹配”选项优先跟随 Hermes profile 的 `model.provider`（按 ID 或显示名匹配），其次回退到已配置供应商，最后回退到首个有效供应商；Cindy 没有配置可用供应商时返回 `skipped`（`no-provider-configured`）而不报错。以该供应商的 `baseUrl` 为准，写回 Hermes profile `config.yaml` 中的 `model.base_url`（当 profile 使用该 provider 时）和 `providers.<id>.base_url`。同步会在插件启动、模型选择器刷新、保存设置时以及启用期间每 60 秒检查一次。只同步地址，不读写 API key；密钥仍由 Hermes profile 自己的 `.env` 提供。

同步健壮性：查询前检查 `custom_providers` 表与 `runtimes` 列，区分 `cindy-db-not-found`、`cindy-schema-unsupported`、`provider-base-url-invalid` 等错误；SQLite 以只读方式打开并设置 `busy_timeout`。YAML 写回支持带引号的标量、行尾注释和 CRLF，保留原有换行风格、文件权限与并发修改重试；失败时返回 `config-busy` / `config-write-failed`，不破坏原文件。

Provider 全量联动与预览：

- `url`：只同步 provider 与 model 的 `base_url`，与旧版行为一致。
- `url+models`：额外把 Cindy 供应商 `runtimes` 中的可用聊天模型同步到 `providers.<id>.models`，过滤嵌入/决策等非聊天模型；保留仍在清单中模型的已有上下文窗口等配置，新增模型写入空配置映射，移除 Cindy 已删除的模型。
- `full`：在 `url+models` 基础上，如果当前 `model.default` 不在同步后的模型清单中，则选择清单中的第一个可用模型，并同步 `providers.<id>.model`。
- 设置页新增“同步范围”选择与“预览同步”按钮：预览会显示 base_url、模型增删保留和默认模型变更，不写入文件；正式同步仍在插件启动、刷新、保存设置和定时检查时执行。
- 如果 Cindy 供应商没有可用聊天模型，会跳过模型清单同步并在预览中提示，不会清空已有模型配置。
- 设置页新增“立即同步”按钮，可立即触发一次供应商同步；新增“同步历史”面板（最近 20 条记录，保存到 `sync-history.json`，已脱敏，不包含密钥或配置内容）并可一键清空。连续相同的成功且无变化同步会合并为一条（记录 `repeatCount`、`firstAt`、`lastAt`），避免真实变更或失败被挤出滚动窗口；旧版 v1 历史读取时自动压缩并在下次写入升级为 v2，超大或损坏文件安全回退。
- `connectionHealth.components.providerSync` 在本机模式下还会对当前 Cindy 供应商做只读漂移检测（按所选同步范围检查 `base_url`、模型清单与默认模型）；SSH 与 HTTP 保持 `unknown`，无供应商保持 `skipped`，执行同步后再次检测会清除漂移。健康度与诊断结果只包含差异类型/数量，不包含配置文件全文或密钥。
- 每次同步修改 Hermes profile 的 `config.yaml` 前，会先把旧文件保存到插件数据目录的 `backups/<profile>/`（滚动保留最近 10 份，权限 0600）。设置页列出备份，支持只读“预览差异”（限制比较前 500 行、显示前 80 个变更行，并对 URL 凭据与密钥赋值脱敏）和二次确认后恢复；恢复前会先把当前配置另存为新的备份，恢复后刷新备份列表、健康度与同步预览。

## 入口进程做的兼容处理

- Hermes 的 `session/new` 最多接受 16 个 MCP 服务；入口先按名称去重，再优先保留 Cindy 核心服务，并把丢弃的服务名写到 stderr。
- Hermes 支持 HTTP MCP 但没有在 `initialize` 里声明；入口补上声明，保证 Cindy 工具桥和 Orca Worker 可用。
- 编辑审批模式双向映射：`default` ↔ `ask`，`acceptEdits` ↔ `workspace_session`。
- 远程/访客工作区请求会被拒绝，因为 Hermes 的工具运行在 Hermes 所在的机器上。

设置页支持 `zh-CN`、`en`、`ja`、`ko` 四种界面语言，跟随 Cindy 宿主通过 `/app-context` 提供的语言（未知或读取失败时回退英文，不读取浏览器或系统语言）。界面使用宿主主题变量并提供深色模式回退与 480px 窄屏断点布局。

## 体检中心与脱敏诊断报告


- 设置页提供“运行体检”按钮，按当前表单配置（无需先保存）组合执行本机 / SSH / HTTP 环境探测和额外检查：
  - Profile 配置存在且可读写（本机模式）
  - Cindy 供应商数据库可读、Schema 兼容、base_url 与聊天模型数
  - Provider 同步预览是否成功及当前范围
  - 模型发现数量（本机 / SSH 走 ACP，HTTP 走 `/api/model/options`）
  - MCP 策略说明（会话级去重并限制最多 16 个服务）
  - `remoteWorkspace` 支持情况
- 体检结果以 `[OK]` / `[FAIL]` 展示，并提供“复制诊断报告”和“保存诊断报告”按钮；“保存诊断报告”会将脱敏报告下载为 `hermes-harness-diagnostics-YYYYMMDD-HHMMSS.txt`。
- 每个失败检查项都会生成可执行的本地化修复建议（如改用 HTTPS 或确认明文 HTTP 风险、重新保存 Token、选择已存在的 profile、填写 SSH 远端 hermes 路径、打开 Cindy 模型供应商设置），同时展示在结果面板和报告中。
- 最近 10 次体检记录以脱敏摘要保存在插件数据目录 `diagnostics-history.json`（权限 0600），设置页提供“体检历史”面板与“清空体检历史”按钮；每条历史可展开查看脱敏报告，并复用“复制/保存诊断报告”按钮。体检还会附带健康历史摘要与最近条目；最近 5 条中至少 3 次为 blocked 时生成 `recurring-health-failure` 建议。
- 诊断报告同时包含分项耗时 `timings`、更新锁状态 `updateLock`、模型缓存状态 `modelCache`、状态缓存恢复摘要 `statusCache`（`ok`、`failureCount`、`lastAttemptAt`、`lastSuccessAt`、`nextRetryAt`、`errorCode`）和健康历史摘要（条目数、blocked/degraded 次数、最近状态/原因及最近脱敏条目）；诊断建议会提示冷启动慢、网络/TLS/代理抖动、更新锁、未配置 Cindy 供应商、模型缓存失效、`provider-drift` 和 `recurring-health-failure`，并给出四语言可执行建议；导入校验错误会返回结构化错误码和本地化 `config-import-fix` 建议。
- 诊断报告为纯文本，包含插件版本、生成时间、模式、目标、检查项和错误码；生成前会脱敏 Bearer Token、`sk-*` 形式的密钥、`api_key` / `token` / `secret` / `password` 赋值以及 URL 内嵌凭据，不包含设置文件中的 Token 或私钥内容。

## Profile 自动发现与环境探测


- 本机 profile 输入框升级为下拉选择，自动扫描 `${HERMES_HOME:-~/.hermes}/profiles/*/config.yaml` 以及默认根配置；仍保留当前已配置值作为后备选项。
- SSH 模式新增“SSH 远端 profile”选择，默认使用远端默认 profile；执行探测或点击“探测环境”后会列出远端 profile。
- 设置页“探测环境”按钮支持三种模式：
  - 本机：检查 profile 配置、Hermes 版本与 `acp --check`，并报告 `remoteWorkspace` 是否支持。
  - SSH：通过一次 SSH 命令收集远端 `$HOME`、Hermes 路径与版本、远端 profile 列表、选中 profile 是否存在、`acp --check`。
  - HTTP API：检查地址与 Token（使用 Cindy 保险库中已保存的 Token）、`/health` 版本、`/v1/capabilities` 能力与运行时信息、`/api/model/options` 模型目录，并说明 HTTP 模式下 `remoteWorkspace` 不受支持及原因。

## 开发与测试

路径解析集中在 `node/paths.cjs`，覆盖 macOS / Linux XDG / Windows 以及环境变量覆盖。兼容性冒烟测试位于 `test/compatibility.test.cjs`。

```bash
npm run check    # 检查全部源码语法
npm test         # 运行全部测试
npm run verify   # 语法检查 + 全部测试 + 官方发布预检
```

稳定性与可诊断性：`node/error-codes.cjs` 定义统一错误码目录（未知异常统一为 `worker-failed`，原始详情脱敏）；profile 配置写入、同步与备份恢复在 worker 内串行执行；并发模型发现单飞去重；设置、模型缓存、同步历史、体检历史、健康历史与备份文件损坏时会回退安全默认值或拒绝非法输入，不影响后续写入。`npm run release-check` 校验清单字段、四语言资源、README、图标限制、宿主驱动语言策略和暂存发布包内容；`npm run stage` 会生成干净的发布暂存目录（自动排除 `test/`、`.git/`、`node_modules/`、隐藏文件与 `*.cindy`）并执行 `release-check --package-dir`；`npm run verify:remote -- <user@host>` 可在远端 POSIX 主机上无 `._*` 元数据污染地执行 `npm run verify` 并自动清理临时目录。

跨平台行为：macOS/Linux 直接启动可执行文件并使用 POSIX 路径；Windows 支持 Hermes 的 `.cmd/.bat` shim 并仅对 shim 通过 `cmd.exe` 加引号参数启动，将普通 shim 文件视为可执行文件，并在设置/状态/运行时原子写入遇到瞬时重命名锁时重试；Windows 文件符号链接不可用时，临时远程工作区 profile 回退为复制 profile 自有凭据文件。

GitHub Actions（`.github/workflows/ci.yml`）在 macOS、Windows、Linux 上使用 Node.js 24 执行 `npm run verify` 与 `npm run stage`，持续回归三平台测试。

排障日志：`${HERMES_HOME:-~/.hermes}/profiles/<profile>/logs/errors.log` 以及 Cindy 的插件/任务日志。SSH 模式可在设置页先用 `hermes_status` 检查版本与 `acp --check`；额外 SSH 参数若不在白名单内会在保存时被拒绝。
