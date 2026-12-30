/* Hermes Harness settings page. Talks to main.js over BroadcastChannel; main.js asks the
 * Node worker to validate and save the settings file read by the ACP entry. */
(function () {
  'use strict';
  var CHANNEL = 'hermes-harness';
  var channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel(CHANNEL) : null;
  var lang = 'en';
  var $ = function (id) { return document.getElementById(id); };
  var pending = {};
  var seq = 0;
  var tokenSaved = false;
  var tokenTail = '';
  var localProfileCache = [];
  var sshProfileCache = [];
  var localProviderCache = [];
  var localProviderAuto = { autoProviderId: '', autoSource: '', hermesProvider: '' };
  var localProviderLoaded = false;
  var localProviderLoadError = '';
  var lastDiagnosticReport = '';
  var lastDiscovery = null;
  var lastStatus = null;
  var lastImportPreview = null;
  var importRequiresToken = false;

  var STR = {
    'zh-CN': {
      intro: '配置 Hermes 执行引擎的运行方式和位置。保存后，新任务和下一次引擎检测立即生效。',
      identityPrefix: '当前连接',
      setupTitle: '快速连接',
      setupHelp: '自动探测本机 Hermes，填入推荐配置并测试连接；不会修改 Hermes 源码或系统网络设置。',
      detectSetup: '自动探测本机 Hermes',
      detectingSetup: '探测中…',
      useRecommended: '使用推荐配置并测试',
      usingRecommended: '配置并测试中…',
      setupSummaryTitle: '推荐配置',
      setupReady: '已找到 Hermes，可以使用推荐配置。',
      setupMissing: '未找到可用的 Hermes 或 profile，请手动选择路径或切换 SSH/HTTP。',
      setupFailed: '自动探测失败',
      localAdvanced: '高级选项（Hermes 路径、同步范围与预览）',
      saveAndTest: '保存并测试',
      testingConfig: '连接测试中…',
      testResultTitle: '连接测试',
      testPassed: '连接测试通过并已保存。',
      testFailed: '连接测试失败，尚未保存，请检查以下项目：',
      testRunFailed: '连接测试请求失败',
      maintenanceTitle: '一键维护',
      maintenanceHelp: '常用连接维护操作；只刷新插件状态与配置，不会结束 Hermes 进程或修改系统代理。',
      maintProbe: '重新探测环境',
      maintRefreshModels: '刷新模型目录',
      maintPreviewSync: '预览同步',
      maintBackups: '查看/恢复备份',
      healthTitle: '连接健康度',
      healthHelp: '汇总 Hermes、profile、Gateway、模型缓存、供应商同步和更新锁状态；刷新不会改变任何配置。',
      refreshHealth: '刷新健康状态',
      refreshingHealth: '刷新中…',
      healthHealthy: '正常',
      healthDegraded: '需注意',
      healthBlocked: '不可用',
      healthUnknown: '未知',
      healthSummaryHealthy: '当前连接正常，Hermes 与模型缓存均可用。',
      healthSummaryUpdate: 'Hermes 正在更新，请等待更新完成后刷新健康状态。',
      healthSummaryHermesMissing: '未找到可用的 Hermes，请检查安装路径或切换连接方式。',
      healthSummaryProfileMissing: '未找到对应的 Hermes profile，请选择已有 profile 或创建配置。',
      healthSummaryGatewayStopped: 'Hermes Gateway 未运行，请启动 Gateway 后重试。',
      healthSummaryModelCacheEmpty: '连接正常，但尚未发现模型；请刷新模型目录或检查 Hermes 供应商。',
      healthSummaryModelCacheStale: '模型缓存已过期或上次刷新失败；可尝试刷新模型目录。',
      healthSummarySyncFailed: '最近一次供应商同步失败，请检查供应商配置。',
      healthSummaryBlocked: '连接不可用，请运行体检或检查连接配置。',
      healthGateway: 'Gateway',
      healthProviderSync: '供应商同步',
      healthUpdateLock: '更新锁',
      healthLastSuccess: '上次成功',
      healthNextRefresh: '下次自动刷新',
      healthLastError: '最近失败',
      healthNone: '无',
      healthStateDrift: '需同步',
      healthStateSkipped: '已跳过',
      healthSummaryProviderDrift: 'Hermes profile 的供应商配置与 Cindy 当前配置不一致；请点击“立即同步供应商配置”。',
      healthSummaryStatusFailed: '状态检测失败，已保留上次成功信息，稍后会按退避间隔自动重试。',
      healthSyncNow: '立即同步供应商配置',
      healthDriftBaseUrl: 'base_url',
      healthDriftModels: '模型清单',
      healthDriftDefault: '默认模型',
      healthNextRetry: '下次重试',
      healthFailures: '连续失败',
      healthHistoryTitle: '健康变化记录',
      healthHistoryHelp: '记录最近 20 次健康状态变化（连续相同状态不重复追加）；仅保存脱敏摘要，不含 Token 或配置文件内容。',
      healthHistoryEmpty: '暂无健康变化记录。',
      healthHistoryLoadFailed: '读取健康历史失败',
      healthHistoryCleared: '健康历史已清空。',
      healthHistoryClearFailed: '清空健康历史失败',
      transferTitle: '配置导出与导入（不含密钥）',
      transferHelp: '导出或导入非密钥连接配置（profile、路径、SSH、HTTP 地址、同步范围等）。不会包含 API Token 或任何密钥；明文 HTTP 导入后仍需重新确认风险。',
      exportConfig: '导出配置',
      exportingConfig: '导出中…',
      exportConfigDone: '配置已导出（不含密钥）。',
      exportConfigFailed: '导出配置失败',
      exportSupportBundle: '导出支持包',
      exportingSupportBundle: '正在导出…',
      exportSupportBundleDone: '支持包已导出（已脱敏，不含密钥）。',
      exportSupportBundleTruncated: '支持包已导出（超过 256 KB，已截断部分历史记录）。',
      exportSupportBundleFailed: '导出支持包失败',
      importPreview: '预览导入配置',
      importPreviewing: '读取中…',
      importSelectFile: '请先选择配置文件。',
      importPreviewTitle: '导入预览',
      importPreviewNoChanges: '配置与当前一致，无需更改。',
      importPreviewChanges: '将应用以下字段更改：',
      importApply: '应用到表单（不会自动保存）',
      importApplied: '已填入表单，请检查后点击“保存”或“保存并测试”。',
      importPreviewFailed: '预览导入配置失败',
      importReadFailed: '读取配置文件失败。',
      importTokenRequired: '导入 HTTP 配置后需重新填写 API Token。',
      importWarnings: {
        'hermes-path-cleared': '原配置中的 hermes 路径不适用于当前系统，已清空；请重新探测或填写。',
        'ssh-identity-cleared': '原配置中的 SSH 私钥路径不适用于当前系统，已清空。',
        'hermes-path-unavailable': '导入的 hermes 路径在当前机器不可执行；请重新选择或留空自动探测。',
        'ssh-identity-unavailable': '导入的 SSH 私钥文件在当前机器不存在；请检查或留空使用默认密钥。',
        'profile-config-missing': '导入的 profile 在当前机器不存在；请先创建或选择已有 profile。',
        'insecure-http-confirmation-required': '导入的是明文 HTTP 地址：需在表单中重新勾选风险确认并填写 Token 后才能保存。',
      },
      modeLabel: '运行模式',
      modeLocal: '本机（运行这台电脑上的 Hermes）',
      modeSsh: 'SSH（在另一台节点上运行 Hermes）',
      modeHttp: 'HTTP API（局域网或公网地址）',
      baseUrlLabel: 'Hermes API 地址',
      baseUrlPlaceholder: 'https://hermes.example.com',
      baseUrlHelp: 'Hermes API Server 的根地址，默认请使用 https://；局域网可用 http://，但明文 HTTP 需要额外确认。',
      insecureText: '当前地址使用明文 HTTP：API Token 会以明文在网络上传输，存在被窃听或篡改的风险。建议改用 HTTPS。',
      insecureLabel: '我了解明文 HTTP 会暴露 API Token，仍要继续使用这个地址',
      insecureRequired: '请先勾选明文 HTTP 风险确认，或改用 HTTPS。',
      tokenLabel: 'API Token',
      tokenPlaceholder: 'API_SERVER_KEY',
      tokenHelp: '对应 Hermes 的 API_SERVER_KEY。令牌只交给 Cindy 保险库，不会保存在设置文件或日志里。',
      tokenSaved: '令牌已保存',
      tokenNotSaved: '尚未保存令牌',
      tokenRequired: 'HTTP API 模式需要填写 API Token。',
      tokenSaveFailed: '保存 API Token 失败。',
      profileLabel: 'Hermes profile',
      profileHelp: '本机模式的 profile 名称，对应 ~/.hermes/profiles/<名称>；未配置时自动探测（优先 cindy，否则 default）。',
      profileMissingHint: function (name) { return '未找到智能体 "' + name + '"（可能已重命名或删除），请在上方下拉框选择已有智能体。'; },
      pathLabel: 'hermes 可执行文件路径（可选）',
      pathHelp: '留空自动查找（~/.local/bin、Homebrew、PATH）。填写绝对路径时，保存前会先运行 hermes --version 验证。',
      providerLabel: 'Cindy 供应商 ID（同步 base_url）',
      providerHelp: '从 Cindy 本地供应商列表选择要同步的供应商；插件启动、刷新和定时检查时，会把这个供应商的 baseUrl 同步到 Hermes profile 的 base_url；API key 仍使用 Hermes profile 自己的 .env。',
      providerAuto: '自动匹配 Hermes 当前供应商',
      providerMissing: '当前配置的供应商 “{id}” 不在 Cindy 供应商列表中，请重新选择或确认配置仍有效。',
      providerListUnavailable: '无法读取 Cindy 供应商列表，当前配置值已保留。',
      syncScopeLabel: '同步范围',
      syncScopeUrl: '仅同步 base_url',
      syncScopeUrlModels: 'base_url + 模型清单',
      syncScopeFull: 'base_url + 模型清单 + 默认模型',
      syncScopeHelp: '控制写回 Hermes profile 的范围：仅地址、地址和模型清单、或再校正默认模型；模型同步会保留仍存在模型的已有配置。',
      previewSync: '预览同步',
      previewing: '预览中…',
      previewFailed: '同步预览失败',
      previewNoChanges: '没有需要同步的变更。',
      previewSkipped: '已跳过：Cindy 尚未配置可同步的自定义供应商。',
      previewChanged: '将执行以下同步：',
      previewAdded: '新增',
      previewRemoved: '移除',
      previewKept: '保留',
      previewNoModelsWarning: 'Cindy 供应商未配置可用聊天模型，已跳过模型清单同步。',
      hostLabel: 'SSH 目标',
      hostHelp: 'SSH 模式连接的主机，格式 user@host，需已配置免密登录。',
      cwdLabel: '远程工作目录',
      cwdHelp: 'SSH 模式下传给 Hermes 的会话工作目录（绝对路径），因为本机项目路径在节点上不存在；留空使用远端默认工作目录。',
      sshPortLabel: 'SSH 端口',
      sshPortHelp: '留空使用默认端口（22）或 ~/.ssh/config 中的配置；范围 1–65535。',
      sshIdentityLabel: 'SSH 私钥文件（可选）',
      sshIdentityHelp: '本机私钥路径，支持 ~/ 开头或绝对路径；留空使用 ssh-agent / 默认密钥。',
      sshProxyJumpLabel: '跳板机 / ProxyJump（可选）',
      sshProxyJumpHelp: '格式 user@host 或 user@host:port，对应 ssh -J；不需要跳板时留空。',
      sshHermesPathLabel: '远端 hermes 命令路径（可选）',
      sshHermesPathHelp: '远端节点上 hermes 的路径或命令名，留空默认 hermes。',
      sshExtraArgsLabel: '额外 SSH 参数（可选，白名单）',
      sshExtraArgsHelp: '只允许少量安全参数，例如 -4、-6、-C、-q、-v，或 -o ConnectTimeout=10；不支持任意命令或 ProxyCommand。',
      profileDefault: 'Hermes 默认 profile',
      sshProfileLabel: 'SSH 远端 profile',
      sshProfileDefault: '使用远端默认 profile',
      sshProfileHelp: '选择远端节点上的 Hermes profile；留空使用远端默认配置。',
      probeEnvironment: '探测环境',
      probing: '探测中…',
      probeFailed: '环境探测失败',
      probeResultTitle: '环境探测结果',
      probeRemoteWorkspace: '远程工作区',
      probeSupported: '支持',
      probeUnsupported: '不支持',
      probeCheckBaseUrl: 'API 地址',
      probeCheckToken: 'API Token',
      probeCheckSecurity: '安全确认',
      probeCheckHome: '远端 HOME',
      probeCheckHermes: 'Hermes 版本',
      probeCheckProfiles: '可用 profile',
      probeCheckAcp: 'ACP 检查',
      probeCheckHealth: 'HTTP 健康检查',
      probeCheckCapabilities: 'HTTP 能力接口',
      probeCheckModels: '模型目录',
      diagnosticsButton: '运行体检',
      diagnosing: '体检中…',
      diagnosticsFailed: '体检失败',
      diagnosticsTitle: '体检结果',
      copyReport: '复制诊断报告',
      saveReport: '保存诊断报告',
      reportSaved: '已开始下载脱敏诊断报告。',
      reportSaveFailed: '保存诊断报告失败。',
      reportCopied: '已复制脱敏诊断报告。',
      reportCopyFailed: '复制失败，请手动选择报告文本。',
      probeCheckProfileConfig: 'Profile 配置',
      probeCheckCindyProvider: 'Cindy 供应商配置',
      probeCheckSync: 'Provider 同步',
      probeCheckModelDiscovery: '模型发现',
      probeCheckMcp: 'MCP 策略',
      save: '保存',
      saving: '保存中…',
      refresh: '重新检测',
      refreshing: '检测中…',
      saved: '已保存。',
      refreshed: '已重新检测。',
      unavailable: '插件后台未响应。请确认插件已启用后再试。',
      timeout: '操作超时，请重试。',
      loadFailed: '读取当前设置失败。',
      ready: '引擎可用',
      notReady: '引擎不可用',
      checking: '检测中…',
      modelSettingsTitle: '模型与账号',
      modelSettingsHelp: 'Hermes 的模型、账号用量和显示名由 Hermes profile 自己的配置决定；模型列表可在 Cindy 的模型供应商设置里查看。',
      openModels: '打开模型供应商设置',
      openModelsFallback: '请手动打开：设置 → 模型供应商 → Hermes。',
      syncNever: 'Cindy 供应商配置同步：尚未检查。',
      syncOk: 'Cindy 供应商配置同步正常',
      syncFailed: 'Cindy 供应商配置同步失败',
      modelCacheLabel: '模型缓存',
      modelCacheNone: '模型缓存：暂无缓存。',
      modelCacheUpdated: '更新于',
      modelCacheFresh: '有效',
      modelCacheStale: '待刷新',
      modelCacheFailed: '上次刷新失败',
      modelCacheSourceLocal: '本机',
      modelCacheSourceSsh: 'SSH',
      modelCacheSourceHttp: 'HTTP API',
      syncNow: '立即同步',
      syncing: '同步中…',
      syncNowDone: '同步完成',
      syncNowFailed: '同步失败',
      syncHistoryTitle: '同步历史',
      syncHistoryHelp: '最近 20 条 Cindy 供应商同步记录（连续相同的无变化结果会合并显示），不包含密钥或配置内容。',
      syncHistoryRepeated: function (count, since) { return '连续 ' + count + ' 次（自 ' + since + '）'; },
      syncHistoryEmpty: '暂无同步历史。',
      clearHistory: '清空历史',
      historyCleared: '已清空同步历史。',
      historyClearFailed: '清空同步历史失败。',
      historyLoadFailed: '读取同步历史失败。',
      backupTitle: '配置备份',
      backupHelp: '每次同步修改 Hermes profile 的 config.yaml 前会自动保存最近 10 份备份；恢复前会再次备份当前配置。',
      backupsEmpty: '暂无配置备份。',
      previewDiff: '预览差异',
      previewingDiff: '读取差异…',
      previewDiffFailed: '预览备份差异失败',
      backupPreviewUnchanged: '备份与当前配置一致。',
      backupPreviewLineEndingsOnly: '仅换行符不同，内容一致。',
      backupPreviewTruncated: '备份或当前配置行数较多，仅比较前 500 行。',
      backupPreviewPreviewTruncated: '差异过多，仅显示前 80 行。',
      backupPreviewStats: function (added, removed, unchanged) { return '变更统计：新增 ' + added + ' 行 · 删除 ' + removed + ' 行 · 未变 ' + unchanged + ' 行'; },
      backupsLoad: '刷新备份列表',
      backupsLoadFailed: '读取配置备份失败。',
      restore: '恢复',
      restoreConfirm: '确认恢复',
      restoring: '恢复中…',
      restoreDone: '已恢复上次备份。',
      restoreFailed: '恢复备份失败。',
      historyNoChange: '无变更',
      historyChanged: '已变更',
      refreshModels: '刷新模型列表',
      refreshingModels: '刷新模型中…',
      refreshModelsDone: '模型列表已刷新。',
      refreshModelsFailed: '刷新模型列表失败。',
      viewReport: '查看报告',
      hideReport: '收起报告',
      diagnosticsSuggestionsTitle: '修复建议',
      diagnosticsHistoryTitle: '体检历史',
      diagnosticsHistoryHelp: '最近 10 次体检记录（已脱敏），可展开查看摘要并清空。',
      diagnosticsHistoryEmpty: '暂无体检历史。',
      clearDiagnosticsHistory: '清空体检历史',
      diagnosticsHistoryCleared: '已清空体检历史。',
      diagnosticsHistoryClearFailed: '清空体检历史失败。',
      diagnosticsHistoryLoadFailed: '读取体检历史失败。',
      diagnosticsHistoryIssues: function (n) { return n + ' 项失败'; },
      diagnosticsHistorySuggestions: function (n) { return n + ' 条建议'; },
      diagnosticsRelatedSync: '关联同步',
      retryableHint: '可稍后重试',
      suggestions: {
        'http-url': '请填写有效的 HTTPS 地址（或经确认的明文 HTTP 地址）。',
        'http-https': '建议改用 https://；如确认内网可用明文 HTTP，请勾选风险确认后重新保存。',
        'http-token': '请在设置页填写并保存 Hermes API Token。',
        'http-auth': 'Token 无效或无权限，请重新生成 API_SERVER_KEY 后保存。',
        'http-reachability': '检查 Hermes API Server 是否运行、地址是否可达以及代理或防火墙配置。',
        'profile-missing': '选择已存在的 Hermes profile，或先创建对应 profile 的 config.yaml。',
        'hermes-missing': '安装 Hermes 或在设置页填写可执行的 hermes 路径。',
        'acp-check': '运行 hermes acp --check 检查依赖，必要时重新安装 Hermes。',
        'hermes-update': 'Hermes 正在更新，请等待更新完成后重新检测。',
        'ssh-target': '检查 SSH 目标格式、主机可达性与登录权限。',
        'ssh-home': '检查 SSH 登录权限与远端 $HOME 环境。',
        'ssh-profile': '选择远端已存在的 profile。',
        'ssh-hermes-path': '填写远端可执行的 hermes 路径（如 /opt/hermes/bin/hermes）。',
        'cindy-provider': '打开 Cindy 模型供应商设置，确认供应商存在且配置了有效 baseUrl，再重新选择。',
        'config-fix': '检查 Hermes profile 配置是否存在、可读写，必要时用备份恢复。',
        'model-discovery': '确认 Hermes 供应商已配置聊天模型，并刷新模型列表或重新检测。',
        'slow-hermes-startup': 'Hermes CLI 启动偏慢；检查磁盘/杀毒软件负载，并尽量使用热缓存或更轻量的 profile。',
        'network-tls-proxy': '检测到网络、TLS、代理或超时问题；检查网络可达性、代理绕过规则和 TLS 稳定性。',
        'cindy-provider-unconfigured': 'Cindy 尚未配置自定义供应商，因此跳过供应商同步；如果由 Hermes 自己管理模型，这是正常状态。',
        'model-cache-stale': '模型缓存已过期或上次刷新失败；可在维护操作中刷新模型列表。',
        'provider-drift': 'Hermes profile 的供应商配置与 Cindy 当前供应商不一致；请点击“立即同步”。',
        'recurring-health-failure': '最近健康检查多次不可用；请查看健康变化记录，解决反复出现的问题后再试。',
        'config-import-fix': '请检查配置文件格式、版本和大小，修正后重新导入。',
        'fix-config': '检查设置项格式后重新保存。',
        'generic-check': '按失败检查项提示修复后重新运行体检。'
      },
      foot: '设置保存在本机用户数据目录（macOS: ~/Library/Application Support/cindy-hermes，Linux: ~/.local/share/cindy-hermes，Windows: %APPDATA%\\cindy-hermes），可用 HERMES_HARNESS_DATA_DIR 覆盖，不包含任何密钥。',
      errors: {
        'invalid-mode': '运行模式无效。',
        'invalid-profile': 'profile 名称只能包含字母、数字、点、下划线和连字符。',
        'invalid-hermesPath': 'hermes 路径必须是绝对路径。',
        'invalid-cindyProviderId': 'Cindy 供应商 ID 只能包含字母、数字、点、下划线和连字符。',
        'invalid-syncScope': '同步范围无效。',
        'invalid-sshProfile': 'SSH 远端 profile 名称只能包含字母、数字、点、下划线和连字符。',
        'sync-preview-failed': '同步预览失败。',
        'invalid-sshHost': 'SSH 目标格式应为 user@host。',
        'invalid-sshCwd': '远程工作目录必须是以 / 开头的绝对路径。',
        'invalid-sshPort': 'SSH 端口必须是 1–65535 的数字。',
        'invalid-sshIdentityFile': 'SSH 私钥必须是绝对路径或以 ~/ 开头。',
        'invalid-sshProxyJump': 'ProxyJump 格式应为 user@host 或 user@host:port。',
        'invalid-sshHermesPath': '远端 hermes 命令路径包含不支持的字符。',
        'invalid-sshExtraArgs': '额外 SSH 参数不在白名单内，仅支持 -4/-6/-C/-q/-v 及受限的 -o 选项。',
        'invalid-baseUrl': 'API 地址必须是有效的 http/https 根地址，不能带账号、查询参数或片段。',
        'insecure-http-unconfirmed': '明文 HTTP 地址需要勾选风险确认后才能保存。',
        'hermes-path-not-executable': '指定的 hermes 文件不存在或没有执行权限。',
        'hermes-path-not-runnable': '指定的 hermes 无法运行（hermes --version 失败）。',
        'invalid-config': '设置内容无效。',
        'worker-failed': '插件后台请求失败。',
        'hermes-update-in-progress': 'Hermes 正在更新，请等待更新完成后重试。',
        'config-file-too-large': '配置文件过大（上限 64 KB）。',
        'invalid-config-file': '配置文件格式无效或包含未知字段。',
        'unsupported-config-version': '配置文件版本不受支持。',
      },
      models: function (n) { return n + ' 个模型'; },
    },
    en: {
      intro: 'Configure how and where the Hermes engine runs. Saved settings apply to new tasks and the next engine check.',
      identityPrefix: 'Current connection',
      setupTitle: 'Quick connect',
      setupHelp: 'Detect local Hermes, fill the recommended configuration and test the connection; Hermes source and system network settings are never changed.',
      detectSetup: 'Detect local Hermes',
      detectingSetup: 'Detecting…',
      useRecommended: 'Use recommended and test',
      usingRecommended: 'Applying and testing…',
      setupSummaryTitle: 'Recommended configuration',
      setupReady: 'Hermes was found; the recommended configuration is ready to use.',
      setupMissing: 'No usable Hermes or profile was found. Choose a path manually or switch to SSH/HTTP.',
      setupFailed: 'Detection failed',
      localAdvanced: 'Advanced options (Hermes path, sync scope and preview)',
      saveAndTest: 'Save and test',
      testingConfig: 'Testing connection…',
      testResultTitle: 'Connection test',
      testPassed: 'Connection test passed and settings were saved.',
      testFailed: 'Connection test failed; settings were not saved. Check these items:',
      testRunFailed: 'Connection test request failed',
      maintenanceTitle: 'Quick maintenance',
      maintenanceHelp: 'Common connection maintenance actions; only plugin state and configuration are refreshed. Hermes processes and system proxy settings are never touched.',
      maintProbe: 'Probe environment',
      maintRefreshModels: 'Refresh model catalog',
      maintPreviewSync: 'Preview sync',
      maintBackups: 'View / restore backups',
      healthTitle: 'Connection health',
      healthHelp: 'Summarizes Hermes, profile, Gateway, model cache, provider sync and update lock status; refreshing changes no configuration.',
      refreshHealth: 'Refresh health',
      refreshingHealth: 'Refreshing…',
      healthHealthy: 'Healthy',
      healthDegraded: 'Degraded',
      healthBlocked: 'Blocked',
      healthUnknown: 'Unknown',
      healthSummaryHealthy: 'The connection is healthy; Hermes and the model cache are available.',
      healthSummaryUpdate: 'Hermes is updating; wait for it to finish, then refresh health.',
      healthSummaryHermesMissing: 'No usable Hermes was found; check the install path or connection mode.',
      healthSummaryProfileMissing: 'The configured Hermes profile was not found; choose or create one first.',
      healthSummaryGatewayStopped: 'The Hermes Gateway is not running; start it and try again.',
      healthSummaryModelCacheEmpty: 'The connection works, but no models were discovered; refresh models or check the Hermes provider.',
      healthSummaryModelCacheStale: 'The model cache is stale or its last refresh failed; try refreshing models.',
      healthSummarySyncFailed: 'The latest provider sync failed; check the provider configuration.',
      healthSummaryBlocked: 'The connection is blocked; run diagnostics or review the connection settings.',
      healthGateway: 'Gateway',
      healthProviderSync: 'Provider sync',
      healthUpdateLock: 'Update lock',
      healthLastSuccess: 'Last success',
      healthNextRefresh: 'Next auto refresh',
      healthLastError: 'Last error',
      healthNone: 'None',
      healthStateDrift: 'Needs sync',
      healthStateSkipped: 'Skipped',
      healthSummaryProviderDrift: 'Hermes profile provider settings differ from the current Cindy provider; run "Sync provider now".',
      healthSummaryStatusFailed: 'The status check failed; the last successful result is kept and it will retry with backoff.',
      healthSyncNow: 'Sync provider now',
      healthDriftBaseUrl: 'base_url',
      healthDriftModels: 'model list',
      healthDriftDefault: 'default model',
      healthNextRetry: 'Next retry',
      healthFailures: 'Failures',
      healthHistoryTitle: 'Health history',
      healthHistoryHelp: 'Records the latest 20 health changes (identical consecutive states are not repeated); only redacted summaries are stored, never tokens or profile config contents.',
      healthHistoryEmpty: 'No health changes recorded yet.',
      healthHistoryLoadFailed: 'Could not load health history',
      healthHistoryCleared: 'Health history cleared.',
      healthHistoryClearFailed: 'Could not clear health history',
      transferTitle: 'Config export and import (no secrets)',
      transferHelp: 'Export or import non-secret connection settings (profile, paths, SSH, HTTP address, sync scope and more). API tokens and secrets are never included; imported plaintext HTTP still requires risk confirmation.',
      exportConfig: 'Export config',
      exportingConfig: 'Exporting…',
      exportConfigDone: 'Config exported (no secrets).',
      exportConfigFailed: 'Could not export config',
      exportSupportBundle: 'Export support bundle',
      exportingSupportBundle: 'Exporting…',
      exportSupportBundleDone: 'Support bundle exported (redacted, no secrets).',
      exportSupportBundleTruncated: 'Support bundle exported (truncated to fit 256 KB limit).',
      exportSupportBundleFailed: 'Could not export support bundle',
      importPreview: 'Preview import',
      importPreviewing: 'Reading…',
      importSelectFile: 'Choose a config file first.',
      importPreviewTitle: 'Import preview',
      importPreviewNoChanges: 'The config matches the current settings.',
      importPreviewChanges: 'These field changes will be applied:',
      importApply: 'Apply to form (does not save)',
      importApplied: 'Filled into the form; review and click Save or Save and test.',
      importPreviewFailed: 'Could not preview the imported config',
      importReadFailed: 'Could not read the config file.',
      importTokenRequired: 'Re-enter the API Token after importing an HTTP config.',
      importWarnings: {
        'hermes-path-cleared': 'The exported hermes path is not valid on this system and was cleared; detect or enter a path again.',
        'ssh-identity-cleared': 'The exported SSH identity path is not valid on this system and was cleared.',
        'hermes-path-unavailable': 'The imported hermes path is not executable on this machine; choose one or leave it empty for auto-detection.',
        'ssh-identity-unavailable': 'The imported SSH identity file does not exist on this machine; check it or leave it empty.',
        'profile-config-missing': 'The imported profile does not exist on this machine; create it or choose an existing profile first.',
        'insecure-http-confirmation-required': 'The imported address uses plaintext HTTP: confirm the risk in the form and enter a token before saving.',
      },
      modeLabel: 'Run mode',
      modeLocal: 'Local (Hermes on this computer)',
      modeSsh: 'SSH (Hermes on another node)',
      modeHttp: 'HTTP API (LAN or public address)',
      baseUrlLabel: 'Hermes API base URL',
      baseUrlPlaceholder: 'https://hermes.example.com',
      baseUrlHelp: 'Root URL of a Hermes API Server. Use https:// by default; plain http:// works on a LAN but requires an explicit risk confirmation.',
      insecureText: 'This address uses plaintext HTTP: the API Token will be sent unencrypted over the network and could be observed or tampered with. HTTPS is strongly recommended.',
      insecureLabel: 'I understand that plaintext HTTP exposes the API Token and want to continue',
      insecureRequired: 'Please confirm the plaintext HTTP risk first, or switch to HTTPS.',
      tokenLabel: 'API Token',
      tokenPlaceholder: 'API_SERVER_KEY',
      tokenHelp: 'Corresponds to Hermes API_SERVER_KEY. The token is stored in Cindy’s secret vault, never in the settings file or logs.',
      tokenSaved: 'Token saved',
      tokenNotSaved: 'Token not saved',
      tokenRequired: 'HTTP API mode requires an API Token.',
      tokenSaveFailed: 'Could not save the API Token.',
      profileLabel: 'Hermes profile',
      profileHelp: 'Profile name for local mode, matching ~/.hermes/profiles/<name>; auto-detected when unset (prefers cindy, otherwise default).',
      profileMissingHint: function (name) { return 'Profile "' + name + '" was not found (it may have been renamed or deleted); choose an existing profile above.'; },
      pathLabel: 'hermes executable path (optional)',
      pathHelp: 'Leave blank to search automatically (~/.local/bin, Homebrew, PATH). An absolute path is checked with hermes --version before saving.',
      providerLabel: 'Cindy provider ID (base_url sync)',
      providerHelp: 'Choose a provider from the local Cindy provider list. On startup, refresh and a periodic check, the plugin syncs this provider’s baseUrl into the Hermes profile base_url; API keys still come from the Hermes profile .env.',
      providerAuto: 'Auto-match Hermes profile provider',
      providerMissing: 'The configured provider “{id}” is not in Cindy’s provider list. Choose another provider or verify the configuration.',
      providerListUnavailable: 'Could not read Cindy’s provider list; the current configured value was kept.',
      syncScopeLabel: 'Sync scope',
      syncScopeUrl: 'Only base_url',
      syncScopeUrlModels: 'base_url + model list',
      syncScopeFull: 'base_url + model list + default model',
      syncScopeHelp: 'Controls what is written back to the Hermes profile: URL only, URL and model list, or also reconcile the default model. Existing model metadata is preserved for models still present.',
      previewSync: 'Preview sync',
      previewing: 'Previewing…',
      previewFailed: 'Sync preview failed',
      previewNoChanges: 'No changes to sync.',
      previewSkipped: 'Skipped: no custom Cindy provider is configured to sync.',
      previewChanged: 'Sync will apply:',
      previewAdded: 'added',
      previewRemoved: 'removed',
      previewKept: 'kept',
      previewNoModelsWarning: 'The Cindy provider has no usable chat models; model list sync was skipped.',
      hostLabel: 'SSH target',
      hostHelp: 'Host for SSH mode in user@host form; key-based (passwordless) login is required.',
      cwdLabel: 'Remote working directory',
      cwdHelp: 'Session working directory passed to Hermes in SSH mode (absolute path), since local project paths do not exist on the node; leave blank to use the remote default directory.',
      sshPortLabel: 'SSH port',
      sshPortHelp: 'Leave blank for the default port (22) or ~/.ssh/config; must be 1–65535.',
      sshIdentityLabel: 'SSH identity file (optional)',
      sshIdentityHelp: 'Local private key path, absolute or starting with ~/; leave blank to use ssh-agent / default keys.',
      sshProxyJumpLabel: 'ProxyJump / bastion (optional)',
      sshProxyJumpHelp: 'Format user@host or user@host:port, passed to ssh -J; leave blank when no jump host is needed.',
      sshHermesPathLabel: 'Remote hermes command path (optional)',
      sshHermesPathHelp: 'Path or command name of hermes on the remote node; defaults to hermes.',
      sshExtraArgsLabel: 'Extra SSH arguments (optional, whitelisted)',
      sshExtraArgsHelp: 'Only a small safe set is accepted, e.g. -4, -6, -C, -q, -v, or -o ConnectTimeout=10; arbitrary commands and ProxyCommand are rejected.',
      profileDefault: 'Hermes default profile',
      sshProfileLabel: 'SSH remote profile',
      sshProfileDefault: 'Use remote default profile',
      sshProfileHelp: 'Hermes profile on the remote node; leave blank to use the remote default.',
      probeEnvironment: 'Probe environment',
      probing: 'Probing…',
      probeFailed: 'Environment probe failed',
      probeResultTitle: 'Environment probe result',
      probeRemoteWorkspace: 'Remote workspace',
      probeSupported: 'supported',
      probeUnsupported: 'not supported',
      probeCheckBaseUrl: 'API base URL',
      probeCheckToken: 'API Token',
      probeCheckSecurity: 'Security confirmation',
      probeCheckHome: 'Remote HOME',
      probeCheckHermes: 'Hermes version',
      probeCheckProfiles: 'Profiles',
      probeCheckAcp: 'ACP check',
      probeCheckHealth: 'HTTP health',
      probeCheckCapabilities: 'HTTP capabilities',
      probeCheckModels: 'Model catalog',
      diagnosticsButton: 'Run diagnostics',
      diagnosing: 'Running diagnostics…',
      diagnosticsFailed: 'Diagnostics failed',
      diagnosticsTitle: 'Diagnostics result',
      copyReport: 'Copy diagnostic report',
      saveReport: 'Save diagnostic report',
      reportSaved: 'Started downloading the redacted diagnostic report.',
      reportSaveFailed: 'Could not save the diagnostic report.',
      reportCopied: 'Redacted diagnostic report copied.',
      reportCopyFailed: 'Copy failed; select the report text manually.',
      probeCheckProfileConfig: 'Profile config',
      probeCheckCindyProvider: 'Cindy provider config',
      probeCheckSync: 'Provider sync',
      probeCheckModelDiscovery: 'Model discovery',
      probeCheckMcp: 'MCP policy',
      save: 'Save',
      saving: 'Saving…',
      refresh: 'Check again',
      refreshing: 'Checking…',
      saved: 'Saved.',
      refreshed: 'Checked again.',
      unavailable: 'The plugin background is not responding. Make sure the plugin is enabled and try again.',
      timeout: 'The operation timed out. Try again.',
      loadFailed: 'Could not read the current settings.',
      ready: 'Engine ready',
      notReady: 'Engine unavailable',
      checking: 'Checking…',
      modelSettingsTitle: 'Models and accounts',
      modelSettingsHelp: 'Models, usage and display name come from the Hermes profile itself. The model list is managed in Cindy’s model provider settings.',
      openModels: 'Open model provider settings',
      openModelsFallback: 'Open it manually: Settings → Model Providers → Hermes.',
      syncNever: 'Cindy provider config sync: not checked yet.',
      syncOk: 'Cindy provider config sync OK',
      syncFailed: 'Cindy provider config sync failed',
      modelCacheLabel: 'Model cache',
      modelCacheNone: 'Model cache: no cached models yet.',
      modelCacheUpdated: 'updated',
      modelCacheFresh: 'fresh',
      modelCacheStale: 'stale',
      modelCacheFailed: 'last refresh failed',
      modelCacheSourceLocal: 'Local',
      modelCacheSourceSsh: 'SSH',
      modelCacheSourceHttp: 'HTTP API',
      syncNow: 'Sync now',
      syncing: 'Syncing…',
      syncNowDone: 'Sync complete',
      syncNowFailed: 'Sync failed',
      syncHistoryTitle: 'Sync history',
      syncHistoryHelp: 'Last 20 Cindy provider sync records; repeated identical no-change results are merged. No keys or config contents are stored.',
      syncHistoryRepeated: function (count, since) { return 'repeated ' + count + '× since ' + since; },
      syncHistoryEmpty: 'No sync history yet.',
      clearHistory: 'Clear history',
      historyCleared: 'Sync history cleared.',
      historyClearFailed: 'Could not clear sync history.',
      historyLoadFailed: 'Could not load sync history.',
      backupTitle: 'Config backups',
      backupHelp: 'Before each sync modifies the Hermes profile config.yaml, the last 10 backups are kept automatically; restoring also backs up the current config first.',
      backupsEmpty: 'No config backups yet.',
      previewDiff: 'Preview diff',
      previewingDiff: 'Loading diff…',
      previewDiffFailed: 'Could not preview backup diff',
      backupPreviewUnchanged: 'The backup matches the current config.',
      backupPreviewLineEndingsOnly: 'Only line endings differ; content matches.',
      backupPreviewTruncated: 'The backup or current config is large; only the first 500 lines were compared.',
      backupPreviewPreviewTruncated: 'The diff is large; showing only the first 80 lines.',
      backupPreviewStats: function (added, removed, unchanged) { return 'Changes: +' + added + ' lines · -' + removed + ' lines · ' + unchanged + ' unchanged'; },
      backupsLoad: 'Refresh backups',
      backupsLoadFailed: 'Could not load config backups.',
      restore: 'Restore',
      restoreConfirm: 'Confirm restore',
      restoring: 'Restoring…',
      restoreDone: 'Backup restored.',
      restoreFailed: 'Could not restore backup.',
      historyNoChange: 'unchanged',
      historyChanged: 'changed',
      refreshModels: 'Refresh models',
      refreshingModels: 'Refreshing models…',
      refreshModelsDone: 'Model list refreshed.',
      refreshModelsFailed: 'Could not refresh models.',
      viewReport: 'View report',
      hideReport: 'Hide report',
      diagnosticsSuggestionsTitle: 'Suggested fixes',
      diagnosticsHistoryTitle: 'Diagnostics history',
      diagnosticsHistoryHelp: 'Last 10 redacted diagnostics runs; review summaries and clear the history here.',
      diagnosticsHistoryEmpty: 'No diagnostics history yet.',
      clearDiagnosticsHistory: 'Clear diagnostics history',
      diagnosticsHistoryCleared: 'Diagnostics history cleared.',
      diagnosticsHistoryClearFailed: 'Could not clear diagnostics history.',
      diagnosticsHistoryLoadFailed: 'Could not load diagnostics history.',
      diagnosticsHistoryIssues: function (n) { return n + ' failed'; },
      diagnosticsHistorySuggestions: function (n) { return n + ' suggestions'; },
      diagnosticsRelatedSync: 'Linked sync',
      retryableHint: 'Retryable',
      suggestions: {
        'http-url': 'Enter a valid HTTPS base URL (or a confirmed plaintext HTTP URL).',
        'http-https': 'Prefer https://; if plaintext HTTP is required on your LAN, confirm the risk and save again.',
        'http-token': 'Enter and save the Hermes API Token in the settings page.',
        'http-auth': 'The token was rejected; generate a valid API_SERVER_KEY and save it again.',
        'http-reachability': 'Check that the Hermes API Server is running, reachable, and not blocked by proxy or firewall.',
        'profile-missing': 'Choose an existing Hermes profile or create its config.yaml first.',
        'hermes-missing': 'Install Hermes or set an executable hermes path in settings.',
        'acp-check': 'Run hermes acp --check to inspect dependencies and reinstall Hermes if needed.',
        'hermes-update': 'Hermes is updating; wait for the update to finish and check again.',
        'ssh-target': 'Check SSH target format, host reachability and login permission.',
        'ssh-home': 'Check SSH login permission and the remote $HOME environment.',
        'ssh-profile': 'Choose an existing remote profile.',
        'ssh-hermes-path': 'Set a remote executable hermes path such as /opt/hermes/bin/hermes.',
        'cindy-provider': 'Open Cindy model provider settings, verify a provider with a valid baseUrl, and select it again.',
        'config-fix': 'Check that the Hermes profile config is readable/writable and restore a backup if needed.',
        'model-discovery': 'Make sure the Hermes provider has chat models configured, then refresh models or check again.',
        'slow-hermes-startup': 'Hermes CLI startup is slow; check disk/antivirus load and use a warm cache or a lighter profile when possible.',
        'network-tls-proxy': 'Network, TLS, proxy or timeout issues were detected; check connectivity, proxy bypass rules and TLS stability.',
        'cindy-provider-unconfigured': 'No Cindy custom provider is configured, so provider sync is skipped; this is normal when Hermes manages its own models.',
        'model-cache-stale': 'The model cache is stale or its last refresh failed; refresh models from maintenance actions.',
        'provider-drift': 'Hermes profile provider settings differ from the current Cindy provider; click Sync now.',
        'recurring-health-failure': 'Health checks repeatedly reported blocked; review the health history and resolve the recurring cause before retrying.',
        'config-import-fix': 'Check the config file format, version and size, then try importing again.',
        'fix-config': 'Fix the profile name or settings values and save again.',
        'generic-check': 'Resolve the failed checks and run diagnostics again.'
      },
      foot: 'Settings are stored in the user data directory (macOS: ~/Library/Application Support/cindy-hermes, Linux: ~/.local/share/cindy-hermes, Windows: %APPDATA%\\cindy-hermes), overridable with HERMES_HARNESS_DATA_DIR, and contain no secrets.',
      errors: {
        'invalid-mode': 'Invalid run mode.',
        'invalid-profile': 'Profile names may only contain letters, digits, dots, underscores and hyphens.',
        'invalid-hermesPath': 'The hermes path must be absolute.',
        'invalid-cindyProviderId': 'The Cindy provider ID may only contain letters, digits, dots, underscores and hyphens.',
        'invalid-syncScope': 'Invalid sync scope.',
        'invalid-sshProfile': 'SSH remote profile names may only contain letters, digits, dots, underscores and hyphens.',
        'sync-preview-failed': 'Sync preview failed.',
        'invalid-sshHost': 'SSH target must be in user@host form.',
        'invalid-sshCwd': 'Remote working directory must be an absolute path starting with /.',
        'invalid-sshPort': 'SSH port must be a number between 1 and 65535.',
        'invalid-sshIdentityFile': 'SSH identity file must be an absolute path or start with ~/.',
        'invalid-sshProxyJump': 'ProxyJump must be user@host or user@host:port.',
        'invalid-sshHermesPath': 'The remote hermes path contains unsupported characters.',
        'invalid-sshExtraArgs': 'Extra SSH arguments are not in the whitelist; only -4/-6/-C/-q/-v and restricted -o options are accepted.',
        'invalid-baseUrl': 'The API base URL must be a valid http/https root URL without credentials, query or fragment.',
        'insecure-http-unconfirmed': 'A plaintext HTTP URL requires the risk confirmation checkbox before saving.',
        'hermes-path-not-executable': 'The chosen hermes file does not exist or is not executable.',
        'hermes-path-not-runnable': 'The chosen hermes could not run (hermes --version failed).',
        'invalid-config': 'The settings are invalid.',
        'worker-failed': 'The plugin background request failed.',
        'hermes-update-in-progress': 'Hermes is updating; wait for it to finish and try again.',
        'config-file-too-large': 'The config file is too large (limit 64 KB).',
        'invalid-config-file': 'The config file is invalid or contains unknown fields.',
        'unsupported-config-version': 'The config file version is not supported.',
      },
      models: function (n) { return n + ' models'; },
    },
    ja: {
      intro: 'Hermes 実行エンジンの実行方法と場所を設定します。保存した設定は新しいタスクと次回のエンジン確認から反映されます。',
      identityPrefix: '現在の接続',
      setupTitle: 'クイック接続',
      setupHelp: 'ローカルの Hermes を自動検出し、推奨設定を入力して接続をテストします。Hermes のソースやシステムのネットワーク設定は変更しません。',
      detectSetup: 'ローカル Hermes を自動検出',
      detectingSetup: '検出中…',
      useRecommended: '推奨設定を使用してテスト',
      usingRecommended: '設定してテスト中…',
      setupSummaryTitle: '推奨設定',
      setupReady: 'Hermes が見つかりました。推奨設定を使用できます。',
      setupMissing: '利用可能な Hermes または profile が見つかりません。パスを選択するか SSH/HTTP に切り替えてください。',
      setupFailed: '自動検出に失敗しました',
      localAdvanced: '詳細オプション（Hermes パス、同期範囲、プレビュー）',
      saveAndTest: '保存してテスト',
      testingConfig: '接続をテスト中…',
      testResultTitle: '接続テスト',
      testPassed: '接続テストに成功し、保存しました。',
      testFailed: '接続テストに失敗したため保存していません。以下を確認してください:',
      testRunFailed: '接続テストのリクエストに失敗しました',
      maintenanceTitle: 'ワンクリック保守',
      maintenanceHelp: 'よく使う接続保守操作です。プラグインの状態と設定のみを更新し、Hermes プロセスやシステムプロキシは変更しません。',
      maintProbe: '環境を再検出',
      maintRefreshModels: 'モデル一覧を更新',
      maintPreviewSync: '同期をプレビュー',
      maintBackups: 'バックアップ表示 / 復元',
      healthTitle: '接続ヘルス',
      healthHelp: 'Hermes、profile、Gateway、モデルキャッシュ、プロバイダー同期、更新ロックの状態をまとめて表示します。更新しても設定は変更されません。',
      refreshHealth: 'ヘルスを更新',
      refreshingHealth: '更新中…',
      healthHealthy: '正常',
      healthDegraded: '注意',
      healthBlocked: '利用不可',
      healthUnknown: '不明',
      healthSummaryHealthy: '接続は正常です。Hermes とモデルキャッシュを利用できます。',
      healthSummaryUpdate: 'Hermes を更新中です。完了してからヘルスを更新してください。',
      healthSummaryHermesMissing: '利用可能な Hermes が見つかりません。インストールパスまたは接続方式を確認してください。',
      healthSummaryProfileMissing: 'Hermes profile が見つかりません。既存の profile を選択するか作成してください。',
      healthSummaryGatewayStopped: 'Hermes Gateway が実行されていません。起動してから再試行してください。',
      healthSummaryModelCacheEmpty: '接続は正常ですがモデルが見つかりません。モデル一覧を更新するか Hermes プロバイダーを確認してください。',
      healthSummaryModelCacheStale: 'モデルキャッシュが古いか前回の更新に失敗しました。モデル一覧の更新を試してください。',
      healthSummarySyncFailed: '最近のプロバイダー同期に失敗しました。プロバイダー設定を確認してください。',
      healthSummaryBlocked: '接続を利用できません。診断を実行するか接続設定を確認してください。',
      healthGateway: 'Gateway',
      healthProviderSync: 'プロバイダー同期',
      healthUpdateLock: '更新ロック',
      healthLastSuccess: '前回成功',
      healthNextRefresh: '次回自動更新',
      healthLastError: '最近のエラー',
      healthNone: 'なし',
      healthStateDrift: '同期が必要',
      healthStateSkipped: 'スキップ',
      healthSummaryProviderDrift: 'Hermes profile のプロバイダー設定が Cindy の現在のプロバイダーと一致しません。「今すぐ同期」をクリックしてください。',
      healthSummaryStatusFailed: '状態確認に失敗しました。前回の成功情報を保持し、バックオフで自動再試行します。',
      healthSyncNow: 'プロバイダー設定を今すぐ同期',
      healthDriftBaseUrl: 'base_url',
      healthDriftModels: 'モデル一覧',
      healthDriftDefault: 'デフォルトモデル',
      healthNextRetry: '次回再試行',
      healthFailures: '連続失敗',
      healthHistoryTitle: 'ヘルス変化の履歴',
      healthHistoryHelp: '直近 20 回のヘルス状態の変化を記録します（連続する同じ状態は重複追加しません）。マスク済みの要約のみ保存し、Token やプロファイル設定の内容は含めません。',
      healthHistoryEmpty: 'ヘルス変化の記録はまだありません。',
      healthHistoryLoadFailed: 'ヘルス履歴を読み込めませんでした',
      healthHistoryCleared: 'ヘルス履歴を消去しました。',
      healthHistoryClearFailed: 'ヘルス履歴の消去に失敗しました',
      transferTitle: '設定のエクスポート / インポート（秘密情報なし）',
      transferHelp: '秘密情報を含まない接続設定（profile、パス、SSH、HTTP アドレス、同期範囲など）をエクスポート / インポートします。API Token や秘密鍵は含まれません。平文 HTTP をインポートした場合は改めてリスク確認が必要です。',
      exportConfig: '設定をエクスポート',
      exportingConfig: 'エクスポート中…',
      exportConfigDone: '設定をエクスポートしました（秘密情報なし）。',
      exportConfigFailed: '設定のエクスポートに失敗しました',
      exportSupportBundle: 'サポートバンドルを出力',
      exportingSupportBundle: '出力中…',
      exportSupportBundleDone: 'サポートバンドルを出力しました（マスク済み・秘密情報なし）。',
      exportSupportBundleTruncated: 'サポートバンドルを出力しました（256 KB 上限のため一部履歴を省略）。',
      exportSupportBundleFailed: 'サポートバンドルの出力に失敗しました',
      importPreview: 'インポートをプレビュー',
      importPreviewing: '読み込み中…',
      importSelectFile: '先に設定ファイルを選択してください。',
      importPreviewTitle: 'インポートプレビュー',
      importPreviewNoChanges: '設定は現在と同じです。',
      importPreviewChanges: '以下の項目変更を適用します:',
      importApply: 'フォームに適用（自動保存しません）',
      importApplied: 'フォームに反映しました。確認後に「保存」または「保存してテスト」をクリックしてください。',
      importPreviewFailed: 'インポートプレビューに失敗しました',
      importReadFailed: '設定ファイルを読み込めませんでした。',
      importTokenRequired: 'HTTP 設定をインポートした後は API トークンを再入力してください。',
      importWarnings: {
        'hermes-path-cleared': 'エクスポートされた hermes パスはこのシステムで有効でないためクリアしました。再検出または入力してください。',
        'ssh-identity-cleared': 'エクスポートされた SSH 秘密鍵パスはこのシステムで有効でないためクリアしました。',
        'hermes-path-unavailable': 'インポートした hermes パスはこのマシンで実行できません。選択するか空欄で自動検出してください。',
        'ssh-identity-unavailable': 'インポートした SSH 秘密鍵ファイルがこのマシンにありません。確認するか空欄にしてください。',
        'profile-config-missing': 'インポートした profile がこのマシンにありません。作成するか既存の profile を選択してください。',
        'insecure-http-confirmation-required': 'インポートしたアドレスは平文 HTTP です。保存前にフォームでリスク確認をチェックし Token を入力してください。',
      },
      modeLabel: '実行モード',
      modeLocal: 'ローカル（このコンピューターの Hermes）',
      modeSsh: 'SSH（別のノード上の Hermes）',
      modeHttp: 'HTTP API（LAN または公開アドレス）',
      baseUrlLabel: 'Hermes API ベース URL',
      baseUrlPlaceholder: 'https://hermes.example.com',
      baseUrlHelp: 'Hermes API Server のルート URL。通常は https:// を使用してください。LAN では http:// も利用できますが、平文 HTTP には明示的なリスク確認が必要です。',
      insecureText: 'このアドレスは平文 HTTP です。API トークンが暗号化されずに送信され、傍受や改ざんの危険があります。HTTPS を強く推奨します。',
      insecureLabel: '平文 HTTP が API トークンを露出することを理解し、このまま使用します',
      insecureRequired: '先に平文 HTTP のリスク確認にチェックを入れるか、HTTPS に切り替えてください。',
      tokenLabel: 'API トークン',
      tokenPlaceholder: 'API_SERVER_KEY',
      tokenHelp: 'Hermes の API_SERVER_KEY に対応します。トークンは Cindy のシークレット保管庫のみに保存され、設定ファイルやログには残りません。',
      tokenSaved: 'トークン保存済み',
      tokenNotSaved: 'トークン未保存',
      tokenRequired: 'HTTP API モードには API トークンが必要です。',
      tokenSaveFailed: 'API トークンの保存に失敗しました。',
      profileLabel: 'Hermes プロファイル',
      profileHelp: 'ローカルモードのプロファイル名（~/.hermes/profiles/<name>）。未設定時は自動検出（cindy があれば優先、なければ default）。',
      profileMissingHint: function (name) { return 'プロファイル "' + name + '" が見つかりません（名前変更または削除された可能性があります）。上のリストから既存のプロファイルを選択してください。'; },
      pathLabel: 'hermes 実行ファイルパス（任意）',
      pathHelp: '空欄なら自動検索します（~/.local/bin、Homebrew、PATH）。絶対パスを指定すると保存前に hermes --version で確認します。',
      providerLabel: 'Cindy プロバイダー ID（base_url 同期）',
      providerHelp: 'Cindy ローカルプロバイダー一覧から同期するプロバイダーを選択します。起動時、更新時、定期チェック時に、このプロバイダーの baseUrl を Hermes プロファイルの base_url に同期します。API キーは Hermes プロファイル自身の .env を使用します。',
      providerAuto: 'Hermes プロファイルのプロバイダーに自動一致',
      providerMissing: '設定されたプロバイダー “{id}” は Cindy のプロバイダー一覧にありません。別のプロバイダーを選ぶか設定を確認してください。',
      providerListUnavailable: 'Cindy のプロバイダー一覧を読み込めませんでした。現在の設定値を保持しています。',
      syncScopeLabel: '同期スコープ',
      syncScopeUrl: 'base_url のみ同期',
      syncScopeUrlModels: 'base_url + モデル一覧',
      syncScopeFull: 'base_url + モデル一覧 + デフォルトモデル',
      syncScopeHelp: 'Hermes プロファイルへ書き戻す範囲を制御します。URL のみ、URL とモデル一覧、またはデフォルトモデルの補正も行います。残存モデルの既存設定は保持されます。',
      previewSync: '同期プレビュー',
      previewing: 'プレビュー中…',
      previewFailed: '同期プレビューに失敗しました',
      previewNoChanges: '同期する変更はありません。',
      previewSkipped: 'スキップ：同期できる Cindy カスタムプロバイダーが設定されていません。',
      previewChanged: '次の同期を適用します:',
      previewAdded: '追加',
      previewRemoved: '削除',
      previewKept: '維持',
      previewNoModelsWarning: 'Cindy プロバイダーに使用可能なチャットモデルがないため、モデル一覧の同期をスキップしました。',
      hostLabel: 'SSH ターゲット',
      hostHelp: 'SSH モードの接続先（user@host 形式）。鍵などによるパスワードなしログインが必要です。',
      cwdLabel: 'リモート作業ディレクトリ',
      cwdHelp: 'SSH モードで Hermes に渡すセッション作業ディレクトリ（絶対パス）。ローカルのプロジェクトパスは存在しないため指定します。空欄ならリモートの既定ディレクトリを使用します。',
      sshPortLabel: 'SSH ポート',
      sshPortHelp: '空欄なら既定ポート（22）または ~/.ssh/config を使用します。1–65535 の範囲です。',
      sshIdentityLabel: 'SSH 秘密鍵ファイル（任意）',
      sshIdentityHelp: 'ローカルの秘密鍵パス。絶対パスまたは ~/ で始まるパス。空欄なら ssh-agent や既定の鍵を使用します。',
      sshProxyJumpLabel: '踏み台 / ProxyJump（任意）',
      sshProxyJumpHelp: 'user@host または user@host:port 形式で ssh -J に渡します。不要なら空欄にしてください。',
      sshHermesPathLabel: 'リモート hermes コマンドパス（任意）',
      sshHermesPathHelp: 'リモートノード上の hermes のパスまたはコマンド名。空欄なら hermes を使用します。',
      sshExtraArgsLabel: '追加 SSH 引数（任意・ホワイトリスト）',
      sshExtraArgsHelp: '-4、-6、-C、-q、-v や -o ConnectTimeout=10 など限られた安全な引数のみ指定できます。任意のコマンドや ProxyCommand は拒否されます。',
      profileDefault: 'Hermes デフォルトプロファイル',
      sshProfileLabel: 'SSH リモートプロファイル',
      sshProfileDefault: 'リモートのデフォルトプロファイルを使用',
      sshProfileHelp: 'リモートノード上の Hermes プロファイル。空欄ならリモートのデフォルト設定を使用します。',
      probeEnvironment: '環境を確認',
      probing: '確認中…',
      probeFailed: '環境確認に失敗しました',
      probeResultTitle: '環境確認結果',
      probeRemoteWorkspace: 'リモートワークスペース',
      probeSupported: '対応',
      probeUnsupported: '非対応',
      probeCheckBaseUrl: 'API ベース URL',
      probeCheckToken: 'API トークン',
      probeCheckSecurity: 'セキュリティ確認',
      probeCheckHome: 'リモート HOME',
      probeCheckHermes: 'Hermes バージョン',
      probeCheckProfiles: '利用可能なプロファイル',
      probeCheckAcp: 'ACP チェック',
      probeCheckHealth: 'HTTP ヘルスチェック',
      probeCheckCapabilities: 'HTTP 機能エンドポイント',
      probeCheckModels: 'モデルカタログ',
      diagnosticsButton: '診断を実行',
      diagnosing: '診断中…',
      diagnosticsFailed: '診断に失敗しました',
      diagnosticsTitle: '診断結果',
      copyReport: '診断レポートをコピー',
      saveReport: '診断レポートを保存',
      reportSaved: '機密情報を除いた診断レポートのダウンロードを開始しました。',
      reportSaveFailed: '診断レポートを保存できませんでした。',
      reportCopied: '機密情報を除いた診断レポートをコピーしました。',
      reportCopyFailed: 'コピーに失敗しました。レポートを手動で選択してください。',
      probeCheckProfileConfig: 'プロファイル設定',
      probeCheckCindyProvider: 'Cindy プロバイダー設定',
      probeCheckSync: 'プロバイダー同期',
      probeCheckModelDiscovery: 'モデル検出',
      probeCheckMcp: 'MCP ポリシー',
      save: '保存',
      saving: '保存中…',
      refresh: '再確認',
      refreshing: '確認中…',
      saved: '保存しました。',
      refreshed: '再確認しました。',
      unavailable: 'プラグインのバックグラウンドが応答しません。プラグインが有効か確認して再試行してください。',
      timeout: '操作がタイムアウトしました。再試行してください。',
      loadFailed: '現在の設定を読み込めませんでした。',
      ready: 'エンジン利用可能',
      notReady: 'エンジン利用不可',
      checking: '確認中…',
      modelSettingsTitle: 'モデルとアカウント',
      modelSettingsHelp: 'モデル、使用量、表示名は Hermes プロファイル自身の設定から取得されます。モデル一覧は Cindy のモデルプロバイダー設定で管理されます。',
      openModels: 'モデルプロバイダー設定を開く',
      openModelsFallback: '手動で開く: 設定 → モデルプロバイダー → Hermes。',
      syncNever: 'Cindy プロバイダー設定の同期: 未確認。',
      syncOk: 'Cindy プロバイダー設定の同期は正常です',
      syncFailed: 'Cindy プロバイダー設定の同期に失敗しました',
      modelCacheLabel: 'モデルキャッシュ',
      modelCacheNone: 'モデルキャッシュ: まだキャッシュがありません。',
      modelCacheUpdated: '更新',
      modelCacheFresh: '有効',
      modelCacheStale: '再取得待ち',
      modelCacheFailed: '前回の更新に失敗',
      modelCacheSourceLocal: 'ローカル',
      modelCacheSourceSsh: 'SSH',
      modelCacheSourceHttp: 'HTTP API',
      syncNow: '今すぐ同期',
      syncing: '同期中…',
      syncNowDone: '同期完了',
      syncNowFailed: '同期に失敗しました',
      syncHistoryTitle: '同期履歴',
      syncHistoryHelp: '直近 20 件の Cindy プロバイダー同期記録です。連続する同一の変更なし結果はまとめて表示します。キーや設定内容は含みません。',
      syncHistoryRepeated: function (count, since) { return '連続 ' + count + ' 回（' + since + ' から）'; },
      syncHistoryEmpty: '同期履歴はまだありません。',
      clearHistory: '履歴を消去',
      historyCleared: '同期履歴を消去しました。',
      historyClearFailed: '同期履歴を消去できませんでした。',
      historyLoadFailed: '同期履歴を読み込めませんでした。',
      backupTitle: '設定バックアップ',
      backupHelp: '同期で Hermes プロファイルの config.yaml を変更する前に、直近 10 件のバックアップを自動作成します。復元前にも現在の設定をバックアップします。',
      backupsEmpty: '設定バックアップはまだありません。',
      previewDiff: '差分をプレビュー',
      previewingDiff: '差分を読み込み中…',
      previewDiffFailed: 'バックアップ差分のプレビューに失敗しました',
      backupPreviewUnchanged: 'バックアップは現在の設定と同じです。',
      backupPreviewLineEndingsOnly: '改行コードのみが異なり、内容は同じです。',
      backupPreviewTruncated: 'バックアップまたは現在の設定の行数が多いため、先頭 500 行のみ比較しました。',
      backupPreviewPreviewTruncated: '差分が多いため、先頭 80 行のみ表示しています。',
      backupPreviewStats: function (added, removed, unchanged) { return '変更: +' + added + ' 行 / -' + removed + ' 行 / 未変更 ' + unchanged + ' 行'; },
      backupsLoad: 'バックアップ一覧を更新',
      backupsLoadFailed: '設定バックアップを読み込めませんでした。',
      restore: '復元',
      restoreConfirm: '復元を確認',
      restoring: '復元中…',
      restoreDone: 'バックアップを復元しました。',
      restoreFailed: 'バックアップを復元できませんでした。',
      historyNoChange: '変更なし',
      historyChanged: '変更あり',
      refreshModels: 'モデル一覧を更新',
      refreshingModels: 'モデル一覧を更新中…',
      refreshModelsDone: 'モデル一覧を更新しました。',
      refreshModelsFailed: 'モデル一覧を更新できませんでした。',
      viewReport: 'レポートを表示',
      hideReport: 'レポートを隠す',
      diagnosticsSuggestionsTitle: '修復のヒント',
      diagnosticsHistoryTitle: '診断履歴',
      diagnosticsHistoryHelp: '直近 10 回のマスク済み診断記録です。概要を確認し、ここから履歴を消去できます。',
      diagnosticsHistoryEmpty: '診断履歴はまだありません。',
      clearDiagnosticsHistory: '診断履歴を消去',
      diagnosticsHistoryCleared: '診断履歴を消去しました。',
      diagnosticsHistoryClearFailed: '診断履歴を消去できませんでした。',
      diagnosticsHistoryLoadFailed: '診断履歴を読み込めませんでした。',
      diagnosticsHistoryIssues: function (n) { return n + ' 件失敗'; },
      diagnosticsHistorySuggestions: function (n) { return n + ' 件のヒント'; },
      diagnosticsRelatedSync: '関連同期',
      retryableHint: '再試行可能',
      suggestions: {
        'http-url': '有効な HTTPS URL（または確認済みの平文 HTTP URL）を入力してください。',
        'http-https': 'https:// を推奨します。LAN で平文 HTTP が必要な場合はリスク確認にチェックして再保存してください。',
        'http-token': '設定ページで Hermes API Token を入力して保存してください。',
        'http-auth': 'Token が無効または権限不足です。有効な API_SERVER_KEY を再生成して保存してください。',
        'http-reachability': 'Hermes API Server が起動し到達可能で、プロキシやファイアウォールに遮られていないか確認してください。',
        'profile-missing': '既存の Hermes profile を選択するか、先に config.yaml を作成してください。',
        'hermes-missing': 'Hermes をインストールするか、設定ページで実行可能な hermes パスを設定してください。',
        'acp-check': 'hermes acp --check で依存関係を確認し、必要なら Hermes を再インストールしてください。',
        'hermes-update': 'Hermes を更新中です。完了してから再確認してください。',
        'ssh-target': 'SSH ターゲット形式、ホスト到達性、ログイン権限を確認してください。',
        'ssh-home': 'SSH ログイン権限とリモートの $HOME 環境を確認してください。',
        'ssh-profile': 'リモートに存在する profile を選択してください。',
        'ssh-hermes-path': 'リモートで実行可能な hermes パス（例: /opt/hermes/bin/hermes）を設定してください。',
        'cindy-provider': 'Cindy のモデルプロバイダー設定を開き、有効な baseUrl のプロバイダーを確認してから再選択してください。',
        'config-fix': 'Hermes profile の設定が存在し読み書き可能か確認し、必要ならバックアップから復元してください。',
        'model-discovery': 'Hermes プロバイダーにチャットモデルが設定されているか確認し、モデル一覧を更新するか再確認してください。',
        'slow-hermes-startup': 'Hermes CLI の起動が遅いです。ディスクやウイルス対策の負荷を確認し、可能ならウォームキャッシュや軽量な profile を使用してください。',
        'network-tls-proxy': 'ネットワーク、TLS、プロキシ、タイムアウトの問題を検出しました。接続性、プロキシのバイパス設定、TLS の安定性を確認してください。',
        'cindy-provider-unconfigured': 'Cindy のカスタムプロバイダーが未設定のためプロバイダー同期をスキップしました。Hermes 側でモデルを管理している場合は正常です。',
        'model-cache-stale': 'モデルキャッシュが古いか前回の更新に失敗しました。保守操作からモデル一覧を更新してください。',
        'provider-drift': 'Hermes profile のプロバイダー設定が Cindy の現在のプロバイダーと一致しません。「今すぐ同期」をクリックしてください。',
        'recurring-health-failure': '直近のヘルス確認でブロック状態が繰り返されています。履歴を確認して原因を解決してから再試行してください。',
        'config-import-fix': '設定ファイルの形式・バージョン・サイズを確認してから再インポートしてください。',
        'fix-config': '設定値の形式を確認して再保存してください。',
        'generic-check': '失敗したチェック項目を修復してから診断を再実行してください。'
      },
      foot: '設定はユーザーデータディレクトリ（macOS: ~/Library/Application Support/cindy-hermes、Linux: ~/.local/share/cindy-hermes、Windows: %APPDATA%\\cindy-hermes）に保存され、HERMES_HARNESS_DATA_DIR で上書きできます。シークレットは含まれません。',
      errors: {
        'invalid-mode': '実行モードが無効です。',
        'invalid-profile': 'プロファイル名は英字、数字、ドット、アンダースコア、ハイフンのみ使用できます。',
        'invalid-hermesPath': 'hermes のパスは絶対パスである必要があります。',
        'invalid-cindyProviderId': 'Cindy プロバイダー ID は英字、数字、ドット、アンダースコア、ハイフンのみ使用できます。',
        'invalid-syncScope': '同期スコープが無効です。',
        'invalid-sshProfile': 'SSH リモートプロファイル名は英字、数字、ドット、アンダースコア、ハイフンのみ使用できます。',
        'sync-preview-failed': '同期プレビューに失敗しました。',
        'invalid-sshHost': 'SSH ターゲットは user@host 形式で入力してください。',
        'invalid-sshCwd': 'リモート作業ディレクトリは / で始まる絶対パスである必要があります。',
        'invalid-sshPort': 'SSH ポートは 1–65535 の数字で入力してください。',
        'invalid-sshIdentityFile': 'SSH 秘密鍵は絶対パスまたは ~/ で始まるパスである必要があります。',
        'invalid-sshProxyJump': 'ProxyJump は user@host または user@host:port 形式で入力してください。',
        'invalid-sshHermesPath': 'リモート hermes のパスに使用できない文字が含まれています。',
        'invalid-sshExtraArgs': '追加 SSH 引数がホワイトリストにありません。-4/-6/-C/-q/-v と限定的な -o オプションのみ使用できます。',
        'invalid-baseUrl': 'API ベース URL は認証情報、クエリ、フラグメントを含まない有効な http/https ルート URL である必要があります。',
        'insecure-http-unconfirmed': '平文 HTTP の URL を保存するにはリスク確認のチェックが必要です。',
        'hermes-path-not-executable': '指定した hermes ファイルが存在しないか、実行権限がありません。',
        'hermes-path-not-runnable': '指定した hermes を実行できませんでした（hermes --version が失敗）。',
        'invalid-config': '設定が無効です。',
        'worker-failed': 'プラグインのバックグラウンドリクエストに失敗しました。',
        'hermes-update-in-progress': 'Hermes を更新中です。完了してから再試行してください。',
        'config-file-too-large': '設定ファイルが大きすぎます（上限 64 KB）。',
        'invalid-config-file': '設定ファイルの形式が無効か、不明な項目が含まれています。',
        'unsupported-config-version': 'この設定ファイルのバージョンはサポートされていません。',
      },
      models: function (n) { return n + ' 個のモデル'; },
    },
    ko: {
      intro: 'Hermes 실행 엔진이 실행되는 방식과 위치를 설정합니다. 저장된 설정은 새 작업과 다음 엔진 확인부터 적용됩니다.',
      identityPrefix: '현재 연결',
      setupTitle: '빠른 연결',
      setupHelp: '로컬 Hermes를 자동 감지하고 권장 설정을 채운 뒤 연결을 테스트합니다. Hermes 소스나 시스템 네트워크 설정은 변경하지 않습니다.',
      detectSetup: '로컬 Hermes 자동 감지',
      detectingSetup: '감지 중…',
      useRecommended: '권장 설정 사용 및 테스트',
      usingRecommended: '설정하고 테스트 중…',
      setupSummaryTitle: '권장 설정',
      setupReady: 'Hermes를 찾았습니다. 권장 설정을 사용할 수 있습니다.',
      setupMissing: '사용 가능한 Hermes 또는 profile을 찾지 못했습니다. 경로를 선택하거나 SSH/HTTP로 전환하세요.',
      setupFailed: '자동 감지 실패',
      localAdvanced: '고급 옵션(Hermes 경로, 동기화 범위, 미리보기)',
      saveAndTest: '저장 및 테스트',
      testingConfig: '연결 테스트 중…',
      testResultTitle: '연결 테스트',
      testPassed: '연결 테스트를 통과하고 저장했습니다.',
      testFailed: '연결 테스트에 실패하여 저장하지 않았습니다. 다음 항목을 확인하세요:',
      testRunFailed: '연결 테스트 요청 실패',
      maintenanceTitle: '원클릭 유지관리',
      maintenanceHelp: '자주 쓰는 연결 유지관리 작업입니다. 플러그인 상태와 설정만 갱신하며 Hermes 프로세스나 시스템 프록시는 변경하지 않습니다.',
      maintProbe: '환경 다시 감지',
      maintRefreshModels: '모델 목록 새로고침',
      maintPreviewSync: '동기화 미리보기',
      maintBackups: '백업 보기 / 복원',
      healthTitle: '연결 상태',
      healthHelp: 'Hermes, profile, Gateway, 모델 캐시, 공급자 동기화 및 업데이트 잠금 상태를 요약합니다. 새로고침은 설정을 변경하지 않습니다.',
      refreshHealth: '상태 새로고침',
      refreshingHealth: '새로고침 중…',
      healthHealthy: '정상',
      healthDegraded: '주의',
      healthBlocked: '사용 불가',
      healthUnknown: '알 수 없음',
      healthSummaryHealthy: '연결이 정상입니다. Hermes와 모델 캐시를 사용할 수 있습니다.',
      healthSummaryUpdate: 'Hermes가 업데이트 중입니다. 완료된 후 상태를 새로고침하세요.',
      healthSummaryHermesMissing: '사용 가능한 Hermes를 찾지 못했습니다. 설치 경로나 연결 방식을 확인하세요.',
      healthSummaryProfileMissing: 'Hermes profile을 찾지 못했습니다. 기존 profile을 선택하거나 먼저 생성하세요.',
      healthSummaryGatewayStopped: 'Hermes Gateway가 실행 중이 아닙니다. 시작한 후 다시 시도하세요.',
      healthSummaryModelCacheEmpty: '연결은 정상이지만 모델을 찾지 못했습니다. 모델 목록을 새로고침하거나 Hermes 공급자를 확인하세요.',
      healthSummaryModelCacheStale: '모델 캐시가 오래되었거나 마지막 새로고침이 실패했습니다. 모델 목록 새로고침을 시도하세요.',
      healthSummarySyncFailed: '최근 공급자 동기화에 실패했습니다. 공급자 설정을 확인하세요.',
      healthSummaryBlocked: '연결을 사용할 수 없습니다. 진단을 실행하거나 연결 설정을 확인하세요.',
      healthGateway: 'Gateway',
      healthProviderSync: '공급자 동기화',
      healthUpdateLock: '업데이트 잠금',
      healthLastSuccess: '마지막 성공',
      healthNextRefresh: '다음 자동 새로고침',
      healthLastError: '최근 오류',
      healthNone: '없음',
      healthStateDrift: '동기화 필요',
      healthStateSkipped: '건너뜀',
      healthSummaryProviderDrift: 'Hermes profile의 공급자 설정이 Cindy의 현재 공급자와 다릅니다. 지금 동기화를 클릭하세요.',
      healthSummaryStatusFailed: '상태 확인에 실패했습니다. 마지막 성공 정보를 유지하고 백오프로 자동 재시도합니다.',
      healthSyncNow: '공급자 지금 동기화',
      healthDriftBaseUrl: 'base_url',
      healthDriftModels: '모델 목록',
      healthDriftDefault: '기본 모델',
      healthNextRetry: '다음 재시도',
      healthFailures: '연속 실패',
      healthHistoryTitle: '상태 변경 기록',
      healthHistoryHelp: '최근 20회 상태 변경을 기록합니다(연속으로 동일한 상태는 중복 추가하지 않음). 마스킹된 요약만 저장하며 Token이나 profile 설정 내용은 포함하지 않습니다.',
      healthHistoryEmpty: '아직 상태 변경 기록이 없습니다.',
      healthHistoryLoadFailed: '상태 기록을 읽지 못했습니다',
      healthHistoryCleared: '상태 기록을 지웠습니다.',
      healthHistoryClearFailed: '상태 기록을 지우지 못했습니다',
      transferTitle: '설정 내보내기/가져오기(비밀 정보 없음)',
      transferHelp: '비밀이 아닌 연결 설정(profile, 경로, SSH, HTTP 주소, 동기화 범위 등)을 내보내거나 가져옵니다. API Token이나 비밀은 포함되지 않으며, 평문 HTTP를 가져온 경우 위험 확인을 다시 해야 합니다.',
      exportConfig: '설정 내보내기',
      exportingConfig: '내보내는 중…',
      exportConfigDone: '설정을 내보냈습니다(비밀 정보 없음).',
      exportConfigFailed: '설정 내보내기 실패',
      exportSupportBundle: '지원 번들 내보내기',
      exportingSupportBundle: '내보내는 중…',
      exportSupportBundleDone: '지원 번들을 내보냈습니다(마스킹됨, 비밀 정보 없음).',
      exportSupportBundleTruncated: '지원 번들을 내보냈습니다(256 KB 제한으로 일부 기록 생략).',
      exportSupportBundleFailed: '지원 번들 내보내기 실패',
      importPreview: '가져오기 미리보기',
      importPreviewing: '읽는 중…',
      importSelectFile: '먼저 설정 파일을 선택하세요.',
      importPreviewTitle: '가져오기 미리보기',
      importPreviewNoChanges: '설정이 현재와 동일합니다.',
      importPreviewChanges: '다음 필드 변경이 적용됩니다:',
      importApply: '폼에 적용(자동 저장 안 함)',
      importApplied: '폼에 채웠습니다. 확인 후 저장 또는 저장 및 테스트를 클릭하세요.',
      importPreviewFailed: '가져오기 미리보기 실패',
      importReadFailed: '설정 파일을 읽지 못했습니다.',
      importTokenRequired: 'HTTP 설정을 가져온 후 API Token을 다시 입력하세요.',
      importWarnings: {
        'hermes-path-cleared': '내보낸 hermes 경로가 이 시스템에서 유효하지 않아 지웠습니다. 다시 감지하거나 입력하세요.',
        'ssh-identity-cleared': '내보낸 SSH 개인 키 경로가 이 시스템에서 유효하지 않아 지웠습니다.',
        'hermes-path-unavailable': '가져온 hermes 경로가 이 컴퓨터에서 실행할 수 없습니다. 선택하거나 비워 두고 자동 감지하세요.',
        'ssh-identity-unavailable': '가져온 SSH 개인 키 파일이 이 컴퓨터에 없습니다. 확인하거나 비워 두세요.',
        'profile-config-missing': '가져온 profile이 이 컴퓨터에 없습니다. 먼저 만들거나 기존 profile을 선택하세요.',
        'insecure-http-confirmation-required': '가져온 주소가 평문 HTTP입니다. 저장 전에 폼에서 위험 확인을 체크하고 Token을 입력하세요.',
      },
      modeLabel: '실행 모드',
      modeLocal: '로컬(이 컴퓨터의 Hermes)',
      modeSsh: 'SSH(다른 노드의 Hermes)',
      modeHttp: 'HTTP API(LAN 또는 공개 주소)',
      baseUrlLabel: 'Hermes API 기본 URL',
      baseUrlPlaceholder: 'https://hermes.example.com',
      baseUrlHelp: 'Hermes API Server의 루트 URL입니다. 기본적으로 https://를 사용하세요. LAN에서는 http://도 가능하지만 평문 HTTP는 명시적인 위험 확인이 필요합니다.',
      insecureText: '이 주소는 평문 HTTP입니다. API 토큰이 암호화되지 않고 전송되어 도청 또는 변조될 수 있습니다. HTTPS를 강력히 권장합니다.',
      insecureLabel: '평문 HTTP가 API 토큰을 노출함을 이해하며 계속 사용합니다',
      insecureRequired: '먼저 평문 HTTP 위험 확인을 선택하거나 HTTPS로 전환하세요.',
      tokenLabel: 'API 토큰',
      tokenPlaceholder: 'API_SERVER_KEY',
      tokenHelp: 'Hermes의 API_SERVER_KEY에 해당합니다. 토큰은 Cindy 보안 저장소에만 저장되며 설정 파일이나 로그에 남지 않습니다.',
      tokenSaved: '토큰 저장됨',
      tokenNotSaved: '토큰 저장 안 됨',
      tokenRequired: 'HTTP API 모드에는 API 토큰이 필요합니다.',
      tokenSaveFailed: 'API 토큰을 저장하지 못했습니다.',
      profileLabel: 'Hermes 프로필',
      profileHelp: '로컬 모드의 프로필 이름(~/.hermes/profiles/<name>). 미설정 시 자동 감지합니다(cindy 우선, 없으면 default).',
      profileMissingHint: function (name) { return '프로필 "' + name + '"을(를) 찾을 수 없습니다(이름 변경 또는 삭제됨). 위 목록에서 기존 프로필을 선택하세요.'; },
      pathLabel: 'hermes 실행 파일 경로(선택)',
      pathHelp: '비워 두면 자동 검색합니다(~/.local/bin, Homebrew, PATH). 절대 경로를 입력하면 저장 전에 hermes --version으로 확인합니다.',
      providerLabel: 'Cindy 공급자 ID(base_url 동기화)',
      providerHelp: 'Cindy 로컬 공급자 목록에서 동기화할 공급자를 선택합니다. 시작, 새로고침, 주기적 확인 시 이 공급자의 baseUrl을 Hermes 프로필 base_url로 동기화합니다. API 키는 Hermes 프로필 자체의 .env를 사용합니다.',
      providerAuto: 'Hermes 프로필 공급자 자동 일치',
      providerMissing: '설정된 공급자 “{id}”이(가) Cindy 공급자 목록에 없습니다. 다른 공급자를 선택하거나 설정을 확인하세요.',
      providerListUnavailable: 'Cindy 공급자 목록을 읽지 못했습니다. 현재 설정값을 유지했습니다.',
      syncScopeLabel: '동기화 범위',
      syncScopeUrl: 'base_url만 동기화',
      syncScopeUrlModels: 'base_url + 모델 목록',
      syncScopeFull: 'base_url + 모델 목록 + 기본 모델',
      syncScopeHelp: 'Hermes 프로필에 기록할 범위를 제어합니다. URL만, URL과 모델 목록, 또는 기본 모델 보정까지 수행합니다. 남아 있는 모델의 기존 설정은 유지됩니다.',
      previewSync: '동기화 미리보기',
      previewing: '미리보기 중…',
      previewFailed: '동기화 미리보기 실패',
      previewNoChanges: '동기화할 변경 사항이 없습니다.',
      previewSkipped: '건너뜀: 동기화할 Cindy 사용자 지정 공급자가 설정되지 않았습니다.',
      previewChanged: '다음 동기화가 적용됩니다:',
      previewAdded: '추가',
      previewRemoved: '제거',
      previewKept: '유지',
      previewNoModelsWarning: 'Cindy 공급자에 사용 가능한 채팅 모델이 없어 모델 목록 동기화를 건너뛰었습니다.',
      hostLabel: 'SSH 대상',
      hostHelp: 'SSH 모드의 접속 대상(user@host 형식). 키 기반(비밀번호 없는) 로그인이 필요합니다.',
      cwdLabel: '원격 작업 디렉터리',
      cwdHelp: 'SSH 모드에서 Hermes에 전달할 세션 작업 디렉터리(절대 경로). 로컬 프로젝트 경로가 노드에 없기 때문에 지정합니다. 비워 두면 원격 기본 디렉터리를 사용합니다.',
      sshPortLabel: 'SSH 포트',
      sshPortHelp: '비워 두면 기본 포트(22) 또는 ~/.ssh/config를 사용합니다. 범위는 1–65535입니다.',
      sshIdentityLabel: 'SSH 개인 키 파일(선택)',
      sshIdentityHelp: '로컬 개인 키 경로. 절대 경로 또는 ~/로 시작하는 경로를 지원합니다. 비워 두면 ssh-agent 또는 기본 키를 사용합니다.',
      sshProxyJumpLabel: '점프 호스트 / ProxyJump(선택)',
      sshProxyJumpHelp: 'user@host 또는 user@host:port 형식으로 ssh -J에 전달합니다. 필요 없으면 비워 두세요.',
      sshHermesPathLabel: '원격 hermes 명령 경로(선택)',
      sshHermesPathHelp: '원격 노드의 hermes 경로 또는 명령 이름입니다. 비워 두면 hermes를 사용합니다.',
      sshExtraArgsLabel: '추가 SSH 인수(선택, 허용 목록)',
      sshExtraArgsHelp: '-4, -6, -C, -q, -v 또는 -o ConnectTimeout=10 같은 제한된 안전 인수만 허용됩니다. 임의 명령이나 ProxyCommand는 거부됩니다.',
      profileDefault: 'Hermes 기본 프로필',
      sshProfileLabel: 'SSH 원격 프로필',
      sshProfileDefault: '원격 기본 프로필 사용',
      sshProfileHelp: '원격 노드의 Hermes 프로필입니다. 비워 두면 원격 기본 설정을 사용합니다.',
      probeEnvironment: '환경 확인',
      probing: '확인 중…',
      probeFailed: '환경 확인 실패',
      probeResultTitle: '환경 확인 결과',
      probeRemoteWorkspace: '원격 작업 공간',
      probeSupported: '지원',
      probeUnsupported: '지원 안 함',
      probeCheckBaseUrl: 'API 기본 URL',
      probeCheckToken: 'API 토큰',
      probeCheckSecurity: '보안 확인',
      probeCheckHome: '원격 HOME',
      probeCheckHermes: 'Hermes 버전',
      probeCheckProfiles: '사용 가능한 프로필',
      probeCheckAcp: 'ACP 확인',
      probeCheckHealth: 'HTTP 상태 확인',
      probeCheckCapabilities: 'HTTP 기능 엔드포인트',
      probeCheckModels: '모델 카탈로그',
      diagnosticsButton: '진단 실행',
      diagnosing: '진단 중…',
      diagnosticsFailed: '진단 실패',
      diagnosticsTitle: '진단 결과',
      copyReport: '진단 보고서 복사',
      saveReport: '진단 보고서 저장',
      reportSaved: '민감 정보를 제거한 진단 보고서 다운로드를 시작했습니다.',
      reportSaveFailed: '진단 보고서를 저장하지 못했습니다.',
      reportCopied: '민감 정보를 제거한 진단 보고서를 복사했습니다.',
      reportCopyFailed: '복사하지 못했습니다. 보고서를 직접 선택하세요.',
      probeCheckProfileConfig: '프로필 설정',
      probeCheckCindyProvider: 'Cindy 공급자 설정',
      probeCheckSync: '공급자 동기화',
      probeCheckModelDiscovery: '모델 검색',
      probeCheckMcp: 'MCP 정책',
      save: '저장',
      saving: '저장 중…',
      refresh: '다시 확인',
      refreshing: '확인 중…',
      saved: '저장되었습니다.',
      refreshed: '다시 확인했습니다.',
      unavailable: '플러그인 백그라운드가 응답하지 않습니다. 플러그인이 활성화되어 있는지 확인한 후 다시 시도하세요.',
      timeout: '작업 시간이 초과되었습니다. 다시 시도하세요.',
      loadFailed: '현재 설정을 읽지 못했습니다.',
      ready: '엔진 사용 가능',
      notReady: '엔진 사용 불가',
      checking: '확인 중…',
      modelSettingsTitle: '모델 및 계정',
      modelSettingsHelp: '모델, 사용량, 표시 이름은 Hermes 프로필 자체 설정에서 가져옵니다. 모델 목록은 Cindy의 모델 공급자 설정에서 관리됩니다.',
      openModels: '모델 공급자 설정 열기',
      openModelsFallback: '직접 열기: 설정 → 모델 공급자 → Hermes.',
      syncNever: 'Cindy 공급자 설정 동기화: 아직 확인하지 않음.',
      syncOk: 'Cindy 공급자 설정 동기화 정상',
      syncFailed: 'Cindy 공급자 설정 동기화 실패',
      modelCacheLabel: '모델 캐시',
      modelCacheNone: '모델 캐시: 아직 캐시된 모델이 없습니다.',
      modelCacheUpdated: '업데이트',
      modelCacheFresh: '최신',
      modelCacheStale: '새로고침 대기',
      modelCacheFailed: '마지막 새로고침 실패',
      modelCacheSourceLocal: '로컬',
      modelCacheSourceSsh: 'SSH',
      modelCacheSourceHttp: 'HTTP API',
      syncNow: '지금 동기화',
      syncing: '동기화 중…',
      syncNowDone: '동기화 완료',
      syncNowFailed: '동기화 실패',
      syncHistoryTitle: '동기화 기록',
      syncHistoryHelp: '최근 20개 Cindy 공급자 동기화 기록입니다. 연속된 동일한 변경 없음 결과는 합쳐서 표시합니다. 키나 설정 내용은 저장하지 않습니다.',
      syncHistoryRepeated: function (count, since) { return '연속 ' + count + '회 (' + since + '부터)'; },
      syncHistoryEmpty: '동기화 기록이 없습니다.',
      clearHistory: '기록 지우기',
      historyCleared: '동기화 기록을 지웠습니다.',
      historyClearFailed: '동기화 기록을 지우지 못했습니다.',
      historyLoadFailed: '동기화 기록을 읽지 못했습니다.',
      backupTitle: '설정 백업',
      backupHelp: '동기화가 Hermes 프로필의 config.yaml을 수정하기 전에 최근 10개 백업을 자동 보관하며, 복원 전에도 현재 설정을 백업합니다.',
      backupsEmpty: '설정 백업이 없습니다.',
      previewDiff: '차이 미리보기',
      previewingDiff: '차이 읽는 중…',
      previewDiffFailed: '백업 차이 미리보기 실패',
      backupPreviewUnchanged: '백업이 현재 설정과 동일합니다.',
      backupPreviewLineEndingsOnly: '줄바꿈만 다르고 내용은 동일합니다.',
      backupPreviewTruncated: '백업 또는 현재 설정의 줄 수가 많아 처음 500줄만 비교했습니다.',
      backupPreviewPreviewTruncated: '차이가 많아 처음 80줄만 표시합니다.',
      backupPreviewStats: function (added, removed, unchanged) { return '변경: +' + added + '줄 · -' + removed + '줄 · 변경 없음 ' + unchanged + '줄'; },
      backupsLoad: '백업 목록 새로고침',
      backupsLoadFailed: '설정 백업을 읽지 못했습니다.',
      restore: '복원',
      restoreConfirm: '복원 확인',
      restoring: '복원 중…',
      restoreDone: '백업을 복원했습니다.',
      restoreFailed: '백업을 복원하지 못했습니다.',
      historyNoChange: '변경 없음',
      historyChanged: '변경됨',
      refreshModels: '모델 목록 새로고침',
      refreshingModels: '모델 목록 새로고침 중…',
      refreshModelsDone: '모델 목록을 새로고침했습니다.',
      refreshModelsFailed: '모델 목록을 새로고침하지 못했습니다.',
      viewReport: '보고서 보기',
      hideReport: '보고서 숨기기',
      diagnosticsSuggestionsTitle: '수정 제안',
      diagnosticsHistoryTitle: '진단 기록',
      diagnosticsHistoryHelp: '최근 10회의 마스킹된 진단 기록입니다. 요약을 확인하고 여기서 기록을 지울 수 있습니다.',
      diagnosticsHistoryEmpty: '진단 기록이 없습니다.',
      clearDiagnosticsHistory: '진단 기록 지우기',
      diagnosticsHistoryCleared: '진단 기록을 지웠습니다.',
      diagnosticsHistoryClearFailed: '진단 기록을 지우지 못했습니다.',
      diagnosticsHistoryLoadFailed: '진단 기록을 읽지 못했습니다.',
      diagnosticsHistoryIssues: function (n) { return n + '개 실패'; },
      diagnosticsHistorySuggestions: function (n) { return n + '개 제안'; },
      diagnosticsRelatedSync: '연결된 동기화',
      retryableHint: '재시도 가능',
      suggestions: {
        'http-url': '유효한 HTTPS URL(또는 확인된 평문 HTTP URL)을 입력하세요.',
        'http-https': 'https:// 사용을 권장합니다. LAN에서 평문 HTTP가 필요하면 위험 확인을 선택한 뒤 다시 저장하세요.',
        'http-token': '설정 페이지에서 Hermes API Token을 입력하고 저장하세요.',
        'http-auth': 'Token이 거부되었습니다. 유효한 API_SERVER_KEY를 다시 생성해 저장하세요.',
        'http-reachability': 'Hermes API Server가 실행 중이고 접근 가능하며 프록시나 방화벽에 막히지 않았는지 확인하세요.',
        'profile-missing': '기존 Hermes profile을 선택하거나 먼저 해당 profile의 config.yaml을 생성하세요.',
        'hermes-missing': 'Hermes를 설치하거나 설정 페이지에서 실행 가능한 hermes 경로를 입력하세요.',
        'acp-check': 'hermes acp --check로 의존성을 확인하고 필요하면 Hermes를 다시 설치하세요.',
        'hermes-update': 'Hermes가 업데이트 중입니다. 완료된 후 다시 확인하세요.',
        'ssh-target': 'SSH 대상 형식, 호스트 접근성, 로그인 권한을 확인하세요.',
        'ssh-home': 'SSH 로그인 권한과 원격 $HOME 환경을 확인하세요.',
        'ssh-profile': '원격에 존재하는 profile을 선택하세요.',
        'ssh-hermes-path': '원격에서 실행 가능한 hermes 경로(예: /opt/hermes/bin/hermes)를 입력하세요.',
        'cindy-provider': 'Cindy 모델 공급자 설정을 열어 유효한 baseUrl 공급자가 있는지 확인한 뒤 다시 선택하세요.',
        'config-fix': 'Hermes profile 설정이 존재하고 읽기/쓰기가 가능한지 확인하고 필요하면 백업으로 복원하세요.',
        'model-discovery': 'Hermes 공급자에 채팅 모델이 설정되어 있는지 확인하고 모델 목록을 새로고침하거나 다시 확인하세요.',
        'slow-hermes-startup': 'Hermes CLI 시작이 느립니다. 디스크나 백신 부하를 확인하고 가능하면 웜 캐시 또는 가벼운 profile을 사용하세요.',
        'network-tls-proxy': '네트워크, TLS, 프록시 또는 타임아웃 문제가 감지되었습니다. 연결성, 프록시 우회 규칙, TLS 안정성을 확인하세요.',
        'cindy-provider-unconfigured': 'Cindy 사용자 지정 공급자가 설정되지 않아 공급자 동기화를 건너뛰었습니다. Hermes가 모델을 직접 관리하면 정상입니다.',
        'model-cache-stale': '모델 캐시가 오래되었거나 마지막 새로고침이 실패했습니다. 유지관리 작업에서 모델 목록을 새로고침하세요.',
        'provider-drift': 'Hermes profile 공급자 설정이 Cindy의 현재 공급자와 다릅니다. 지금 동기화를 클릭하세요.',
        'recurring-health-failure': '최근 상태 확인에서 차단 상태가 반복되었습니다. 기록을 확인해 반복 원인을 해결한 뒤 다시 시도하세요.',
        'config-import-fix': '설정 파일의 형식, 버전, 크기를 확인한 후 다시 가져오세요.',
        'fix-config': '설정 값 형식을 확인한 뒤 다시 저장하세요.',
        'generic-check': '실패한 검사 항목을 수정한 뒤 진단을 다시 실행하세요.'
      },
      foot: '설정은 사용자 데이터 디렉터리(macOS: ~/Library/Application Support/cindy-hermes, Linux: ~/.local/share/cindy-hermes, Windows: %APPDATA%\\cindy-hermes)에 저장되며 HERMES_HARNESS_DATA_DIR로 재정의할 수 있습니다. 비밀 정보는 포함되지 않습니다.',
      errors: {
        'invalid-mode': '실행 모드가 올바르지 않습니다.',
        'invalid-profile': '프로필 이름은 영문자, 숫자, 점, 밑줄, 하이픈만 사용할 수 있습니다.',
        'invalid-hermesPath': 'hermes 경로는 절대 경로여야 합니다.',
        'invalid-cindyProviderId': 'Cindy 공급자 ID는 영문자, 숫자, 점, 밑줄, 하이픈만 사용할 수 있습니다.',
        'invalid-syncScope': '동기화 범위가 올바르지 않습니다.',
        'invalid-sshProfile': 'SSH 원격 프로필 이름은 영문자, 숫자, 점, 밑줄, 하이픈만 사용할 수 있습니다.',
        'sync-preview-failed': '동기화 미리보기 실패.',
        'invalid-sshHost': 'SSH 대상은 user@host 형식이어야 합니다.',
        'invalid-sshCwd': '원격 작업 디렉터리는 /로 시작하는 절대 경로여야 합니다.',
        'invalid-sshPort': 'SSH 포트는 1–65535 사이의 숫자여야 합니다.',
        'invalid-sshIdentityFile': 'SSH 개인 키는 절대 경로이거나 ~/로 시작해야 합니다.',
        'invalid-sshProxyJump': 'ProxyJump는 user@host 또는 user@host:port 형식이어야 합니다.',
        'invalid-sshHermesPath': '원격 hermes 경로에 지원되지 않는 문자가 있습니다.',
        'invalid-sshExtraArgs': '추가 SSH 인수가 허용 목록에 없습니다. -4/-6/-C/-q/-v 및 제한된 -o 옵션만 사용할 수 있습니다.',
        'invalid-baseUrl': 'API 기본 URL은 자격 증명, 쿼리, 조각 없이 유효한 http/https 루트 URL이어야 합니다.',
        'insecure-http-unconfirmed': '평문 HTTP URL을 저장하려면 위험 확인을 선택해야 합니다.',
        'hermes-path-not-executable': '지정한 hermes 파일이 없거나 실행 권한이 없습니다.',
        'hermes-path-not-runnable': '지정한 hermes를 실행할 수 없습니다(hermes --version 실패).',
        'invalid-config': '설정 내용이 올바르지 않습니다.',
        'worker-failed': '플러그인 백그라운드 요청에 실패했습니다.',
        'hermes-update-in-progress': 'Hermes가 업데이트 중입니다. 완료된 후 다시 시도하세요.',
        'config-file-too-large': '설정 파일이 너무 큽니다(최대 64 KB).',
        'invalid-config-file': '설정 파일 형식이 잘못되었거나 알 수 없는 필드가 있습니다.',
        'unsupported-config-version': '지원하지 않는 설정 파일 버전입니다.',
      },
      models: function (n) { return n + '개 모델'; },
    },
  };
  var t = STR[lang] || STR.en;

  function applyText() {
    document.documentElement.lang = lang;
    $('title').textContent = 'Hermes Harness';
    $('intro').textContent = t.intro;
    $('setup-title').textContent = t.setupTitle;
    $('setup-help').textContent = t.setupHelp;
    $('detect-setup-btn').textContent = t.detectSetup;
    $('use-recommended-btn').textContent = t.useRecommended;
    $('local-advanced-summary').textContent = t.localAdvanced;
    $('save-test-btn').textContent = t.saveAndTest;
    $('maintenance-title').textContent = t.maintenanceTitle;
    $('maintenance-help').textContent = t.maintenanceHelp;
    $('maint-probe-btn').textContent = t.maintProbe;
    $('maint-refresh-models-btn').textContent = t.maintRefreshModels;
    $('maint-preview-sync-btn').textContent = t.maintPreviewSync;
    $('maint-backups-btn').textContent = t.maintBackups;
    $('health-title').textContent = t.healthTitle;
    $('health-help').textContent = t.healthHelp;
    $('refresh-health-btn').textContent = t.refreshHealth;
    $('health-sync-btn').textContent = t.healthSyncNow;
    $('health-refresh-models-btn').textContent = t.refreshModels;
    $('health-detect-setup-btn').textContent = t.detectSetup;
    $('health-diagnostics-btn').textContent = t.diagnosticsButton;
    $('health-history-title').textContent = t.healthHistoryTitle;
    $('health-history-help').textContent = t.healthHistoryHelp;
    $('clear-health-history-btn').textContent = t.clearHistory;
    $('transfer-title').textContent = t.transferTitle;
    $('transfer-help').textContent = t.transferHelp;
    $('export-config-btn').textContent = t.exportConfig;
    $('export-support-bundle-btn').textContent = t.exportSupportBundle;
    $('import-preview-btn').textContent = t.importPreview;
    $('import-apply-btn').textContent = t.importApply;
    $('mode-label').textContent = t.modeLabel;
    $('mode').options[0].textContent = t.modeLocal;
    $('mode').options[1].textContent = t.modeSsh;
    $('mode').options[2].textContent = t.modeHttp;
    $('base-url-label').textContent = t.baseUrlLabel;
    $('base-url').placeholder = t.baseUrlPlaceholder;
    $('base-url-help').textContent = t.baseUrlHelp;
    $('insecure-text').textContent = t.insecureText;
    $('insecure-label').textContent = t.insecureLabel;
    $('token-label').textContent = t.tokenLabel;
    $('api-token').placeholder = t.tokenPlaceholder;
    $('token-help').textContent = t.tokenHelp;
    $('profile-label').textContent = t.profileLabel;
    $('profile-help').textContent = t.profileHelp;
    $('path-label').textContent = t.pathLabel;
    $('path-help').textContent = t.pathHelp;
    $('provider-label').textContent = t.providerLabel;
    $('provider-help').textContent = t.providerHelp;
    $('sync-scope-label').textContent = t.syncScopeLabel;
    $('sync-scope').options[0].textContent = t.syncScopeUrl;
    $('sync-scope').options[1].textContent = t.syncScopeUrlModels;
    $('sync-scope').options[2].textContent = t.syncScopeFull;
    $('sync-scope-help').textContent = t.syncScopeHelp;
    $('sync-preview-btn').textContent = t.previewSync;
    $('host-label').textContent = t.hostLabel;
    $('host-help').textContent = t.hostHelp;
    $('cwd-label').textContent = t.cwdLabel;
    $('cwd-help').textContent = t.cwdHelp;
    $('ssh-port-label').textContent = t.sshPortLabel;
    $('ssh-port-help').textContent = t.sshPortHelp;
    $('ssh-identity-label').textContent = t.sshIdentityLabel;
    $('ssh-identity-help').textContent = t.sshIdentityHelp;
    $('ssh-proxy-jump-label').textContent = t.sshProxyJumpLabel;
    $('ssh-proxy-jump-help').textContent = t.sshProxyJumpHelp;
    $('ssh-hermes-path-label').textContent = t.sshHermesPathLabel;
    $('ssh-hermes-path-help').textContent = t.sshHermesPathHelp;
    $('ssh-extra-args-label').textContent = t.sshExtraArgsLabel;
    $('ssh-extra-args-help').textContent = t.sshExtraArgsHelp;
    $('ssh-profile-label').textContent = t.sshProfileLabel;
    $('ssh-profile-help').textContent = t.sshProfileHelp;
    $('probe-btn').textContent = t.probeEnvironment;
    $('sync-now-btn').textContent = t.syncNow;
    $('sync-history-title').textContent = t.syncHistoryTitle;
    $('sync-history-help').textContent = t.syncHistoryHelp;
    $('clear-history-btn').textContent = t.clearHistory;
    $('backup-title').textContent = t.backupTitle;
    $('backup-help').textContent = t.backupHelp;
    $('load-backups-btn').textContent = t.backupsLoad;
    $('diagnostics-btn').textContent = t.diagnosticsButton;
    $('diagnostics-history-title').textContent = t.diagnosticsHistoryTitle;
    $('diagnostics-history-help').textContent = t.diagnosticsHistoryHelp;
    $('clear-diagnostics-history-btn').textContent = t.clearDiagnosticsHistory;
    $('copy-report-btn').textContent = t.copyReport;
    $('save-report-btn').textContent = t.saveReport;
    fillProviderSelect($('cindy-provider').value || '');
    fillProfileSelect($('profile').value || 'cindy');
    fillSshProfileSelect($('ssh-profile').value || '');
    $('save').textContent = t.save;
    $('refresh').textContent = t.refresh;
    $('models-title').textContent = t.modelSettingsTitle;
    $('models-help').textContent = t.modelSettingsHelp;
    $('refresh-models-btn').textContent = t.refreshModels;
    $('open-models').textContent = t.openModels;
    $('foot').textContent = t.foot;
    $('status-badge').textContent = '—';
    $('sync-status').textContent = t.syncNever;
    updateTokenStatus();
  }

  function setMessage(text, tone) {
    var el = $('message');
    el.textContent = text || '';
    el.hidden = !text;
    if (tone) el.setAttribute('data-tone', tone); else el.removeAttribute('data-tone');
  }

  function errorText(code) {
    return t.errors[code] || code || 'Error';
  }

  function request(type, payload, timeoutMs) {
    return new Promise(function (resolve, reject) {
      if (!channel) { reject(new Error('broadcast-unavailable')); return; }
      var reqId = 'r' + (++seq) + '-' + Date.now();
      var timer = setTimeout(function () {
        delete pending[reqId];
        reject(new Error('timeout'));
      }, timeoutMs || 15000);
      pending[reqId] = { resolve: resolve, reject: reject, timer: timer };
      channel.postMessage(Object.assign({ type: type, reqId: reqId }, payload || {}));
    });
  }

  if (channel) {
    channel.onmessage = function (event) {
      var msg = event && event.data;
      if (!msg || typeof msg.reqId !== 'string') return;
      var waiter = pending[msg.reqId];
      if (!waiter) return;
      delete pending[msg.reqId];
      clearTimeout(waiter.timer);
      waiter.resolve(msg);
    };
  }

  function updateInsecureWarning() {
    var plain = $('mode').value === 'http' && /^http:\/\//i.test($('base-url').value.trim());
    $('insecure-warning').hidden = !plain;
    if (!plain) $('allow-insecure').checked = false;
  }

  function updateModeFields() {
    var mode = $('mode').value;
    $('local-section').hidden = mode !== 'local';
    $('ssh-section').hidden = mode !== 'ssh';
    $('http-section').hidden = mode !== 'http';
    updateInsecureWarning();
  }

  function updateTokenStatus() {
    var el = $('token-status');
    if (!el) return;
    el.textContent = tokenSaved
      ? t.tokenSaved + (tokenTail ? ' (' + tokenTail + ')' : '')
      : t.tokenNotSaved;
  }

  async function refreshTokenStatus() {
    try {
      var res = await fetch('/secrets');
      if (!res.ok) return;
      var data = await res.json();
      var list = Array.isArray(data) ? data : (data && Array.isArray(data.secrets) ? data.secrets : []);
      var item = list.find(function (x) { return x && x.key === 'hermes_api_token'; });
      tokenSaved = !!(item && item.saved);
      tokenTail = (item && typeof item.tail === 'string') ? item.tail : '';
      updateTokenStatus();
    } catch (e) { /* keep previous state */ }
  }

  function setSelectOptions(select, entries, selected) {
    if (!select) return;
    var value = selected === undefined || selected === null ? '' : String(selected);
    var seen = {};
    select.innerHTML = '';
    for (var i = 0; i < entries.length; i++) {
      var entry = entries[i] || {};
      var id = String(entry.id === undefined ? '' : entry.id);
      if (seen[id]) continue;
      seen[id] = true;
      var opt = document.createElement('option');
      opt.value = id;
      opt.textContent = entry.label || id || t.profileDefault;
      select.appendChild(opt);
    }
    if (!seen[value]) {
      var extra = document.createElement('option');
      extra.value = value;
      extra.textContent = value === '' ? t.sshProfileDefault : (value === 'default' ? t.profileDefault : value);
      select.appendChild(extra);
    }
    select.value = value;
  }

  var SCRATCH_PROFILE_RE = /^cindy-remote-[a-f0-9]{12,32}$/;

  function fillProfileSelect(selected) {
    var current = selected !== undefined ? selected : ($('profile').value || 'cindy');
    var entries = [{ id: 'default', label: t.profileDefault }];
    var found = false;
    for (var i = 0; i < localProfileCache.length; i++) {
      var item = localProfileCache[i];
      if (!item || !item.id || SCRATCH_PROFILE_RE.test(item.id)) continue;
      if (item.id === current && item.exists !== false) found = true;
      if (item.id === 'default') continue;
      entries.push({ id: item.id, label: item.id });
    }
    setSelectOptions($('profile'), entries, current || 'cindy');
    var help = $('profile-help');
    if (help) {
      var missing = localProfileCache.length > 0 && current && !found;
      help.textContent = missing ? (t.profileHelp + ' ' + t.profileMissingHint(current)) : t.profileHelp;
      if (missing) help.setAttribute('data-tone', 'warning'); else help.removeAttribute('data-tone');
    }
  }

  function fillSshProfileSelect(selected) {
    var raw = selected !== undefined ? selected : ($('ssh-profile').value || '');
    var current = raw === 'default' ? '' : raw;
    var entries = [{ id: '', label: t.sshProfileDefault }];
    var found = !current;
    for (var i = 0; i < sshProfileCache.length; i++) {
      var name = sshProfileCache[i];
      if (!name || name === 'default' || SCRATCH_PROFILE_RE.test(name)) continue;
      if (name === current) found = true;
      entries.push({ id: name, label: name });
    }
    setSelectOptions($('ssh-profile'), entries, current);
    var help = $('ssh-profile-help');
    if (help) {
      var missing = sshProfileCache.length > 0 && current && !found;
      help.textContent = missing ? (t.sshProfileHelp + ' ' + t.profileMissingHint(current)) : t.sshProfileHelp;
      if (missing) help.setAttribute('data-tone', 'warning'); else help.removeAttribute('data-tone');
    }
  }

  function showProviderHint(text, tone) {
    var el = $('provider-hint');
    if (!el) return;
    el.textContent = text || '';
    el.hidden = !text;
    if (tone) el.setAttribute('data-tone', tone); else el.removeAttribute('data-tone');
  }

  function fillProviderSelect(selected) {
    var current = selected !== undefined ? selected : ($('cindy-provider').value || '');
    current = (current === undefined || current === null) ? '' : String(current);
    var autoLabel = t.providerAuto;
    if (localProviderAuto.autoProviderId) autoLabel += ' (' + localProviderAuto.autoProviderId + ')';
    var entries = [{ id: '', label: autoLabel }];
    var found = current === '';
    for (var i = 0; i < localProviderCache.length; i++) {
      var p = localProviderCache[i] || {};
      var id = String(p.id || '');
      if (!id) continue;
      var parts = [];
      if (p.name && p.name !== id) parts.push(p.name + ' (' + id + ')');
      else parts.push(id);
      if (p.baseUrl) parts.push(p.baseUrl);
      if (typeof p.modelCount === 'number' && p.modelCount > 0) parts.push(t.models(p.modelCount));
      entries.push({ id: id, label: parts.join(' · ') });
      if (id === current) found = true;
    }
    if (current && !found) entries.push({ id: current, label: current });
    setSelectOptions($('cindy-provider'), entries, current);
    if (localProviderLoaded && localProviderLoadError) {
      showProviderHint(t.providerListUnavailable, 'error');
    } else if (localProviderLoaded && current && !found) {
      showProviderHint(t.providerMissing.replace('{id}', current), 'warning');
    } else {
      showProviderHint('', '');
    }
  }

  async function loadProviders(selected, profileSelected) {
    var current = selected !== undefined ? selected : ($('cindy-provider').value || '');
    current = (current === undefined || current === null) ? '' : String(current);
    var profile = profileSelected !== undefined ? String(profileSelected || '') : ($('profile').value.trim() || 'cindy');
    localProviderLoadError = '';
    try {
      var res = await request('provider-list', { profile: profile }, 8000);
      if (res.ok && res.result && res.result.ok && Array.isArray(res.result.providers)) {
        localProviderCache = res.result.providers;
        localProviderAuto = {
          autoProviderId: res.result.autoProviderId || '',
          autoSource: res.result.autoSource || '',
          hermesProvider: res.result.hermesProvider || '',
        };
      } else {
        localProviderLoadError = (res.result && res.result.error) || res.error || 'worker-failed';
      }
    } catch (e) { localProviderLoadError = 'timeout'; }
    localProviderLoaded = true;
    fillProviderSelect(current);
  }

  async function loadProfiles(selected) {
    var current = selected !== undefined ? selected : ($('profile').value || 'cindy');
    try {
      var res = await request('profile-list', {}, 8000);
      if (res.ok && res.result && res.result.ok && Array.isArray(res.result.profiles)) {
        localProfileCache = res.result.profiles;
      }
    } catch (e) { /* keep fallback options */ }
    fillProfileSelect(current);
  }

  function fillForm(cfg) {
    $('mode').value = (cfg.mode === 'ssh' || cfg.mode === 'http') ? cfg.mode : 'local';
    fillProfileSelect(cfg.profile || 'cindy');
    $('hermes-path').value = cfg.hermesPath || '';
    fillProviderSelect(cfg.cindyProviderId === undefined || cfg.cindyProviderId === null ? '' : String(cfg.cindyProviderId));
    $('sync-scope').value = cfg.syncScope || 'url';
    $('ssh-host').value = cfg.sshHost || '';
    $('ssh-cwd').value = cfg.sshCwd || '';
    $('ssh-port').value = cfg.sshPort || '';
    $('ssh-identity').value = cfg.sshIdentityFile || '';
    $('ssh-proxy-jump').value = cfg.sshProxyJump || '';
    $('ssh-hermes-path').value = cfg.sshHermesPath || '';
    $('ssh-extra-args').value = cfg.sshExtraArgs || '';
    fillSshProfileSelect(cfg.sshProfile || '');
    $('base-url').value = cfg.baseUrl || '';
    $('allow-insecure').checked = cfg.allowInsecureHttp === true;
    updateModeFields();
  }

  function collectForm() {
    var mode = $('mode').value;
    var baseUrl = $('base-url').value.trim();
    var plainHttp = mode === 'http' && /^http:\/\//i.test(baseUrl);
    return {
      mode: (mode === 'ssh' || mode === 'http') ? mode : 'local',
      profile: $('profile').value.trim(),
      hermesPath: $('hermes-path').value.trim(),
      sshHost: $('ssh-host').value.trim(),
      sshCwd: $('ssh-cwd').value.trim(),
      sshPort: $('ssh-port').value.trim(),
      sshIdentityFile: $('ssh-identity').value.trim(),
      sshProxyJump: $('ssh-proxy-jump').value.trim(),
      sshHermesPath: $('ssh-hermes-path').value.trim(),
      sshExtraArgs: $('ssh-extra-args').value.trim(),
      sshProfile: $('ssh-profile').value || '',
      baseUrl,
      allowInsecureHttp: plainHttp ? $('allow-insecure').checked : false,
      cindyProviderId: $('cindy-provider').value.trim(),
      syncScope: $('sync-scope').value || 'url',
    };
  }

  function showSync(sync) {
    var el = $('sync-status');
    if (!el) return;
    if (!sync) { el.textContent = t.syncNever; el.removeAttribute('data-tone'); return; }
    var parts = [sync.ok ? t.syncOk : t.syncFailed];
    if (sync.providerId) parts.push(sync.providerId);
    if (sync.baseUrl) parts.push(sync.baseUrl);
    if (!sync.ok && sync.error) parts.push(sync.error);
    el.textContent = parts.join(' · ');
    el.setAttribute('data-tone', sync.ok ? 'success' : 'error');
  }

  function renderModelCache(cache) {
    var el = $('model-cache-status');
    if (!el) return;
    if (!cache || cache.ok === false) {
      el.textContent = t.modelCacheLabel + ': ' + (cache && cache.error ? errorText(cache.error) : t.unavailable);
      el.setAttribute('data-tone', 'error');
      return;
    }
    if (!cache.hasCache || !cache.modelCount) {
      var empty = t.modelCacheNone;
      if (cache.lastError) empty += ' · ' + t.modelCacheFailed + ' (' + cache.lastError + ')';
      el.textContent = empty;
      if (cache.lastError) el.setAttribute('data-tone', 'warning');
      else el.removeAttribute('data-tone');
      return;
    }
    var sourceKeys = { local: t.modelCacheSourceLocal, ssh: t.modelCacheSourceSsh, http: t.modelCacheSourceHttp };
    var parts = [
      t.modelCacheLabel + ': ' + (sourceKeys[cache.source] || cache.source || 'local'),
      t.models(cache.modelCount),
    ];
    if (cache.updatedAt) parts.push(t.modelCacheUpdated + ' ' + new Date(cache.updatedAt).toLocaleString());
    parts.push(cache.fresh ? t.modelCacheFresh : t.modelCacheStale);
    if (cache.lastError) parts.push(t.modelCacheFailed + ': ' + cache.lastError);
    el.textContent = parts.join(' · ');
    if (cache.fresh) el.setAttribute('data-tone', 'success');
    else if (cache.lastError) el.setAttribute('data-tone', 'warning');
    else el.removeAttribute('data-tone');
  }

  function renderModelList(models) {
    var el = $('model-list');
    if (!el) return;
    var list = Array.isArray(models) ? models : [];
    if (!list.length) { el.hidden = true; el.textContent = ''; return; }
    var lines = [];
    for (var i = 0; i < list.length; i++) {
      var m = list[i] || {};
      var line = m.name || m.id || '';
      if (m.description) line += ' · ' + m.description;
      if (Array.isArray(m.efforts) && m.efforts.length) line += ' [' + m.efforts.join(', ') + ']';
      if (line) lines.push(line);
    }
    el.hidden = false;
    el.textContent = lines.join('\n');
  }

  async function loadModelCacheStatus() {
    try {
      var res = await request('model-cache-status', { config: collectForm() }, 10000);
      if (res && res.ok) renderModelCache(res.result);
      else renderModelCache({ ok: false, error: (res && res.error) || 'unavailable' });
    } catch (e) {
      renderModelCache({ ok: false, error: (e && e.message === 'timeout') ? 'timeout' : 'unavailable' });
    }
  }

  function renderSyncHistory(entries) {
    var el = $('sync-history');
    if (!el) return;
    var list = Array.isArray(entries) ? entries : [];
    if (!list.length) {
      el.textContent = t.syncHistoryEmpty;
      return;
    }
    var lines = [];
    for (var i = 0; i < list.length; i++) {
      var e = list[i] || {};
      var when = e.at ? new Date(e.at).toLocaleString() : '';
      var parts = [when, e.ok ? t.syncOk : t.syncFailed];
      if (e.providerId) parts.push(e.providerId);
      if (e.scope) parts.push(e.scope);
      parts.push(e.changed ? t.historyChanged : t.historyNoChange);
      if (e.changesCount) parts.push(e.changesCount);
      var repeat = Number.isFinite(Number(e.repeatCount)) && Number(e.repeatCount) > 1 ? Math.floor(Number(e.repeatCount)) : 1;
      if (repeat > 1) {
        var since = e.firstAt ? new Date(e.firstAt).toLocaleString() : '';
        parts.push(t.syncHistoryRepeated(repeat, since));
      }
      if (!e.ok && e.error) parts.push(e.error);
      lines.push(parts.filter(function (x) { return x !== '' && x !== undefined && x !== null; }).join(' · '));
    }
    el.textContent = lines.join('\n');
  }

  async function loadSyncHistory() {
    try {
      var res = await request('sync-history', {}, 10000);
      if (res.ok && res.result && res.result.ok) renderSyncHistory(res.result.entries);
      else renderSyncHistory([]);
      if (!res.ok || (res.result && res.result.ok === false)) {
        $('sync-history').textContent = t.historyLoadFailed + (res.error ? ': ' + errorText(res.error) : '');
      }
    } catch (e) {
      $('sync-history').textContent = t.historyLoadFailed;
    }
  }

  function renderBackups(result) {
    var container = $('backup-list');
    if (!container) return;
    container.innerHTML = '';
    var backups = result && Array.isArray(result.backups) ? result.backups : [];
    if (!backups.length) {
      container.textContent = t.backupsEmpty;
      return;
    }
    for (var i = 0; i < backups.length; i++) {
      (function (b) {
        var row = document.createElement('div');
        row.className = 'backup-row';
        var label = document.createElement('span');
        var when = b.createdAt ? new Date(b.createdAt).toLocaleString() : '';
        label.textContent = (b.name || '') + (b.size ? ' · ' + b.size + ' B' : '') + (when ? ' · ' + when : '');
        var previewBtn = document.createElement('button');
        previewBtn.type = 'button';
        previewBtn.textContent = t.previewDiff;
        previewBtn.addEventListener('click', async function () {
          var originalText = previewBtn.textContent;
          previewBtn.disabled = true;
          previewBtn.textContent = t.previewingDiff;
          try {
            var res = await request('preview-backup', {
              name: b.name,
              profile: $('profile').value.trim(),
            }, 15000);
            if (res.ok && res.result) renderBackupPreview(res.result);
            else renderBackupPreview({ ok: false, error: res.error || 'worker-failed' });
          } catch (e) {
            renderBackupPreview({ ok: false, error: (e && e.message === 'timeout') ? 'timeout' : 'worker-failed' });
          } finally {
            previewBtn.disabled = false;
            previewBtn.textContent = originalText;
          }
        });
        var btn = document.createElement('button');
        btn.type = 'button';
        btn.textContent = t.restore;
        btn.addEventListener('click', async function () {
          if (btn.dataset.confirm !== '1') {
            btn.dataset.confirm = '1';
            btn.textContent = t.restoreConfirm;
            return;
          }
          btn.disabled = true;
          btn.textContent = t.restoring;
          try {
            var res = await request('restore-backup', {
              name: b.name,
              profile: $('profile').value.trim(),
            }, 15000);
            if (res.ok && res.result && res.result.ok) {
              setMessage(t.restoreDone, 'success');
              loadBackups();
              loadConnectionHealth(false);
              $('sync-preview-btn').click();
            } else {
              setMessage(t.restoreFailed + ((res.result && res.result.error) || res.error ? ': ' + errorText((res.result && res.result.error) || res.error) : ''), 'error');
            }
          } catch (e) {
            setMessage(t.restoreFailed, 'error');
          } finally {
            btn.disabled = false;
            btn.textContent = t.restore;
            btn.dataset.confirm = '';
          }
        });
        row.appendChild(label);
        row.appendChild(previewBtn);
        row.appendChild(btn);
        container.appendChild(row);
      })(backups[i]);
    }
  }

  function renderBackupPreview(result) {
    var el = $('backup-preview');
    if (!el) return;
    el.hidden = false;
    if (!result || result.ok === false) {
      el.setAttribute('data-tone', 'error');
      el.textContent = t.previewDiffFailed + (result && result.error ? ': ' + errorText(result.error) : '');
      return;
    }
    var lines = [t.previewDiff + ': ' + (result.name || '')];
    if (result.truncated) lines.push(t.backupPreviewTruncated);
    if (result.lineEndingsOnly && !(Array.isArray(result.preview) && result.preview.length)) {
      lines.push(t.backupPreviewLineEndingsOnly);
    } else if (result.changed === false) {
      lines.push(t.backupPreviewUnchanged);
    } else {
      lines.push(t.backupPreviewStats(result.added || 0, result.removed || 0, result.unchanged || 0));
      if (result.previewTruncated) lines.push(t.backupPreviewPreviewTruncated);
      var preview = Array.isArray(result.preview) ? result.preview : [];
      for (var i = 0; i < preview.length; i++) lines.push(String(preview[i]));
      if (!preview.length) lines.push(t.backupPreviewUnchanged);
    }
    el.setAttribute('data-tone', 'success');
    el.textContent = lines.join('\n');
  }

  async function loadBackups() {
    var previewEl = $('backup-preview');
    if (previewEl) { previewEl.hidden = true; previewEl.textContent = ''; previewEl.removeAttribute('data-tone'); }
    try {
      var res = await request('list-backups', { profile: $('profile').value.trim() }, 10000);
      if (res.ok && res.result && res.result.ok) renderBackups(res.result);
      else {
        $('backup-list').textContent = t.backupsLoadFailed + (res.error ? ': ' + errorText(res.error) : '');
      }
    } catch (e) {
      $('backup-list').textContent = t.backupsLoadFailed;
    }
  }

  function hidePreview() {
    var el = $('sync-preview');
    if (!el) return;
    el.hidden = true;
    el.textContent = '';
    el.removeAttribute('data-tone');
  }

  function renderPreview(preview) {
    var el = $('sync-preview');
    if (!el) return;
    el.hidden = false;
    if (!preview || preview.ok === false) {
      el.setAttribute('data-tone', 'error');
      var code = preview && preview.error ? errorText(preview.error) : '';
      el.textContent = t.previewFailed + (code ? ': ' + code : '');
      return;
    }
    if (preview.skipped) {
      el.removeAttribute('data-tone');
      el.textContent = t.previewSkipped;
      return;
    }
    if (!preview.changed) {
      el.removeAttribute('data-tone');
      el.textContent = t.previewNoChanges;
      return;
    }
    var lines = [t.previewChanged];
    var changes = Array.isArray(preview.changes) ? preview.changes : [];
    for (var i = 0; i < changes.length; i++) {
      var c = changes[i] || {};
      if (c.kind === 'models') {
        var added = Array.isArray(c.added) ? c.added : [];
        var removed = Array.isArray(c.removed) ? c.removed : [];
        var kept = Array.isArray(c.kept) ? c.kept : [];
        lines.push((c.path || 'models') + ': +' + added.length + ' ' + t.previewAdded + ', -' + removed.length + ' ' + t.previewRemoved + ', ' + kept.length + ' ' + t.previewKept);
        if (added.length) lines.push('  + ' + added.join(', '));
        if (removed.length) lines.push('  - ' + removed.join(', '));
      } else {
        var from = (c.from === null || c.from === undefined || c.from === '') ? '(empty)' : String(c.from);
        var to = (c.to === null || c.to === undefined || c.to === '') ? '(empty)' : String(c.to);
        lines.push((c.path || c.kind || '') + ': ' + from + ' -> ' + to);
      }
    }
    var warnings = Array.isArray(preview.warnings) ? preview.warnings : [];
    if (warnings.indexOf('no-models-in-source') >= 0) lines.push(t.previewNoModelsWarning);
    el.removeAttribute('data-tone');
    el.setAttribute('data-tone', 'success');
    el.textContent = lines.join('\n');
  }

  function renderProbe(probe) {
    var el = $('probe-result');
    if (!el) return;
    el.hidden = false;
    if (!probe || (probe.ok === false && (!Array.isArray(probe.checks) || !probe.checks.length))) {
      el.setAttribute('data-tone', 'error');
      el.textContent = t.probeFailed + (probe && probe.error ? ': ' + errorText(probe.error) : '');
      return;
    }
    var labels = {
      baseUrl: t.probeCheckBaseUrl, token: t.probeCheckToken, security: t.probeCheckSecurity,
      home: t.probeCheckHome, hermes: t.probeCheckHermes, profiles: t.probeCheckProfiles,
      acp: t.probeCheckAcp, health: t.probeCheckHealth, capabilities: t.probeCheckCapabilities,
      models: t.probeCheckModels,
    };
    var lines = [t.probeResultTitle + (probe.mode ? ' (' + probe.mode + ')' : '')];
    var checks = Array.isArray(probe.checks) ? probe.checks : [];
    for (var i = 0; i < checks.length; i++) {
      var c = checks[i] || {};
      var label = labels[c.id] || c.id || 'check';
      var detail = '';
      if (Array.isArray(c.value)) detail = c.value.join(', ');
      else if (c.value !== undefined && c.value !== null && c.value !== '') detail = String(c.value);
      if (!detail && c.path) detail = String(c.path);
      if (c.selected && c.id === 'profiles') detail += (detail ? ' · ' : '') + c.selected;
      if (!c.ok && c.error) detail += (detail ? ' · ' : '') + String(c.error);
      lines.push('[' + (c.ok ? 'OK' : 'FAIL') + '] ' + label + (detail ? ': ' + detail : ''));
    }
    if (probe.remoteWorkspace) {
      var rw = probe.remoteWorkspace;
      var info = rw.supported ? t.probeSupported : t.probeUnsupported;
      if (rw.reason) info += ' (' + rw.reason + ')';
      lines.push(t.probeRemoteWorkspace + ': ' + info);
    }
    if (probe.ok === false && probe.error) lines.push(t.probeFailed + ': ' + errorText(probe.error));
    el.setAttribute('data-tone', probe.ok ? 'success' : 'error');
    el.textContent = lines.join('\n');
  }

  function checkLabel(id) {
    var labels = {
      baseUrl: t.probeCheckBaseUrl, token: t.probeCheckToken, security: t.probeCheckSecurity,
      home: t.probeCheckHome, hermes: t.probeCheckHermes, profiles: t.probeCheckProfiles,
      acp: t.probeCheckAcp, health: t.probeCheckHealth, capabilities: t.probeCheckCapabilities,
      models: t.probeCheckModels, modelDiscovery: t.probeCheckModelDiscovery, mcp: t.probeCheckMcp,
    };
    return labels[id] || id || 'check';
  }

  function showIdentity(status, publish) {
    var el = $('identity-summary');
    if (!el) return;
    if (status) lastStatus = status;
    var st = lastStatus || {};
    var parts = [];
    var label = st.targetLabel || st.hostLabel || '';
    if (label) parts.push(label);
    else if ($('profile') && $('profile').value) parts.push($('profile').value.trim());
    var sync = (publish && publish.sync) || st.sync || {};
    var channel = sync.hermesProvider || sync.providerId || (lastDiscovery && lastDiscovery.hermesProvider) || '';
    if (channel) parts.push(channel);
    if (!parts.length) { el.hidden = true; el.textContent = ''; return; }
    el.textContent = t.identityPrefix + ': ' + parts.join(' · ');
    el.hidden = false;
  }

  function setSetupStatus(text, tone) {
    var el = $('setup-status');
    if (!el) return;
    el.textContent = text || '';
    el.hidden = !text;
    if (tone) el.setAttribute('data-tone', tone); else el.removeAttribute('data-tone');
  }

  function renderSetupSummary(d) {
    var el = $('setup-summary');
    if (!el) return;
    var rec = (d && d.recommended) || {};
    var lines = [t.setupSummaryTitle + (d && d.hostLabel ? ' · ' + d.hostLabel : '')];
    lines.push(t.probeCheckHermes + ': ' + ((d && d.hermes && d.hermes.path) || '—'));
    lines.push(t.profileLabel + ': ' + (rec.profile || '—'));
    lines.push(t.probeCheckProfileConfig + ': ' + ((d && d.configPath) || '—'));
    lines.push(t.modeLabel + ': ' + t.modeLocal);
    if (d && d.hermesProvider) lines.push(t.providerLabel + ': ' + d.hermesProvider);
    el.textContent = lines.join('\n');
    el.hidden = false;
  }

  function renderTestResult(test, saved) {
    var el = $('test-result');
    if (!el) return;
    el.hidden = false;
    var lines = [t.testResultTitle + (test && test.mode ? ' (' + test.mode + ')' : '')];
    var checks = Array.isArray(test && test.checks) ? test.checks : [];
    for (var i = 0; i < checks.length; i++) {
      var c = checks[i] || {};
      var detail = '';
      if (Array.isArray(c.value)) detail = c.value.join(', ');
      else if (c.value !== undefined && c.value !== null && c.value !== '') detail = String(c.value);
      if (!detail && c.path) detail = String(c.path);
      if (c.selected && c.id === 'profiles') detail += (detail ? ' · ' : '') + c.selected;
      if (!c.ok && c.error) detail += (detail ? ' · ' : '') + errorText(String(c.error));
      lines.push('[' + (c.ok ? 'OK' : 'FAIL') + '] ' + checkLabel(c.id) + (detail ? ': ' + detail : ''));
    }
    var suggestions = Array.isArray(test && test.suggestions) ? test.suggestions : [];
    for (var s = 0; s < suggestions.length; s++) {
      var item = suggestions[s] || {};
      var text = (t.suggestions && t.suggestions[item.code]) || item.message || item.code || '';
      if (text) lines.push('- ' + text);
    }
    if (test && test.ok) {
      if (saved) lines.push(t.testPassed);
    } else {
      lines.push(t.testFailed + (test && test.error ? ' ' + errorText(test.error) : ''));
    }
    el.setAttribute('data-tone', test && test.ok ? 'success' : 'error');
    el.textContent = lines.join('\n');
  }

  function renderDiagnostics(diag) {
    var el = $('diagnostics-result');
    if (!el) return;
    el.hidden = false;
    if (!diag || (diag.ok === false && (!Array.isArray(diag.checks) || !diag.checks.length))) {
      el.setAttribute('data-tone', 'error');
      var earlyMsg = t.diagnosticsFailed + (diag && diag.error ? ': ' + errorText(diag.error) : '');
      if (diag && diag.structuredError && typeof diag.structuredError === 'object') {
        var earlySe = diag.structuredError;
        var earlyHint = earlySe.suggestion && t.suggestions && t.suggestions[earlySe.suggestion];
        if (earlyHint) earlyMsg += '\n- ' + earlyHint;
        if (earlySe.retryable) earlyMsg += ' (' + t.retryableHint + ')';
      }
      el.textContent = earlyMsg;
      return;
    }
    var labels = {
      baseUrl: t.probeCheckBaseUrl, token: t.probeCheckToken, security: t.probeCheckSecurity,
      home: t.probeCheckHome, hermes: t.probeCheckHermes, profiles: t.probeCheckProfiles,
      acp: t.probeCheckAcp, health: t.probeCheckHealth, capabilities: t.probeCheckCapabilities,
      models: t.probeCheckModels, profileConfig: t.probeCheckProfileConfig,
      cindyProvider: t.probeCheckCindyProvider, sync: t.probeCheckSync,
      modelDiscovery: t.probeCheckModelDiscovery, mcp: t.probeCheckMcp,
    };
    var lines = [t.diagnosticsTitle + (diag.mode ? ' (' + diag.mode + ')' : '') + (diag.pluginVersion ? ' · v' + diag.pluginVersion : '')];
    var checks = Array.isArray(diag.checks) ? diag.checks : [];
    for (var i = 0; i < checks.length; i++) {
      var c = checks[i] || {};
      var label = labels[c.id] || c.id || 'check';
      var detail = '';
      if (Array.isArray(c.value)) detail = c.value.join(', ');
      else if (c.value !== undefined && c.value !== null && c.value !== '') detail = String(c.value);
      if (!detail && c.path) detail = String(c.path);
      if (c.selected && c.id === 'profiles') detail += (detail ? ' · ' : '') + c.selected;
      if (!c.ok && c.error) detail += (detail ? ' · ' : '') + String(c.error);
      lines.push('[' + (c.ok ? 'OK' : 'FAIL') + '] ' + label + (detail ? ': ' + detail : ''));
    }
    var suggestions = Array.isArray(diag.suggestions) ? diag.suggestions : [];
    if (suggestions.length) {
      lines.push(t.diagnosticsSuggestionsTitle + ':');
      for (var s = 0; s < suggestions.length; s++) {
        var item = suggestions[s] || {};
        var text = (t.suggestions && t.suggestions[item.code]) || item.message || item.code || '';
        if (text) lines.push('- ' + text);
      }
    }
    if (diag.remoteWorkspace) {
      var rw = diag.remoteWorkspace;
      var info = rw.supported ? t.probeSupported : t.probeUnsupported;
      if (rw.reason) info += ' (' + rw.reason + ')';
      lines.push(t.probeRemoteWorkspace + ': ' + info);
    }
    if (diag.ok === false && diag.error) {
      var failLine = t.diagnosticsFailed + ': ' + errorText(diag.error);
      if (diag.structuredError && diag.structuredError.retryable) failLine += ' (' + t.retryableHint + ')';
      lines.push(failLine);
      if (!suggestions.length && diag.structuredError && diag.structuredError.suggestion
          && t.suggestions && t.suggestions[diag.structuredError.suggestion]) {
        lines.push('- ' + t.suggestions[diag.structuredError.suggestion]);
      }
    }
    el.setAttribute('data-tone', diag.ok ? 'success' : 'error');
    el.textContent = lines.join('\n');
  }

  var selectedDiagnosticsHistory = -1;

  function renderDiagnosticsHistory(entries) {
    var el = $('diagnostics-history');
    var rowList = $('diagnostics-history-list');
    var detail = $('diagnostics-history-detail');
    if (!el) return;
    if (rowList) rowList.innerHTML = '';
    if (detail) { detail.hidden = true; detail.textContent = ''; }
    selectedDiagnosticsHistory = -1;
    var list = Array.isArray(entries) ? entries : [];
    if (!list.length) { el.textContent = t.diagnosticsHistoryEmpty; return; }
    var lines = [];
    for (var i = 0; i < list.length; i++) {
      var e = list[i] || {};
      var when = e.at ? new Date(e.at).toLocaleString() : '';
      var parts = [when, e.ok ? t.syncOk : t.diagnosticsFailed];
      if (e.mode) parts.push(e.mode);
      if (e.pluginVersion) parts.push('v' + e.pluginVersion);
      if (e.issueCount) parts.push(t.diagnosticsHistoryIssues(e.issueCount));
      if (e.suggestionCount) parts.push(t.diagnosticsHistorySuggestions(e.suggestionCount));
      if (e.relatedSync && e.relatedSync.operationId) parts.push(t.diagnosticsRelatedSync + ': ' + e.relatedSync.operationId);
      if (!e.ok && e.error) parts.push(e.error);
      var summary = parts.filter(function (x) { return x !== '' && x !== undefined && x !== null; }).join(' · ');
      lines.push((i + 1) + '. ' + summary);
      if (rowList) {
        (function (entry, idx) {
          if (!entry || !entry.report) return;
          var row = document.createElement('div');
          row.className = 'backup-row';
          var span = document.createElement('span');
          span.textContent = summary;
          var btn = document.createElement('button');
          btn.type = 'button';
          btn.textContent = t.viewReport;
          btn.addEventListener('click', function () {
            var detailEl = $('diagnostics-history-detail');
            if (!detailEl) return;
            if (selectedDiagnosticsHistory === idx && !detailEl.hidden) {
              detailEl.hidden = true;
              detailEl.textContent = '';
              selectedDiagnosticsHistory = -1;
              btn.textContent = t.viewReport;
              return;
            }
            selectedDiagnosticsHistory = idx;
            detailEl.hidden = false;
            var detailText = entry.report;
            if (entry.relatedSync && typeof entry.relatedSync === 'object') {
              var rs = entry.relatedSync;
              var rsParts = [rs.operationId || '', rs.ok ? t.syncOk : t.syncFailed];
              if (rs.providerId) rsParts.push(rs.providerId);
              if (rs.scope) rsParts.push(rs.scope);
              if (!rs.ok && rs.error) rsParts.push(rs.error);
              detailText = t.diagnosticsRelatedSync + ': ' + rsParts.filter(Boolean).join(' · ') + '\n\n' + detailText;
            }
            detailEl.textContent = detailText;
            lastDiagnosticReport = entry.report;
            $('copy-report-btn').hidden = false;
            $('save-report-btn').hidden = false;
            btn.textContent = t.hideReport;
          });
          row.appendChild(span);
          row.appendChild(btn);
          rowList.appendChild(row);
        })(e, i);
      }
    }
    el.textContent = lines.join('\n');
  }

  async function loadDiagnosticsHistory() {
    try {
      var res = await request('diagnostics-history', {}, 10000);
      if (res.ok && res.result && res.result.ok) renderDiagnosticsHistory(res.result.entries);
      else {
        $('diagnostics-history').textContent = t.diagnosticsHistoryLoadFailed + (res.error ? ': ' + errorText(res.error) : '');
      }
    } catch (e) {
      $('diagnostics-history').textContent = t.diagnosticsHistoryLoadFailed;
    }
  }

  function healthStateLabel(state) {
    if (state === 'healthy') return t.healthHealthy;
    if (state === 'degraded') return t.healthDegraded;
    if (state === 'blocked') return t.healthBlocked;
    if (state === 'drift') return t.healthStateDrift;
    if (state === 'skipped') return t.healthStateSkipped;
    return t.healthUnknown;
  }

  function healthSummaryText(health) {
    var state = health && health.state;
    var reason = (health && health.reasonCode) || '';
    if (state === 'healthy') return t.healthSummaryHealthy;
    if (state === 'degraded') {
      if (reason === 'provider-drift') return t.healthSummaryProviderDrift;
      if (reason === 'sync-failed') return t.healthSummarySyncFailed;
      if (reason === 'model-cache-empty') return t.healthSummaryModelCacheEmpty;
      return t.healthSummaryModelCacheStale;
    }
    if (reason === 'update-in-progress') return t.healthSummaryUpdate;
    if (reason === 'hermes-not-found') return t.healthSummaryHermesMissing;
    if (reason === 'profile-missing') return t.healthSummaryProfileMissing;
    if (reason === 'gateway-stopped') return t.healthSummaryGatewayStopped;
    if (reason === 'status-failed' || reason === 'timeout' || reason === 'worker-failed') return t.healthSummaryStatusFailed;
    return t.healthSummaryBlocked;
  }

  function renderHealth(health) {
    var badge = $('health-state');
    var summary = $('health-summary');
    var comps = $('health-components');
    var times = $('health-times');
    var syncBtn = $('health-sync-btn');
    var refreshModelsBtn = $('health-refresh-models-btn');
    var detectSetupBtn = $('health-detect-setup-btn');
    var diagnosticsBtn = $('health-diagnostics-btn');
    var hideAllActions = function () {
      if (syncBtn) syncBtn.hidden = true;
      if (refreshModelsBtn) refreshModelsBtn.hidden = true;
      if (detectSetupBtn) detectSetupBtn.hidden = true;
      if (diagnosticsBtn) diagnosticsBtn.hidden = true;
    };
    if (!badge || !summary) return;
    if (!health || health.ok === false) {
      badge.textContent = t.healthBlocked;
      badge.setAttribute('data-tone', 'error');
      summary.textContent = t.healthSummaryBlocked + (health && health.error ? ' (' + errorText(health.error) + ')' : '');
      summary.setAttribute('data-tone', 'error');
      if (comps) { comps.hidden = true; comps.textContent = ''; }
      if (times) { times.textContent = ''; times.hidden = true; }
      hideAllActions();
      return;
    }
    var state = health.state || 'unknown';
    badge.textContent = healthStateLabel(state);
    if (state === 'healthy') badge.setAttribute('data-tone', 'success');
    else if (state === 'blocked') badge.setAttribute('data-tone', 'error');
    else if (state === 'degraded') badge.setAttribute('data-tone', 'warning');
    else badge.removeAttribute('data-tone');
    summary.textContent = healthSummaryText(health);
    summary.removeAttribute('data-tone');
    var c = health.components || {};
    var providerSync = c.providerSync || {};
    var actionList = Array.isArray(health.actions) ? health.actions : [];
    var hasAction = function (code, fallback) {
      return actionList.indexOf(code) >= 0 || !!fallback;
    };
    var reason = health.reasonCode || '';
    var modelCacheComp = c.modelCache || {};
    if (syncBtn) syncBtn.hidden = !hasAction('sync-provider', providerSync.state === 'drift' || reason === 'provider-drift' || providerSync.state === 'degraded' || reason === 'sync-failed');
    if (refreshModelsBtn) refreshModelsBtn.hidden = !hasAction('refresh-models', modelCacheComp.state === 'degraded' || modelCacheComp.state === 'blocked' || reason === 'model-cache-empty' || reason === 'model-cache-stale' || reason === 'model-cache-error');
    if (detectSetupBtn) detectSetupBtn.hidden = !hasAction('detect-setup', health.mode === 'local' && (reason === 'hermes-not-found' || reason === 'profile-missing'));
    if (diagnosticsBtn) diagnosticsBtn.hidden = !hasAction('run-diagnostics', state !== 'healthy');
    var rows = [
      [t.probeCheckHermes, c.hermes],
      [t.profileLabel, c.profile],
      [t.healthGateway, c.gateway],
      [t.modelCacheLabel, c.modelCache],
      [t.healthProviderSync, c.providerSync],
      [t.healthUpdateLock, c.updateLock],
    ];
    var lines = [];
    for (var i = 0; i < rows.length; i++) {
      var item = rows[i][1];
      if (!item) continue;
      var line = rows[i][0] + ': ' + healthStateLabel(item.state);
      if (rows[i][0] === t.modelCacheLabel && typeof item.modelCount === 'number' && item.modelCount > 0) {
        line += ' · ' + t.models(item.modelCount);
      }
      if (rows[i][0] === t.healthProviderSync && item.providerId) line += ' · ' + item.providerId;
      if (rows[i][0] === t.healthProviderSync && item.state === 'drift' && item.drift) {
        var kinds = Array.isArray(item.drift.kinds) ? item.drift.kinds : [];
        var dparts = [];
        for (var k = 0; k < kinds.length; k++) {
          if (kinds[k] === 'baseUrl') dparts.push(t.healthDriftBaseUrl);
          else if (kinds[k] === 'models') {
            var mm = item.drift.models || {};
            dparts.push(t.healthDriftModels + ((mm.added || mm.removed) ? (' +' + (mm.added || 0) + '/-' + (mm.removed || 0)) : ''));
          } else if (kinds[k] === 'defaultModel') dparts.push(t.healthDriftDefault);
        }
        if (dparts.length) line += ' · ' + dparts.join(', ');
      }
      if (rows[i][0] === t.probeCheckHermes && item.errorCode) line += ' · ' + errorText(item.errorCode);
      lines.push(line);
    }
    if (comps) {
      comps.textContent = lines.join('\n');
      comps.hidden = !lines.length;
    }
    if (times) {
      var parts = [
        t.healthLastSuccess + ': ' + (health.lastSuccessAt ? new Date(health.lastSuccessAt).toLocaleString() : t.healthNone),
        t.healthNextRefresh + ': ' + (health.nextRefreshAt ? new Date(health.nextRefreshAt).toLocaleString() : t.healthNone),
      ];
      if (health.nextRetryAt) parts.push(t.healthNextRetry + ': ' + new Date(health.nextRetryAt).toLocaleString());
      if (health.failureCount) parts.push(t.healthFailures + ': ' + health.failureCount);
      parts.push(t.healthLastError + ': ' + (health.lastError ? errorText(health.lastError) : t.healthNone));
      times.textContent = parts.join(' · ');
      times.hidden = false;
    }
  }

  function renderHealthHistory(entries) {
    var el = $('health-history');
    if (!el) return;
    var list = Array.isArray(entries) ? entries : [];
    if (!list.length) {
      el.textContent = t.healthHistoryEmpty;
      el.hidden = false;
      el.removeAttribute('data-tone');
      return;
    }
    var lines = [];
    for (var i = 0; i < list.length; i++) {
      var item = list[i] || {};
      var line = (item.at ? new Date(item.at).toLocaleString() : '') + ' · ' + healthStateLabel(item.state);
      if (item.reasonCode) line += ' · ' + errorText(item.reasonCode);
      if (item.failureCount) line += ' · ' + t.healthFailures + ' ' + item.failureCount;
      if (item.targetLabel) line += ' · ' + item.targetLabel;
      lines.push(line);
    }
    el.textContent = lines.join('\n');
    el.hidden = false;
    el.removeAttribute('data-tone');
  }

  async function loadHealthHistory() {
    try {
      var res = await request('health-history', {}, 10000);
      if (res.ok && res.result && res.result.ok) {
        renderHealthHistory(res.result.entries);
      } else {
        var el = $('health-history');
        if (el) {
          el.hidden = false;
          el.setAttribute('data-tone', 'error');
          el.textContent = t.healthHistoryLoadFailed + (res.error || (res.result && res.result.error) ? ': ' + errorText(res.error || (res.result && res.result.error)) : '');
        }
      }
    } catch (e) {
      var el2 = $('health-history');
      if (el2) {
        el2.hidden = false;
        el2.setAttribute('data-tone', 'error');
        el2.textContent = t.healthHistoryLoadFailed;
      }
    }
  }

  var healthSeq = 0;
  var healthInFlight = null;

  function loadConnectionHealth(force) {
    if (healthInFlight && force !== true) return healthInFlight;
    var seq = ++healthSeq;
    var btn = $('refresh-health-btn');
    if (btn) { btn.disabled = true; btn.textContent = t.refreshingHealth; }
    var task = (async function () {
      try {
        var res = await request('connection-health', { config: collectForm(), refresh: force === true }, 30000);
        if (seq !== healthSeq) return;
        if (res.ok && res.health) renderHealth(res.health);
        else renderHealth({ ok: false, error: res.error || 'unavailable' });
        loadHealthHistory();
      } catch (e) {
        if (seq !== healthSeq) return;
        renderHealth({ ok: false, error: (e && e.message === 'timeout') ? 'timeout' : 'unavailable' });
        loadHealthHistory();
      } finally {
        if (seq === healthSeq) {
          if (btn) { btn.disabled = false; btn.textContent = t.refreshHealth; }
          healthInFlight = null;
        }
      }
    })();
    healthInFlight = task;
    return task;
  }

  function isPageVisible() {
    return typeof document === 'undefined' || !document.visibilityState || document.visibilityState === 'visible';
  }

  function refreshHealthIfVisible() {
    if (!isPageVisible()) return null;
    return loadConnectionHealth(false);
  }

  if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
    document.addEventListener('visibilitychange', refreshHealthIfVisible);
  }
  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('focus', refreshHealthIfVisible);
  }

  function showPublish(publish) {
    if (publish && publish.sync) showSync(publish.sync);
    if (publish && publish.modelCache) renderModelCache(publish.modelCache);
    var badge = $('status-badge');
    if (publish && publish.available) {
      badge.textContent = t.ready + (publish.models ? ' · ' + t.models(publish.models) : '');
      badge.setAttribute('data-tone', 'success');
    } else if (publish && publish.available === false) {
      badge.textContent = t.notReady;
      badge.setAttribute('data-tone', 'error');
    } else {
      badge.textContent = '—';
      badge.removeAttribute('data-tone');
    }
    showIdentity(null, publish);
  }

  $('sync-now-btn').addEventListener('click', async function () {
    var btn = $('sync-now-btn');
    btn.disabled = true;
    btn.textContent = t.syncing;
    try {
      var res = await request('sync-now', {}, 30000);
      if (res.ok && res.sync) {
        showSync(res.sync);
        setMessage(res.sync.ok ? t.syncNowDone : t.syncNowFailed, res.sync.ok ? 'success' : 'error');
        loadSyncHistory();
        loadBackups();
        loadConnectionHealth(false);
      } else {
        setMessage(t.syncNowFailed + (res.error ? ': ' + errorText(res.error) : ''), 'error');
      }
    } catch (e) {
      setMessage(t.syncNowFailed, 'error');
    } finally {
      btn.disabled = false;
      btn.textContent = t.syncNow;
    }
  });

  $('refresh-models-btn').addEventListener('click', async function () {
    var btn = $('refresh-models-btn');
    btn.disabled = true;
    btn.textContent = t.refreshingModels;
    try {
      var res = await request('refresh-model-catalog', { config: collectForm() }, 35000);
      if (res.ok && res.result) {
        renderModelCache(res.result.status || { ok: false, error: res.result.error || 'unavailable' });
        if (res.result.models) renderModelList(res.result.models);
        if (res.result.ok) setMessage(t.refreshModelsDone, 'success');
        else setMessage(t.refreshModelsFailed + (res.result.error ? ': ' + errorText(res.result.error) : ''), 'error');
      } else {
        setMessage(t.refreshModelsFailed + (res.error ? ': ' + errorText(res.error) : ''), 'error');
      }
      loadSyncHistory();
      loadConnectionHealth(false);
    } catch (e) {
      setMessage(t.refreshModelsFailed, 'error');
    } finally {
      btn.disabled = false;
      btn.textContent = t.refreshModels;
    }
  });

  $('clear-history-btn').addEventListener('click', async function () {
    var btn = $('clear-history-btn');
    btn.disabled = true;
    try {
      var res = await request('clear-sync-history', {}, 10000);
      if (res.ok && res.result && res.result.ok) {
        setMessage(t.historyCleared, 'success');
        loadSyncHistory();
      } else setMessage(t.historyClearFailed, 'error');
    } catch (e) {
      setMessage(t.historyClearFailed, 'error');
    } finally {
      btn.disabled = false;
    }
  });

  $('clear-diagnostics-history-btn').addEventListener('click', async function () {
    var btn = $('clear-diagnostics-history-btn');
    btn.disabled = true;
    try {
      var res = await request('clear-diagnostics-history', {}, 10000);
      if (res.ok && res.result && res.result.ok) {
        setMessage(t.diagnosticsHistoryCleared, 'success');
        loadDiagnosticsHistory();
      } else setMessage(t.diagnosticsHistoryClearFailed, 'error');
    } catch (e) {
      setMessage(t.diagnosticsHistoryClearFailed, 'error');
    } finally {
      btn.disabled = false;
    }
  });

  $('load-backups-btn').addEventListener('click', async function () {
    var btn = $('load-backups-btn');
    btn.disabled = true;
    await loadBackups();
    btn.disabled = false;
  });

  $('clear-health-history-btn').addEventListener('click', async function () {
    var btn = $('clear-health-history-btn');
    btn.disabled = true;
    try {
      var res = await request('clear-health-history', {}, 10000);
      if (res.ok && res.result && res.result.ok) {
        setMessage(t.healthHistoryCleared, 'success');
        loadHealthHistory();
      } else {
        setMessage(t.healthHistoryClearFailed, 'error');
      }
    } catch (e) {
      setMessage(t.healthHistoryClearFailed, 'error');
    } finally {
      btn.disabled = false;
    }
  });

  $('mode').addEventListener('change', function () {
    importRequiresToken = false;
    updateModeFields();
  });
  $('base-url').addEventListener('input', function () {
    importRequiresToken = false;
    updateInsecureWarning();
  });
  $('profile').addEventListener('change', function () {
    loadProviders($('cindy-provider').value || '', $('profile').value.trim());
  });

  async function persistConfig(cfg, tokenInput, successMessage) {
    if (tokenInput) {
      var tokenRes = await fetch('/secrets/hermes_api_token', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ value: tokenInput }),
      });
      if (!tokenRes.ok) {
        var tokenMsg = t.tokenSaveFailed + (tokenRes.status ? ' (HTTP ' + tokenRes.status + ')' : '');
        setMessage(tokenMsg, 'error');
        return { ok: false, message: tokenMsg };
      }
      $('api-token').value = '';
      await refreshTokenStatus();
    }
    var res = await request('config-save', { config: cfg }, 25000);
    if (!res.ok) {
      var errMsg = errorText(res.error);
      setMessage(errMsg, 'error');
      return { ok: false, message: errMsg };
    }
    importRequiresToken = false;
    fillForm(res.config || cfg);
    hidePreview();
    showSync(res.sync || (res.publish && res.publish.sync));
    showPublish(res.publish);
    loadModelCacheStatus();
    loadSyncHistory();
    loadBackups();
    loadConnectionHealth(false);
    if (res.publish && res.publish.available === false) {
      setMessage(t.saved + ' ' + (res.publish.message || t.notReady), 'error');
    } else {
      setMessage(successMessage || t.saved, 'success');
    }
    return { ok: true, res: res };
  }

  function validateBeforeSubmit(cfg, tokenInput) {
    if (cfg.mode === 'http' && /^http:\/\//i.test(cfg.baseUrl) && !cfg.allowInsecureHttp) {
      setMessage(t.insecureRequired, 'error');
      return false;
    }
    if (cfg.mode === 'http' && !tokenInput && (importRequiresToken || !tokenSaved)) {
      setMessage(importRequiresToken ? t.importTokenRequired : t.tokenRequired, 'error');
      return false;
    }
    return true;
  }

  $('save').addEventListener('click', async function () {
    var btn = $('save');
    var cfg = collectForm();
    var tokenInput = $('api-token').value.trim();
    if (!validateBeforeSubmit(cfg, tokenInput)) return;
    btn.disabled = true;
    btn.textContent = t.saving;
    setMessage('');
    try {
      await persistConfig(cfg, tokenInput, t.saved);
    } catch (e) {
      setMessage(e && e.message === 'timeout' ? t.timeout : t.unavailable, 'error');
    } finally {
      btn.disabled = false;
      btn.textContent = t.save;
    }
  });

  async function runSaveAndTest(btn) {
    var cfg = collectForm();
    var tokenInput = $('api-token').value.trim();
    if (!validateBeforeSubmit(cfg, tokenInput)) return;
    var originalText = btn === $('use-recommended-btn') ? t.useRecommended : t.saveAndTest;
    btn.disabled = true;
    btn.textContent = btn === $('use-recommended-btn') ? t.usingRecommended : t.testingConfig;
    setMessage('');
    try {
      var testRes = await request('test-config', { config: cfg }, 50000);
      if (!testRes.ok) {
        setMessage(t.testRunFailed + (testRes.error ? ': ' + errorText(testRes.error) : ''), 'error');
        return;
      }
      var test = testRes.result || { ok: false, error: testRes.error || 'probe-failed', checks: [] };
      if (!test.ok) {
        renderTestResult(test, false);
        setMessage(t.testFailed, 'error');
        return;
      }
      var saved = await persistConfig(cfg, tokenInput, t.testPassed);
      if (saved && saved.ok) renderTestResult(test, true);
    } catch (e) {
      setMessage(e && e.message === 'timeout' ? t.timeout : t.unavailable, 'error');
    } finally {
      btn.disabled = false;
      btn.textContent = originalText;
    }
  }

  $('save-test-btn').addEventListener('click', async function () {
    await runSaveAndTest($('save-test-btn'));
  });

  $('detect-setup-btn').addEventListener('click', async function () {
    var btn = $('detect-setup-btn');
    btn.disabled = true;
    btn.textContent = t.detectingSetup;
    setSetupStatus('', '');
    try {
      var res = await request('discover-setup', { config: collectForm() }, 8000);
      if (res.ok && res.result) {
        lastDiscovery = res.result;
        renderSetupSummary(lastDiscovery);
        if (Array.isArray(lastDiscovery.profiles)) localProfileCache = lastDiscovery.profiles;
        if (lastDiscovery.hostLabel || lastDiscovery.targetLabel) {
          showIdentity({ hostLabel: lastDiscovery.hostLabel, targetLabel: lastDiscovery.targetLabel }, null);
        }
        var ready = lastDiscovery.ready !== false;
        $('use-recommended-btn').disabled = !ready;
        setSetupStatus(ready ? t.setupReady : t.setupMissing, ready ? 'success' : 'warning');
      } else {
        lastDiscovery = null;
        $('use-recommended-btn').disabled = true;
        setSetupStatus(t.setupFailed + (res.error ? ': ' + errorText(res.error) : ''), 'error');
      }
    } catch (e) {
      lastDiscovery = null;
      $('use-recommended-btn').disabled = true;
      setSetupStatus(t.setupFailed + (e && e.message === 'timeout' ? ': ' + t.timeout : ''), 'error');
    } finally {
      btn.disabled = false;
      btn.textContent = t.detectSetup;
    }
  });

  $('use-recommended-btn').addEventListener('click', async function () {
    if (!lastDiscovery || !lastDiscovery.recommended) return;
    var rec = lastDiscovery.recommended;
    $('mode').value = 'local';
    if (Array.isArray(lastDiscovery.profiles)) localProfileCache = lastDiscovery.profiles;
    fillProfileSelect(rec.profile || 'default');
    $('profile').value = rec.profile || 'default';
    $('hermes-path').value = rec.hermesPath || '';
    if (rec.cindyProviderId !== undefined && rec.cindyProviderId !== null && String(rec.cindyProviderId) !== '') {
      $('cindy-provider').value = String(rec.cindyProviderId);
    }
    $('sync-scope').value = rec.syncScope || 'url';
    updateModeFields();
    try { await loadProviders($('cindy-provider').value || '', rec.profile || 'default'); } catch (e) { /* keep selection */ }
    await runSaveAndTest($('use-recommended-btn'));
  });

  $('maint-probe-btn').addEventListener('click', function () { $('probe-btn').click(); });
  $('maint-refresh-models-btn').addEventListener('click', function () { $('refresh-models-btn').click(); });
  $('maint-preview-sync-btn').addEventListener('click', function () { $('sync-preview-btn').click(); });
  $('maint-backups-btn').addEventListener('click', function () { $('load-backups-btn').click(); });
  $('refresh-health-btn').addEventListener('click', function () { loadConnectionHealth(true); });
  $('health-sync-btn').addEventListener('click', function () { $('sync-now-btn').click(); });
  $('health-refresh-models-btn').addEventListener('click', function () { $('refresh-models-btn').click(); });
  $('health-detect-setup-btn').addEventListener('click', function () { $('detect-setup-btn').click(); });
  $('health-diagnostics-btn').addEventListener('click', function () { $('diagnostics-btn').click(); });

  $('refresh').addEventListener('click', async function () {
    var btn = $('refresh');
    btn.disabled = true;
    btn.textContent = t.refreshing;
    $('status-badge').textContent = t.checking;
    $('status-badge').removeAttribute('data-tone');
    try {
      var res = await request('status-refresh', {}, 20000);
      if (res.ok) {
        if (res.status) lastStatus = res.status;
        showPublish(res.publish);
        loadProfiles($('profile').value || 'cindy');
        loadProviders($('cindy-provider').value || '', $('profile').value.trim());
        loadModelCacheStatus();
        loadSyncHistory();
        loadBackups();
        loadDiagnosticsHistory();
        loadConnectionHealth(false);
        setMessage(t.refreshed, 'success');
      } else {
        setMessage(errorText(res.error), 'error');
      }
    } catch (e) {
      setMessage(e && e.message === 'timeout' ? t.timeout : t.unavailable, 'error');
    } finally {
      btn.disabled = false;
      btn.textContent = t.refresh;
    }
  });

  // Model provider settings link: only show when the host supports this endpoint (GET returns 405).
  fetch('/harnesses/open-settings', { method: 'GET' }).then(function (r) {
    if (r.status === 405) $('open-models').hidden = false;
  }).catch(function () {});
  $('open-models').addEventListener('click', async function () {
    try {
      var res = await fetch('/harnesses/open-settings', { method: 'POST', body: JSON.stringify({ id: 'hermes' }) });
      if (!res.ok) setMessage(t.openModelsFallback, 'error');
    } catch (e) {
      setMessage(t.openModelsFallback, 'error');
    }
  });

  $('diagnostics-btn').addEventListener('click', async function () {
    var btn = $('diagnostics-btn');
    btn.disabled = true;
    btn.textContent = t.diagnosing;
    try {
      var res = await request('run-diagnostics', { config: collectForm() }, 50000);
      if (res.ok && res.diagnostics) {
        lastDiagnosticReport = res.diagnostics.report || '';
        renderDiagnostics(res.diagnostics);
        loadDiagnosticsHistory();
        $('copy-report-btn').hidden = !lastDiagnosticReport;
        $('copy-report-btn').textContent = t.copyReport;
        $('save-report-btn').hidden = !lastDiagnosticReport;
        $('save-report-btn').textContent = t.saveReport;
      } else {
        lastDiagnosticReport = '';
        $('copy-report-btn').hidden = true;
        $('save-report-btn').hidden = true;
        renderDiagnostics({ ok: false, error: res.error || 'diagnostics-failed', checks: [] });
      }
    } catch (e) {
      lastDiagnosticReport = '';
      $('copy-report-btn').hidden = true;
      $('save-report-btn').hidden = true;
      renderDiagnostics({ ok: false, error: (e && e.message === 'timeout') ? 'timeout' : 'unavailable', checks: [] });
    } finally {
      btn.disabled = false;
      btn.textContent = t.diagnosticsButton;
    }
    loadConnectionHealth(false);
  });

  $('copy-report-btn').addEventListener('click', async function () {
    if (!lastDiagnosticReport) return;
    try {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        await navigator.clipboard.writeText(lastDiagnosticReport);
      } else {
        var ta = document.createElement('textarea');
        ta.value = lastDiagnosticReport;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        document.body.removeChild(ta);
      }
      setMessage(t.reportCopied, 'success');
    } catch (e) {
      setMessage(t.reportCopyFailed, 'error');
    }
  });

  function diagnosticFilename() {
    var d = new Date();
    var pad = function (n) { return String(n).padStart(2, '0'); };
    return 'hermes-harness-diagnostics-' + d.getFullYear() + pad(d.getMonth() + 1) + pad(d.getDate())
      + '-' + pad(d.getHours()) + pad(d.getMinutes()) + pad(d.getSeconds()) + '.txt';
  }

  $('save-report-btn').addEventListener('click', function () {
    if (!lastDiagnosticReport) return;
    try {
      var blob = new Blob([lastDiagnosticReport], { type: 'text/plain;charset=utf-8' });
      var url = URL.createObjectURL(blob);
      var a = document.createElement('a');
      a.href = url;
      a.download = diagnosticFilename();
      a.style.display = 'none';
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
      setMessage(t.reportSaved, 'success');
    } catch (e) {
      setMessage(t.reportSaveFailed, 'error');
    }
  });

  function importValueText(value) {
    if (value === '' || value === null || value === undefined) return '—';
    if (typeof value === 'boolean') return value ? 'true' : 'false';
    return String(value);
  }

  function renderImportPreview(preview) {
    var el = $('import-preview');
    if (!el) return;
    el.hidden = false;
    if (!preview || preview.ok === false) {
      el.setAttribute('data-tone', 'error');
      var err = t.importPreviewFailed + (preview && preview.error ? ': ' + errorText(preview.error) : '');
      var se = preview && preview.structuredError;
      if (se && se.suggestion && t.suggestions && t.suggestions[se.suggestion]) {
        err += '\n- ' + t.suggestions[se.suggestion];
      }
      el.textContent = err;
      return;
    }
    var lines = [t.importPreviewTitle];
    var changes = Array.isArray(preview.changed) ? preview.changed : [];
    if (!changes.length) {
      lines.push(t.importPreviewNoChanges);
    } else {
      lines.push(t.importPreviewChanges);
      for (var i = 0; i < changes.length; i++) {
        var c = changes[i] || {};
        lines.push('  ' + (c.key || '') + ': ' + importValueText(c.from) + ' -> ' + importValueText(c.to));
      }
    }
    var warnings = Array.isArray(preview.warnings) ? preview.warnings : [];
    for (var w = 0; w < warnings.length; w++) {
      var code = warnings[w];
      var text = (t.importWarnings && t.importWarnings[code]) || code;
      lines.push('- ' + text);
    }
    el.setAttribute('data-tone', 'success');
    el.textContent = lines.join('\n');
  }

  function readImportFile(file) {
    if (file && typeof file.text === 'function') return file.text();
    return new Promise(function (resolve, reject) {
      if (typeof FileReader === 'undefined') { reject(new Error('read-failed')); return; }
      var reader = new FileReader();
      reader.onload = function () { resolve(String(reader.result || '')); };
      reader.onerror = function () { reject(new Error('read-failed')); };
      reader.readAsText(file);
    });
  }

  $('export-config-btn').addEventListener('click', async function () {
    var btn = $('export-config-btn');
    btn.disabled = true;
    btn.textContent = t.exportingConfig;
    try {
      var res = await request('export-config', { config: collectForm() }, 15000);
      if (res.ok && res.result && res.result.ok && typeof res.result.text === 'string') {
        var blob = new Blob([res.result.text], { type: 'application/json;charset=utf-8' });
        var url = URL.createObjectURL(blob);
        var a = document.createElement('a');
        a.href = url;
        a.download = res.result.filename || 'hermes-harness-config.json';
        a.style.display = 'none';
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
        setMessage(t.exportConfigDone, 'success');
      } else {
        var err = (res.result && res.result.error) || res.error || 'worker-failed';
        setMessage(t.exportConfigFailed + ': ' + errorText(err), 'error');
      }
    } catch (e) {
      setMessage(t.exportConfigFailed, 'error');
    } finally {
      btn.disabled = false;
      btn.textContent = t.exportConfig;
    }
  });

  $('export-support-bundle-btn').addEventListener('click', async function () {
    var btn = $('export-support-bundle-btn');
    btn.disabled = true;
    btn.textContent = t.exportingSupportBundle;
    try {
      var res = await request('export-support-bundle', { config: collectForm() }, 15000);
      if (res.ok && res.result && res.result.ok && typeof res.result.text === 'string') {
        var blob = new Blob([res.result.text], { type: 'application/json;charset=utf-8' });
        var url = URL.createObjectURL(blob);
        var a = document.createElement('a');
        a.href = url;
        a.download = res.result.filename || 'hermes-harness-support.json';
        a.style.display = 'none';
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
        setMessage(res.result.truncated ? t.exportSupportBundleTruncated : t.exportSupportBundleDone, 'success');
      } else {
        var err = (res.result && res.result.error) || res.error || 'worker-failed';
        setMessage(t.exportSupportBundleFailed + ': ' + errorText(err), 'error');
      }
    } catch (e) {
      setMessage(t.exportSupportBundleFailed, 'error');
    } finally {
      btn.disabled = false;
      btn.textContent = t.exportSupportBundle;
    }
  });

  $('import-preview-btn').addEventListener('click', async function () {
    var btn = $('import-preview-btn');
    var input = $('import-config-file');
    var file = input && input.files && input.files[0];
    if (!file) {
      setMessage(t.importSelectFile, 'error');
      return;
    }
    btn.disabled = true;
    btn.textContent = t.importPreviewing;
    try {
      var text = await readImportFile(file);
      var res = await request('preview-import-config', { text: text }, 15000);
      if (res.ok && res.result && res.result.ok) {
        lastImportPreview = res.result;
        renderImportPreview(res.result);
        $('import-apply-btn').hidden = false;
      } else {
        lastImportPreview = null;
        $('import-apply-btn').hidden = true;
        var result = res.result || { ok: false, error: res.error || 'invalid-config-file' };
        if (res.ok && res.result && !res.result.ok) result = res.result;
        renderImportPreview(result);
      }
    } catch (e) {
      lastImportPreview = null;
      $('import-apply-btn').hidden = true;
      setMessage(t.importReadFailed, 'error');
    } finally {
      btn.disabled = false;
      btn.textContent = t.importPreview;
    }
  });

  $('import-apply-btn').addEventListener('click', function () {
    if (!lastImportPreview || !lastImportPreview.config) return;
    fillForm(lastImportPreview.config);
    importRequiresToken = lastImportPreview.config.mode === 'http';
    if (importRequiresToken) $('api-token').value = '';
    updateModeFields();
    setMessage(t.importApplied, 'success');
    $('import-apply-btn').hidden = true;
  });

  $('probe-btn').addEventListener('click', async function () {
    var btn = $('probe-btn');
    btn.disabled = true;
    btn.textContent = t.probing;
    try {
      var cfg = collectForm();
      var res = await request('env-probe', { config: cfg }, 35000);
      if (res.ok && res.probe) {
        var probe = res.probe;
        if (probe.mode === 'ssh' && Array.isArray(probe.profiles)) {
          sshProfileCache = probe.profiles.filter(function (name) { return name && name !== 'default'; });
          fillSshProfileSelect($('ssh-profile').value || '');
        }
        renderProbe(probe);
      } else {
        renderProbe({ ok: false, error: res.error || 'probe-failed' });
      }
    } catch (e) {
      renderProbe({ ok: false, error: (e && e.message === 'timeout') ? 'timeout' : 'unavailable' });
    } finally {
      btn.disabled = false;
      btn.textContent = t.probeEnvironment;
    }
    loadConnectionHealth(false);
  });

  $('sync-preview-btn').addEventListener('click', async function () {
    var btn = $('sync-preview-btn');
    btn.disabled = true;
    btn.textContent = t.previewing;
    try {
      var res = await request('sync-preview', {
        providerId: $('cindy-provider').value.trim(),
        profile: $('profile').value.trim(),
        syncScope: $('sync-scope').value || 'url',
      }, 15000);
      if (res.ok) renderPreview(res.preview);
      else renderPreview({ ok: false, error: res.error || 'sync-preview-failed' });
    } catch (e) {
      renderPreview({ ok: false, error: (e && e.message === 'timeout') ? 'timeout' : 'unavailable' });
    } finally {
      btn.disabled = false;
      btn.textContent = t.previewSync;
    }
  });

  async function loadHostLocale() {
    try {
      var res = await fetch('/app-context', { headers: { accept: 'application/json' } });
      if (!res || !res.ok) return;
      var data = await res.json();
      var locale = data && data.context && data.context.locale ? String(data.context.locale)
        : (data && data.locale ? String(data.locale) : '');
      if (STR[locale]) {
        lang = locale;
        t = STR[lang];
      }
    } catch (e) { /* fall back to English */ }
  }

  (async function init() {
    await loadHostLocale();
    applyText();
    refreshTokenStatus();
    try {
      var res = await request('config-get', {}, 8000);
      if (res.ok) {
        fillForm(res.config || {});
        loadModelCacheStatus();
        loadSyncHistory();
        loadBackups();
        loadDiagnosticsHistory();
        loadProfiles((res.config && res.config.profile) || 'cindy');
        loadProviders(res.config && typeof res.config.cindyProviderId === 'string' ? res.config.cindyProviderId : '', (res.config && res.config.profile) || 'cindy');
        setMessage('');
        request('status-refresh', {}, 15000).then(function (r) {
          if (r.ok) {
            if (r.status) lastStatus = r.status;
            showPublish(r.publish);
          }
        }).catch(function () {}).then(function () {
          loadConnectionHealth(false);
        });
      } else {
        setMessage(errorText(res.error || t.loadFailed), 'error');
      }
    } catch (e) {
      setMessage(e && e.message === 'timeout' ? t.timeout : t.unavailable, 'error');
    }
  })();
})();
