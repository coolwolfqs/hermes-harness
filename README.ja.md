# Hermes Harness

Hermes Agent を Cindy の実行エンジン（ACP）として動かします。このプラグインは、このコンピューター上の独立したプロファイルで Hermes を実行するか、SSH で別ノード上で実行するか、`baseUrl + API Token` で LAN または公開ドメインの Hermes HTTP API Server に接続できます。

## セットアップ

1. Hermes CLI をインストールし、ログインまたはプロファイルを設定します。
   - ローカルモードの既定プロファイルは `cindy` で、場所は `~/.hermes/profiles/cindy` です。
   - モデルプロバイダーは Hermes プロファイル自身の `config.yaml` と `.env` で設定します。
2. Cindy でこのプラグインをインストールまたは更新し、**プラグイン → Hermes Harness** の設定を開きます。
3. 実行モードを選んで保存します。
   - **ローカル**: このコンピューターで `hermes -p <profile> acp` を実行します。ファイル操作やコマンドは実際のプロジェクトディレクトリに作用します。`profile` を `default` にすると `-p` を付けず Hermes のデフォルトプロファイルを使用します。
   - **SSH**: `ssh user@host` で設定ノード上の `hermes acp` を実行します。ポート、秘密鍵、ProxyJump、リモートの `hermes` パス、ホワイトリスト済みの追加 SSH オプションに対応します。セッション作業ディレクトリは設定したリモートディレクトリに書き換えられ、空欄の場合は SSH でリモートの `$HOME` を取得して使用します。Cindy の MCP サーバーはノードからローカル stdio ツールに届かないため省略されます。
   - **HTTP API**: `baseUrl` + API Token で Hermes API Server に接続します（例: `https://hermes.example.com`。LAN では `http://192.0.2.10:8642` も使えますが、設定ページで平文 HTTP のリスク確認が必要です）。ACP エントリは `session/new`、`session/load`、`session/resume`、`session/fork`、`session/prompt`、ツールイベント、`session/request_permission` を `/api/sessions`、`/api/sessions/{id}/fork`、`/chat/stream`、`/v1/runs/{id}/approval` に変換します。フォークした HTTP セッションは元セッションのモデルと推論レベルを引き継ぎます。`session/list` は `/api/sessions` を中継し、`session/load` / `session/resume` は応答前に `/api/sessions/{id}/messages` を ACP 履歴更新として再生します。モデル選択と推論レベルは `/api/model/options` から取得し、テキストとインライン画像のプロンプトに対応します。Token は Cindy のシークレット保管庫 `hermes_api_token` に保存され、プラグイン Node worker のメモリ内だけで保持されます。設定ファイルや ACP エントリには渡されず、worker のローカルループバックブリッジ経由でサーバーにアクセスします。

## 設定

設定はプラットフォームのユーザーデータディレクトリに保存されます（macOS `~/Library/Application Support/cindy-hermes/settings.json`、Linux `$XDG_DATA_HOME/cindy-hermes/settings.json` または `~/.local/share/cindy-hermes/settings.json`、Windows `%APPDATA%\cindy-hermes\settings.json`。権限 0600、シークレットなし）。同じディレクトリにマスク済みの状態キャッシュ `status-cache.json`（状態要約と所要時間のみ、Token なし）とマスク済みのヘルス履歴 `health-history.json`（直近 20 件の状態変化、Token や設定全文なし）も保存されます。パス上書き: `HERMES_HARNESS_SETTINGS`（設定ファイル）、`HERMES_HARNESS_RUNTIME`（ランタイムブリッジファイル）、`HERMES_HARNESS_DATA_DIR`（プラグインデータディレクトリ）、`HERMES_HARNESS_HEALTH_HISTORY`（ヘルス履歴ファイル）、`HERMES_HOME`（Hermes ルート、既定 `~/.hermes`）。状態確認のタイムアウトは既定で `hermes --version` が 8 秒、`acp --check` が 10 秒で、`HERMES_HARNESS_CLI_TIMEOUT_MS` / `HERMES_HARNESS_ACP_CHECK_TIMEOUT_MS` でミリ秒指定して上書きできます。プラットフォームパスがまだ存在しない場合は旧 `~/.local/share/cindy-hermes/settings.json` も継続利用します。

| フィールド | 既定値 | 説明 |
|---|---|---|
| `mode` | `local` | `local` / `ssh` / `http` |
| `profile` | `cindy` | ローカルモードのプロファイル。`default` は Hermes デフォルトプロファイル（`-p` なし） |
| `hermesPath` | 空 | `hermes` 実行ファイルの絶対パス（任意）。保存前に `hermes --version` で確認 |
| `cindyProviderId` | 空 | Hermes プロファイルへ同期する Cindy プロバイダー ID。空は自動一致（Hermes プロファイルの `model.provider`、次に設定済みプロバイダー、最後に最初の有効なプロバイダー。利用可能なプロバイダーがなければ同期をスキップ） |
| `syncScope` | `url` | 同期範囲: `url` は URL のみ、`url+models` はチャットモデル一覧も同期、`full` は既定モデルも補正 |
| `sshHost` | 空 | SSH ターゲット（`user@host`）。SSH モードでは必須 |
| `sshCwd` | 空 | リモートのセッション作業ディレクトリ（絶対パス）。空なら SSH でリモート `$HOME` を解決 |
| `sshPort` | 空 | SSH ポート（1–65535）。空なら既定ポートまたは ssh 設定を使用 |
| `sshIdentityFile` | 空 | ローカル秘密鍵パス。絶対パスまたは `~/` で始まるパス |
| `sshProxyJump` | 空 | 踏み台 `user@host` または `user@host:port`（`ssh -J`） |
| `sshHermesPath` | 空 | リモートの `hermes` コマンド名またはパス。既定は `hermes` |
| `sshExtraArgs` | 空 | ホワイトリスト済み追加 SSH 引数: `-4/-6/-C/-q/-v` と限定された `-o Key=Value`（例 `ConnectTimeout=10`） |
| `sshProfile` | 空 | SSH リモートプロファイル。空または `default` はリモート既定プロファイル |
| `baseUrl` | 空 | HTTP API モードの Hermes API Server ルート URL（通常 `https://`、パス接頭辞可） |
| `allowInsecureHttp` | `false` | 平文 `http://` URL で API Token を送る前に必要な明示的なリスク確認 |

保存設定がない場合、旧環境変数（`HERMES_MODE`、`HERMES_PROFILE`、`HERMES_ACP_HOST`、`HERMES_REMOTE_CWD`、`HERMES_BINARY`、`HERMES_BASE_URL`）もフォールバックとして使えます。保存設定が優先されます。HTTP API Token は設定ファイルに保存されず、設定ページで入力して Cindy のシークレット保管庫に保存します。`CINDY_DATA_DIR` を明示的に設定した場合、プロバイダー同期は指定されたディレクトリのみを参照し、各プラットフォームの既定 Cindy データディレクトリ（Windows `%APPDATA%\Cindy` / `%LOCALAPPDATA%\Cindy`、macOS `~/Library/Application Support/Cindy`、Linux `$XDG_CONFIG_HOME/Cindy`）を追加しません。

`hermes_status` ツールは利用可否と ACP 依存関係を確認し、エンジン状態と権限モードを Cindy に報告します。状態確認は `status-cache.json` またはメモリキャッシュを接続設定と Token の一方向ダイジェストで分けたキーで読みます。成功結果は 5 分、失敗結果は 30 秒から最大 5 分まで指数バックオフ、Hermes 更新ロックは 15 秒有効です（失敗時も前回の成功スナップショットを保持し、旧 v1 キャッシュは自動移行します）。`status { refresh: true }` と設定ページの「再確認」「ヘルスを更新」は強制的にライブ確認します。初回確認では `hermes --version` と `hermes acp --check` を並行実行し、同じ接続の同時リクエストは single-flight で 1 回にまとめ、期限切れの成功キャッシュは旧結果を先に返してバックグラウンド更新します。`.hermes-update-in-progress` マーカーや CLI の更新ロック文言を検出すると、`hermes-update-in-progress`（`retryable: true`、提案 `hermes-update`）を即時返し、完全なタイムアウトを待たず更新プロセスも終了しません。返却される `timings` にはマスク済みの `versionMs` / `acpCheckMs` / `totalMs` が含まれます。`sync` には `status`（`ok` / `error`）、`ok`、`lastAttemptAt`、`lastSuccessAt`、`failureCount`、`lastError`、`nextCheckAt`、`providerId`、`baseUrl`、`error` などの構造化診断が含まれ、設定ページにも最新の同期結果が表示されます。ローカルと SSH のモデル一覧は worker が短命な Hermes ACP セッションを起動し、`session/new` が返すモデル一覧を読み取ります（SSH は先にリモート `$HOME` を解決）。モデルカタログはプラグインデータディレクトリの `model-cache.json`（権限 0600、認証情報なし）に保存されます。ローカル/SSH の ACP キャッシュは 30 分、HTTP API キャッシュは 5 分が有効期限です。再起動した worker はディスクキャッシュをすぐに再利用します。さらに worker は TTL 期限に合わせてバックグラウンド更新を自動スケジュールし、失敗時はバックオフ後に再試行します。更新中も古い一覧を返し、更新失敗や空のカタログが返った場合は旧キャッシュへフォールバックします。設定ページと `hermes_status` はキャッシュの取得元、更新日時、モデル数、有効/更新待ち状態を表示します。設定ページには「モデル一覧を更新」ボタンもあり、TTL や失敗バックオフを無視してカタログを強制再取得し、取得したモデル一覧を表示します。更新に失敗した場合は旧キャッシュを保持します。プラグインはプロファイルの `.env` 認証情報を読みません。HTTP API モードでは `baseUrl` + Token 設定後に worker ブリッジ経由で `/api/model/options` を読み、Bearer Token で `/health` と `/v1/capabilities` を確認します。平文 `http://` は設定ページで明示的に確認しない限り拒否されます。ローカル HTTP ブリッジは `/health`、`/api/*`、`/v1/*` のみ許可し、パストラバーサル・バックスラッシュ・エンコードされたトラバーサルを拒否します。リモート API のエラーメッセージはマスクされ、SSE イベントバッファは 1 MiB 上限です。SSH ターゲットは先頭ハイフンを拒否し、角括弧 IPv6 ホストに対応し、`ssh` 起動前に防御的なホスト検証を行います。HTTP API の確認とモデルカタログ要求は、一時的なネットワークエラー、HTTP 429、5xx を最大 3 回再試行し、認証エラーは即時に返します。HTTP ACP モードでは選択モデルが対応を表明した推論レベルから選択肢を生成し、ストリームの思考イベントを `agent_thought_chunk` 更新に、ツール進捗イベントを実行中の `tool_call_update` 通知に変換し、`/api/model/options` が一時的に使えない場合は保存済みモデルキャッシュへフォールバックします。`hermes_status` の結果には簡潔な `health` 要約（`state`、`reasonCode`、`failureCount`、`lastAttemptAt`、`lastSuccessAt`、`nextRetryAt`、各コンポーネント状態、プロバイダー差分種別、安全な `actions`、履歴件数と最新変化）も含まれ、同じキャッシュ済み状態・モデルキャッシュ・同期結果を再利用して追加の Hermes CLI プロセスを起動しません。認証情報やプロファイル設定全文は含まれません。`hermes_status` は任意の `refresh`（boolean: 状態キャッシュをバイパスしてライブ確認し、`light` モードの `connectionHealth` でもローカル Gateway をプローブせず状態だけ更新）と `compact`（boolean: `ok`、`mode`、`target`、`version`、`health`、`modelCache`、`sync`、`publish` の要約のみ返し、完全な `status.output`、生の `publish.sync`、モデル一覧を除外）に対応します。引数なしの呼び出しは従来の完全なレスポンスを維持します。

設定ページは非秘密の接続設定を `hermes-harness-config-YYYYMMDD-HHMMSS.json` としてエクスポートできます（schemaVersion、exportedAt、generator、許可された設定項目のみ。API Token、秘密情報、キャッシュ、ログ、履歴は含めず、`allowInsecureHttp` は常に false に戻します）。インポートプレビューは 64 KB 上限、schema バージョン、項目ホワイトリストを検証し、項目差分と警告（非対応パス、実行ファイル/profile/SSH キーなし、平文 HTTP 確認）を表示します。フォームに入力するだけで自動保存はしません。平文 HTTP をインポートしても `allowInsecureHttp: false` のままでリスク確認の再チェックが必要となり、HTTP 設定をインポートした場合は保存前に API Token の再入力も必要です。

診断バーには「サポートバンドルを出力」ボタン（`hermes-harness-support-YYYYMMDD-HHMMSS.json`）も備えており、プラットフォーム情報、許可された非秘密設定（`allowInsecureHttp: false`）、ヘルス要約、ヘルス/同期/診断履歴、最新のマスク済み診断レポートをまとめて出力します。合計 256 KB 上限（超過時は古い履歴項目や長いレポートを切り詰めて `truncated: true` を設定）で、`.env`、保管庫、プロバイダー認証、プロファイル設定全文は読み取らず、破損・欠損した履歴ファイルは空として扱います。

ロジックページはプロバイダー同期、ブリッジ設定、状態公開、状態確認を直列化し、起動・設定保存・状態ツール・定期確認が互いに上書きしないようにします。定期同期と状態更新はジッター付き間隔を使い、連続失敗時は指数バックオフしつつ最後の利用可能な結果を保持します。HTTP モードはセッション作成、モデルカタログ、承認、キャンセル要求にタイムアウトを設け、SSE ストリームには接続とアイドルのタイムアウトを設けます。セッションキャンセル時は SSE を中断し、ベストエフォートで `/v1/runs/{id}/stop` を呼び出します。承認プロンプトはタイムアウトすると既定で拒否されます。

## クイック接続と接続ヘルス

- 設定ページ上部に現在のホスト名、profile、チャネルの要約を表示します。**クイック接続**では「ローカル Hermes を自動検出」と「推奨設定を使用してテスト」を提供します。検出はローカルのパス、Hermes 設定、profile 一覧だけを読み、Hermes CLI を起動しません。推奨 profile は既存の `cindy`、次に `default`、次に最初の既存 profile を優先します。
- **保存してテスト**はフォームと接続（パス/profile、基本状態、モデル検出可否）を先に検証し、成功した場合だけ保存します。失敗時は入力内容を保持し、項目ごとの結果、エラーコード、ローカライズされた修復ヒントを表示して保存しません。詳細項目（Hermes パス、同期範囲、プレビュー同期）は既定で折りたたまれ、**ワンクリック保守**に環境再検出、モデル一覧更新、同期プレビュー、バックアップ表示/復元をまとめています。プラグインは Hermes のソース変更、Hermes プロセスの終了、システムプロキシ/DNS/TLS の変更、更新ロックの削除を一切行いません。
- **接続ヘルス**パネルは Hermes、profile、Gateway、モデルキャッシュ、プロバイダー同期、更新ロックを集約し、前回成功時刻、次回自動更新時刻、最近の失敗理由、連続失敗回数、次回再試行時刻を表示します。状態は `healthy` / `degraded` / `blocked` の 3 段階で、ローカライズされた次の手順を示します。「ヘルスを更新」はライブ状態確認とローカル Gateway の再確認を強制します。ヘルスと診断は既定で外部ネットワークへ接続せず、完全な確認はユーザーが「診断を実行」をクリックしたときだけ実行されます。パネルには直近 20 件のマスク済みヘルス変化（`health-history.json`、連続する同一状態は重複排除）とクリアボタンが表示され、現在の状態で安全なアクション（今すぐ同期、モデル一覧を更新、ローカル Hermes/profile を再検出、診断を実行）のボタンだけを表示します。SSH/HTTP ではローカル専用の検出アクションを表示せず、更新ロックでは診断のみを提供します。ページが再表示またはフォーカスされたときは静かにヘルスを更新し（非表示ページは要求せず）、進行中の非強制要求を共有して古い応答を無視します。
- 状態確認の失敗で前回の成功スナップショットは消えません。`status` と `connectionHealth` は `lastSuccess`、`lastAttemptAt`、`lastSuccessAt`、`failureCount`、`nextRetryAt` を返します。失敗時は 30 秒 → 60 秒 → 2 分 → 5 分（上限）の指数バックオフで再試行し、成功でリセットします。更新ロックは引き続き 15 秒の短い TTL で速やかに低下します。プロバイダー同期ヘルスは `healthy` / `drift` / `skipped` / `unknown` / `degraded` を区別し、選択された同期範囲に従って `base_url`、モデル一覧、デフォルトモデルの差分を読み取り専用で検出します（`config.yaml` は書き換えません）。差分が見つかるとヘルスパネルに「今すぐ同期」ボタンが表示されます。

## リモート呼び出し（同一アカウント）

プラグインがローカルまたは SSH の Hermes モードで動いている場合、`remoteWorkspace: true` を宣言し、Cindy が同じアカウントの他のコンピューターにエンジンを提供できるようにします（プラグイン設定の「リモート呼び出しを許可」は Cindy 側が管理し、既定はオフ）。

リモートタスクではエントリが `--cindy-remote-workspace` を受け取ります:

- **ローカルモード**: `${HERMES_HOME:-~/.hermes}/profiles/cindy-remote-*` にローカルの使い捨てプロファイルを作成して起動します。一時設定には `gateway.standalone: true` も強制し、named プロファイルがホスト gateway の multiplex 一覧に依存せず独自の短命 gateway を起動します。
- **SSH モード**: 先に SSH 経由でリモートノードの `${HERMES_HOME:-~/.hermes}/profiles/cindy-remote-*` に使い捨てプロファイルを作成し、`HERMES_HOME` をそのプロファイル、`cwd` を空のサンドボックスディレクトリにしてリモート Hermes を起動します。一時設定には `gateway.standalone: true` を強制し、一時 named profile がリモート既定 gateway の multiplex 一覧に依存せず、独自の短命 gateway を起動できるようにします。これにより単一プロファイルの gateway が `profile_parked (only one profile exists (nothing to multiplex))` で拒否する問題を、Hermes ソース・既定プロファイル・systemd gateway 設定を変更せずに回避します。

両モード共通の隔離ルール:

- `platform_toolsets.acp` を `[]` に強制し、個人の `plugins` / `mcp_servers` / `hooks` 設定を削除し、空のサンドボックスディレクトリで実行します。
- Cindy が `session/new` または `session/fork` で渡す HTTP MCP サーバー（例 `cindy_exec`、`cindy_helper`）のみ利用可能で、非 MCP ツール呼び出しはブロックしてタスクをフェイルクローズします。
- `.env` / 認証情報 / モデルキャッシュを元プロファイルからシンボリックリンクで共有し、終了時に一時プロファイルと bootstrap 記録を削除します。
- ゲスト共有（`--cindy-guest-workspace`）と HTTP API モードのリモート呼び出しは引き続き非対応で、フェイルクローズで終了します。

## Cindy プロバイダー同期

プラグイン常駐中は、Cindy ローカル `custom_providers` テーブル（読み取り専用）から選択したプロバイダーを取得します。設定ページのプロバイダー一覧は `listCindyProviders` から取得し、既定の自動一致は Hermes プロファイルの `model.provider`（ID または表示名で一致）、次に設定済みプロバイダー、最後に最初の有効なプロバイダーへフォールバックします。Cindy に利用可能なプロバイダーがない場合はエラーにせず `skipped`（`no-provider-configured`）を返します。そのプロバイダー行だけを読み取り専用で読み、`baseUrl` を正として Hermes プロファイル `config.yaml` の `model.base_url`（プロファイルがそのプロバイダーを使う場合）と `providers.<id>.base_url` を更新します。同期はプラグイン起動、モデルピッカー更新、設定保存、有効期間中 60 秒ごとに実行されます。URL のみ同期し、API キーは Hermes プロファイル自身の `.env` に残します。

同期の堅牢化: worker は読み取り前に `custom_providers` テーブルと `runtimes` 列を確認し、`cindy-db-not-found`、`cindy-schema-unsupported`、`provider-base-url-invalid` などのエラーを区別します。SQLite は読み取り専用で開き `busy_timeout` を設定します。YAML 書き戻しは引用符付きスカラー、末尾コメント、CRLF に対応し、改行スタイル、ファイル権限、同時変更のリトライを保持します。失敗時は `config-busy` / `config-write-failed` を返し、元ファイルを壊しません。

プロバイダー完全連携とプレビュー:

- `url`: プロバイダー / モデルの `base_url` のみ同期（従来動作）。
- `url+models`: Cindy プロバイダー `runtimes` の利用可能なチャットモデルを `providers.<id>.models` に同期。埋め込み・判定系の非チャットモデルは除外。残存モデルの `context_window` などの既存設定は保持し、新規モデルは空マッピング、Cindy から削除されたモデルは削除します。
- `full`: `url+models` の後、現在の `model.default` が同期後に存在しない場合は最初の利用可能なモデルを選び、`providers.<id>.model` も同期します。
- 設定ページに同期範囲セレクターと「同期プレビュー」ボタンがあります。プレビューはファイルを書かずに base_url、モデルの追加/削除/維持、既定モデル変更を表示します。実際の同期は従来通り起動、更新、設定保存、定期確認で実行されます。
- Cindy プロバイダーに利用可能なチャットモデルがない場合、警告を出してモデル一覧同期をスキップし、既存モデル設定は変更しません。
- 設定ページに「今すぐ同期」ボタンと「同期履歴」パネル（直近 20 件の記録を `sync-history.json` に保存。キーや設定内容を含まないマスク済みデータ）および履歴消去ボタンを追加しました。連続する同一の成功・変更なし同期は 1 件にまとめ（`repeatCount`、`firstAt`、`lastAt`）、実際の変更や失敗がローリング枠から押し出されないようにします。旧 v1 履歴は読み込み時に圧縮され、次回書き込み時に v2 へ更新され、巨大または破損したファイルは安全にフォールバックします。
- `connectionHealth.components.providerSync` はローカルモードで現在の Cindy プロバイダーに対しても読み取り専用の差分チェックを行います（選択された同期範囲内の `base_url`、モデル一覧、デフォルトモデル）。SSH と HTTP は `unknown` のまま、プロバイダー未設定は `skipped` のままで、同期後に再確認すると差分は解消されます。ヘルスと診断には差分種別/件数のみを含め、設定ファイル全文や秘密情報は含めません。
- 同期が Hermes プロファイルの `config.yaml` を変更する前に、旧ファイルをプラグインデータディレクトリの `backups/<profile>/` に保存します（直近 10 件をローリング保持、権限 0600）。設定ページでバックアップ一覧を確認し、読み取り専用の差分プレビュー（先頭 500 行を比較し、変更の先頭 80 行を表示、URL 認証情報と秘密値の代入はマスク）と確認クリック後の復元ができます。復元前にも現在の設定を新しいバックアップとして保存し、復元後はバックアップ一覧、ヘルス、同期プレビューを更新します。

## エントリが処理する互換性

- Hermes の `session/new` は MCP サーバーを最大 16 個までしか受け付けません。エントリは名前で重複排除し、Cindy のコアサービスを優先して保持し、削除した名前を stderr に記録します。
- Hermes は HTTP MCP に対応していますが `initialize` で宣言しません。エントリが宣言を補うため、Cindy のツールブリッジと Orca Worker が動作します。
- Hermes の編集承認モードを Cindy の権限モードへ双方向マップします（`default` ↔ `ask`、`acceptEdits` ↔ `workspace_session`）。
- リモート/ゲストワークスペース要求は、Hermes のツールが Hermes の動作マシン上で実行されるため拒否されます。

設定ページは `zh-CN`、`en`、`ja`、`ko` に対応し、Cindy ホストが `/app-context` で提供する言語に従います（未知または取得失敗時は英語へフォールバックし、ブラウザや OS の言語は読みません）。レイアウトはホストのテーマ変数を使い、ダークモードのフォールバックと 480px の狭い画面向けブレークポイントを備えます。

## 診断センターとマスク済み診断レポート

- 設定ページの「診断を実行」ボタンは現在のフォーム設定を使い（保存前でも可）、ローカル / SSH / HTTP の確認と追加チェックをまとめて実行します:
  - プロファイル設定が存在し読み書き可能か（ローカルモード）
  - Cindy プロバイダー DB が読め、スキーマ互換で、base_url とチャットモデル数が取得できるか
  - プロバイダー同期プレビューが成功し、現在の範囲を報告できるか
  - モデル検出数（ローカル / SSH は ACP、HTTP は `/api/model/options`）
  - MCP ポリシー（セッションサーバーの重複排除と最大 16 件）
  - `remoteWorkspace` の対応状況
- 結果は `[OK]` / `[FAIL]` で表示され、「診断レポートをコピー」と「診断レポートを保存」ボタンがあります。保存するとマスク済みレポートを `hermes-harness-diagnostics-YYYYMMDD-HHMMSS.txt` としてダウンロードします。
- 失敗したチェック項目ごとに実行可能なローカライズ済みの修復ヒント（HTTPS への変更または平文 HTTP リスク確認、Token の再保存、既存 profile の選択、SSH リモート hermes パスの設定、Cindy モデルプロバイダー設定の確認など）を生成し、結果パネルとレポートの両方に表示します。
- 直近 10 回の診断はマスク済み要約としてプラグインデータディレクトリの `diagnostics-history.json`（権限 0600）に保存され、設定ページの「診断履歴」パネルと消去ボタンから確認できます。各履歴のマスク済みレポートを展開表示でき、「診断レポートをコピー/保存」ボタンを再利用できます。診断にはヘルス履歴の要約と直近エントリも含まれ、直近 5 件中 3 件以上が blocked の場合は `recurring-health-failure` の提案を追加します。
- レポートには分項の所要時間 `timings`、更新ロック状態 `updateLock`、モデルキャッシュ状態 `modelCache`、状態キャッシュの復旧情報 `statusCache`（`ok`、`failureCount`、`lastAttemptAt`、`lastSuccessAt`、`nextRetryAt`、`errorCode`）に加え、ヘルス履歴の要約（件数、blocked/degraded 回数、最新状態/理由、直近のマスク済みエントリ）も含まれます。提案は起動の遅さ、ネットワーク/TLS/プロキシ、更新ロック、Cindy プロバイダー未設定、モデルキャッシュの期限切れ、`provider-drift`、`recurring-health-failure` をカバーし、4 言語の実行可能なヒントを提供します。インポート検証エラーは構造化コードとローカライズされた `config-import-fix` 案内を返します。
- レポートはプレーンテキストで、プラグインバージョン、生成時刻、モード、ターゲット、チェック項目、エラーコードを含みます。出力前に Bearer Token、`sk-*` 形式のシークレット、`api_key` / `token` / `secret` / `password` の代入、URL 内埋め込み認証情報をマスクし、設定 Token や秘密鍵の内容は含めません。

## プロファイル自動検出と環境確認

- ローカルプロファイル入力は `${HERMES_HOME:-~/.hermes}/profiles/*/config.yaml` と既定ルート設定から取得したドロップダウンに変わりました。既存の設定値もフォールバック項目として保持します。
- SSH モードにはリモートプロファイルセレクターがあり、既定はリモートのデフォルトプロファイルです。確認実行または「環境を確認」をクリックするとリモートプロファイルが一覧表示されます。
- 「環境を確認」ボタンは 3 モードすべてで動作します:
  - ローカル: プロファイル設定、Hermes バージョン、`acp --check`、リモートワークスペース対応を確認します。
  - SSH: 1 回の SSH コマンドでリモート `$HOME`、Hermes パス/バージョン、リモートプロファイル一覧、選択プロファイルの存在、`acp --check` を収集します。
  - HTTP API: `baseUrl` と Token（Cindy 保管庫に保存済みの Token を使用）、`/health` バージョン、`/v1/capabilities` の機能/ランタイム、`/api/model/options` のモデルカタログを確認し、HTTP モードではリモートワークスペースが非対応である理由を表示します。

## 開発

パス解決は `node/paths.cjs` に集約され、macOS / Linux XDG / Windows と環境変数上書きに対応します。互換性スモークテストは `test/compatibility.test.cjs` にあります。

```bash
npm run check    # 全ソースの構文チェック
npm test         # すべてのテスト
npm run verify   # 構文チェック + すべてのテスト + 公式リリース事前チェック
```

安定性と診断: `node/error-codes.cjs` が正規のエラーコード一覧を定義し（未知の例外は `worker-failed` に正規化し、生の詳細はマスク）、プロファイル設定の書き込み・同期・バックアップ復元は worker 内で直列化されます。並行するモデル検出は単一フライトで共有され、設定・モデルキャッシュ・同期履歴・診断履歴・ヘルス履歴・バックアップの破損は安全な既定値へ戻すか不正入力を拒否し、後続の書き込みを妨げません。`npm run release-check` はマニフェスト、4 言語リソース、README、アイコン制限、ホスト駆動の言語ポリシー、ステージング済みパッケージ内容を検証し、`npm run stage` は `test/`・`.git/`・`node_modules/`・隠しファイル・`*.cindy` を除外したクリーンなステージングディレクトリを作成して `release-check --package-dir` を実行し、`npm run verify:remote -- <user@host>` は `._*` メタデータを除外して SSH 経由で遠端 POSIX ホスト上で `npm run verify` を実行し一時ディレクトリを削除します。

クロスプラットフォーム動作: macOS/Linux は実行ファイルを直接起動し POSIX パスを使います。Windows は Hermes の `.cmd/.bat` シムに対応し、そのシムだけを引用符付き引数で `cmd.exe` 経由にし、通常のシムファイルを実行可能として扱い、設定・状態・ランタイムの原子的書き込みで一時的なリネームロックを再試行します。Windows でファイルシンボリックリンクが使えない場合、一時リモートワークスペースのプロファイルはプロファイル所有の認証ファイルをコピーするフォールバックを使います。

GitHub Actions（`.github/workflows/ci.yml`）は macOS、Windows、Linux で Node.js 24 を使い `npm run verify` と `npm run stage` を実行し、3 プラットフォームのテストを継続的に回帰確認します。

トラブルシューティングログ: `${HERMES_HOME:-~/.hermes}/profiles/<profile>/logs/errors.log` と Cindy のプラグイン/タスクログ。SSH モードではまず `hermes_status` で Hermes バージョンと `acp --check` を確認してください。ホワイトリスト外の追加 SSH 引数は保存時に拒否されます。
