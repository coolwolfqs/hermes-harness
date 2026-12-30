# Hermes Harness

Run Hermes Agent as a Cindy execution engine (ACP). The plugin can run Hermes on this computer with an isolated profile, over SSH on another node, or through a remote Hermes HTTP API Server (LAN address or public domain) using `baseUrl + API Token`.

## Setup

1. Install Hermes CLI and sign in / configure a profile.
   - Local mode default: profile `cindy`, located at `~/.hermes/profiles/cindy`.
   - Configure the model provider in the Hermes profile itself (`config.yaml` + `.env`).
2. Install or update this plugin in Cindy and open its settings in **Plugins → Hermes Harness**.
3. Choose the run mode and save:
   - **Local**: runs `hermes -p <profile> acp` on this computer; task files and commands therefore touch the real project directory.
   - **SSH**: runs `hermes acp` on the configured node through `ssh user@host`, with optional port, identity file, ProxyJump, remote `hermes` command path and whitelisted extra SSH options. The session working directory is rewritten to the configured remote directory; when empty, the plugin first resolves the remote `$HOME` over SSH and uses it. Cindy MCP servers are omitted because the node cannot reach local stdio tools.
   - **HTTP API**: connects to a Hermes API Server by `baseUrl` + API Token (for example `https://hermes.example.com`; a LAN address such as `http://192.0.2.10:8642` also works but requires an explicit plaintext-HTTP risk confirmation in the settings page). The ACP entry translates `session/new`, `session/load`, `session/resume`, `session/fork`, `session/prompt`, tool events and `session/request_permission` to Hermes HTTP API endpoints (`/api/sessions`, `/api/sessions/{id}/fork`, `/chat/stream`, `/v1/runs/{id}/approval`); forked HTTP sessions inherit the source session's model and reasoning effort; `session/list` proxies `/api/sessions`, and `session/load` / `session/resume` replay `/api/sessions/{id}/messages` as ACP history updates before responding. Model choices and reasoning effort come from `/api/model/options`; text + inline image prompts are supported. The token is stored in Cindy's secret vault under `hermes_api_token` and held only by the plugin Node worker's memory; settings files and the ACP entry never see it. The entry reaches the remote server through a local loopback bridge in the worker.

## Settings

Settings are stored in the platform user data directory (macOS `~/Library/Application Support/cindy-hermes/settings.json`, Linux `$XDG_DATA_HOME/cindy-hermes/settings.json` or `~/.local/share/cindy-hermes/settings.json`, Windows `%APPDATA%\cindy-hermes\settings.json`; mode 0600, no secrets). The same directory holds the redacted status cache `status-cache.json` (status summaries and timings only, never tokens) and the redacted health history `health-history.json` (newest 20 state changes, no tokens or config contents). Path overrides: `HERMES_HARNESS_SETTINGS` for the settings file, `HERMES_HARNESS_RUNTIME` for the runtime bridge file, `HERMES_HARNESS_DATA_DIR` for the plugin data directory, `HERMES_HARNESS_HEALTH_HISTORY` for the health history file, and `HERMES_HOME` for the Hermes root (default `~/.hermes`). Status CLI timeouts default to 8 s for `hermes --version` and 10 s for `acp --check`, overridable in milliseconds with `HERMES_HARNESS_CLI_TIMEOUT_MS` and `HERMES_HARNESS_ACP_CHECK_TIMEOUT_MS`. An existing legacy `~/.local/share/cindy-hermes/settings.json` continues to be used when the platform path does not exist yet.

| Field | Default | Notes |
|---|---|---|
| `mode` | `local` | `local`, `ssh`, or `http` |
| `profile` | `cindy` | Profile for local mode; `default` uses Hermes' default profile (no `-p` flag) |
| `hermesPath` | empty | Optional absolute path to the `hermes` executable; checked with `hermes --version` before saving |
| `cindyProviderId` | empty | Cindy provider ID to sync; empty means auto-match (Hermes profile `model.provider`, then configured provider, then the first valid provider; sync is skipped when none is configured) |
| `syncScope` | `url` | Sync scope: `url` only; `url+models` also syncs the chat model list; `full` also reconciles the default model |
| `sshHost` | empty | SSH target for SSH mode (`user@host`); required in SSH mode |
| `sshCwd` | empty | Session working directory on the remote node (absolute path); empty resolves the remote `$HOME` over SSH |
| `sshPort` | empty | SSH port (1–65535); empty uses the default port or ssh config |
| `sshIdentityFile` | empty | Local private key path, absolute or starting with `~/` |
| `sshProxyJump` | empty | Bastion as `user@host` or `user@host:port`, passed to `ssh -J` |
| `sshHermesPath` | empty | Remote `hermes` command name or path; defaults to `hermes` |
| `sshExtraArgs` | empty | Whitelisted extra SSH arguments: `-4/-6/-C/-q/-v` and restricted `-o Key=Value` (e.g. `ConnectTimeout=10`) |
| `sshProfile` | empty | SSH remote profile; empty or `default` uses the remote default profile |
| `baseUrl` | empty | Hermes API Server root URL for HTTP API mode (prefer `https://`; optional path prefix) |
| `allowInsecureHttp` | `false` | Required explicit confirmation before using a plaintext `http://` URL with the API Token |

Legacy environment variables (`HERMES_MODE`, `HERMES_PROFILE`, `HERMES_ACP_HOST`, `HERMES_REMOTE_CWD`, `HERMES_BINARY`, `HERMES_BASE_URL`) still work as fallbacks when the saved settings file does not exist. Saved settings take precedence. The HTTP API token is never stored in the settings file; enter it on the plugin settings page (saved to Cindy's secret vault). When `CINDY_DATA_DIR` is explicitly set, provider sync only searches the listed directories and does not append default platform Cindy data directories (`%APPDATA%\Cindy` / `%LOCALAPPDATA%\Cindy` on Windows, `~/Library/Application Support/Cindy` on macOS, or `$XDG_CONFIG_HOME/Cindy` on Linux).

The `hermes_status` tool checks availability and ACP dependencies and reports engine state and permission modes to Cindy. Status checks read `status-cache.json` or the in-memory cache keyed by connection config and a one-way token digest: success results stay fresh for 5 minutes, failures start at 30 seconds and back off exponentially up to 5 minutes, and a Hermes update lock for 15 seconds (the previous successful snapshot is kept alongside failures; legacy v1 cache records migrate automatically); `status { refresh: true }` and the settings page Refresh/Re-check buttons force a live check. First checks run `hermes --version` and `hermes acp --check` in parallel, concurrent requests for the same connection are single-flight, and a stale success returns the previous result while refreshing in the background. A live `.hermes-update-in-progress` marker or CLI update-lock text immediately returns `hermes-update-in-progress` (`retryable: true`, suggestion `hermes-update`) without waiting for the full timeout or stopping the updater. The returned `timings` include redacted `versionMs`, `acpCheckMs` and `totalMs`. Its `sync` result includes structured diagnostics: `status` (`ok` / `error`), `ok`, `lastAttemptAt`, `lastSuccessAt`, `failureCount`, `lastError`, `nextCheckAt`, `providerId`, `baseUrl` and `error`; the settings page also shows the latest sync result. Local and SSH model lists are discovered by the worker through a short-lived Hermes ACP session: it reads the model inventory returned by `session/new` (SSH first resolves the remote `$HOME`). The catalog is persisted in `model-cache.json` in the plugin data directory (mode 0600, no credentials): local/SSH ACP records stay fresh for 30 minutes while HTTP API records stay fresh for 5 minutes; a restarted worker reuses the disk cache immediately; the worker also schedules automatic background refreshes at TTL expiry and retries failed refreshes after backoff, serving stale entries while refreshing and falling back to the old cache whenever a refresh fails or returns an empty catalog. The settings page and `hermes_status` show the cache source, update time, model count and fresh/stale state. The settings page also provides a Refresh models button that forces a fresh catalog lookup (bypassing TTL and failure backoff), shows the discovered model list and still keeps the old cache when the refresh fails. The plugin never reads profile `.env` credentials. HTTP API mode reads `/api/model/options` through the worker bridge only after the user configures `baseUrl` + Token, and checks `/health` + `/v1/capabilities` with the bearer token. Plaintext `http://` URLs are refused unless the user explicitly confirms the risk in the settings page. The local HTTP bridge only accepts `/health`, `/api/*` and `/v1/*`, rejects traversal/backslash/encoded traversal paths, remote API error messages are redacted, and SSE event buffers are capped at 1 MiB. SSH targets reject leading hyphens and support bracketed IPv6 hosts with a defensive host check before spawning `ssh`. HTTP API checks and model catalog requests retry transient network errors, HTTP 429 and 5xx up to 3 attempts, while auth errors are returned immediately. In HTTP ACP mode, reasoning effort options follow the selected model’s advertised efforts, streaming thought events become `agent_thought_chunk` updates, tool progress events become running `tool_call_update` notifications, and model discovery falls back to the persisted model cache when `/api/model/options` is temporarily unavailable. The `hermes_status` result also includes a compact `health` summary (`state`, `reasonCode`, `failureCount`, `lastAttemptAt`, `lastSuccessAt`, `nextRetryAt`, component states, provider drift kinds, safe `actions` and history counts/last change) built from the same cached status, model cache and sync data without starting another Hermes CLI process; credentials and raw profile configuration are never included. `hermes_status` also accepts optional `refresh` (boolean: bypass the status cache for a live check and ask `connectionHealth` to refresh status in `light` mode without probing the local gateway) and `compact` (boolean: return a compact summary with `ok`, `mode`, `target`, `version`, `health`, `modelCache`, `sync` and `publish` metadata, omitting full `status.output`, raw `publish.sync` and model lists); calling it with no arguments keeps the existing full response.

The settings page can export the non-secret connection configuration as `hermes-harness-config-YYYYMMDD-HHMMSS.json` (schemaVersion, exportedAt, generator and whitelisted config fields only; API Token, secrets, cache, logs and history are never exported, and `allowInsecureHttp` is always reset to false). Import preview validates a 64 KB size limit, schema version and field whitelist, lists field differences and warnings (incompatible paths, missing executable/profile/SSH key, plaintext HTTP confirmation), and only fills the form without saving. Imported plaintext HTTP keeps `allowInsecureHttp: false` and requires checking the risk confirmation again; imported HTTP configs require re-entering the API Token before saving.

The diagnostics bar also provides an Export support bundle button (`hermes-harness-support-YYYYMMDD-HHMMSS.json`) containing platform metadata, whitelisted non-secret config (`allowInsecureHttp: false`), health summary, health/sync/diagnostics histories and the latest redacted diagnostics report. It is capped at 256 KB (trimming oldest history entries or long report text and setting `truncated: true`), never reads `.env`, vaults, provider auth or raw profile configs, and treats corrupted/missing history files as empty.

The logic page serializes provider sync, bridge configuration, status publishing and status checks so startup, settings saves, status tool calls and periodic checks cannot overwrite each other. Periodic sync and status refreshes use jittered intervals and exponential backoff on consecutive failures while keeping the last usable result. HTTP mode applies timeouts to session creation, model catalog, approvals and cancellation requests, with separate connect and idle timeouts for SSE streams; cancelling a session aborts the SSE stream and best-effort calls `/v1/runs/{id}/stop`, while approval prompts time out and default to deny.

## Quick connect and connection health

- The top of the settings page shows the current host, profile and channel summary. **Quick connect** offers Detect local Hermes and Use recommended and test: detection only inspects local paths, Hermes config and profiles without launching the Hermes CLI; the recommended profile prefers an existing `cindy`, then `default`, then the first existing profile.
- **Save and test** validates the form and connection first (path/profile, basic status, model discoverability) and only saves after it passes; on failure it keeps your inputs, shows per-check results with error codes and localized fix suggestions, and does not save. Advanced fields (Hermes path, sync scope, preview sync) are collapsed by default; **Quick maintenance** groups probe environment, refresh model catalog, preview sync and view/restore backups. The plugin never modifies Hermes source, stops Hermes processes, changes system proxy/DNS/TLS, or deletes update locks.
- The **connection health** panel summarizes Hermes, profile, Gateway, model cache, provider sync and update lock, and shows last success, next auto refresh, latest failure reason, failure count and next retry time. States are `healthy` / `degraded` / `blocked` with localized next-step hints; Refresh health forces a live status check and local Gateway probe. Neither health nor diagnostics performs outbound probing by default; full checks run only when you click Run diagnostics. The panel shows the latest 20 redacted health changes (`health-history.json`, consecutive identical states deduplicated) with a Clear history button, and shows only action buttons safe for the current state: Sync provider now, Refresh models, Detect local Hermes / profile, and Run diagnostics; SSH/HTTP never show local-only detect actions and an update lock only offers diagnostics. The page silently refreshes health when it becomes visible or regains focus (hidden pages skip requests), shares in-flight non-forced requests and ignores stale responses.
- Status failures never erase the previous successful snapshot: `status` and `connectionHealth` expose `lastSuccess`, `lastAttemptAt`, `lastSuccessAt`, `failureCount` and `nextRetryAt`; failed retries back off 30 s → 60 s → 2 min → 5 min (capped) and reset after success, while an update lock still degrades quickly with a 15 s TTL. Provider sync health distinguishes `healthy` / `drift` / `skipped` / `unknown` / `degraded`; drift is detected read-only from `base_url`, model list and default model differences within the selected scope without writing `config.yaml`, and the health panel shows a Sync provider now button when drift is detected.

## Remote invocation (same-account)

When the plugin runs in local or SSH Hermes mode it advertises `remoteWorkspace: true`, so Cindy can offer the engine to your other computers (the **Allow remote invocation** switch in the plugin settings is owned by Cindy and defaults to off).

For a remote task the entry receives `--cindy-remote-workspace`:

- **Local mode**: launches Hermes with a throwaway local profile under `${HERMES_HOME:-~/.hermes}/profiles/cindy-remote-*`; its temporary config also forces `gateway.standalone: true` so the named profile runs its own short-lived gateway without relying on the host gateway's multiplex list.
- **SSH mode**: prepares a throwaway profile on the remote node under `${HERMES_HOME:-~/.hermes}/profiles/cindy-remote-*` over SSH, then launches remote Hermes with `HERMES_HOME` pointing to that profile and cwd set to its empty sandbox directory. The remote profile config additionally forces `gateway.standalone: true`, so the temporary named profile starts its own short-lived gateway instead of relying on the remote default gateway's multiplex list. This avoids the single-profile gateway refusing a named profile with `profile_parked (only one profile exists (nothing to multiplex))` without modifying Hermes source, the default remote profile or the systemd gateway configuration.

Isolation rules in both modes:

- `platform_toolsets.acp` is forced to `[]`, personal `plugins` / `mcp_servers` / `hooks` configuration is removed, and the process cwd is an empty sandbox directory.
- Only the HTTP MCP servers Cindy passes in `session/new` or `session/fork` (for example `cindy_exec`, `cindy_helper`) are available as tools; non-MCP tool calls are blocked and fail the task closed.
- `.env` / auth credentials and model cache files are symlinked from the source profile; the temporary profile and its bootstrap record are removed on exit.
- Guest sharing (`--cindy-guest-workspace`) and remote invocation in HTTP API mode remain unsupported and exit closed.

## Cindy provider sync

When the plugin is resident it periodically reads the selected Cindy provider from Cindy's local custom_providers table. The settings provider dropdown is populated by `listCindyProviders`; the default Auto-match option follows the Hermes profile's `model.provider` (matched by ID or display name), then falls back to a configured provider, then the first valid provider; when Cindy has no configured provider, sync returns `skipped` (`no-provider-configured`) instead of failing. It reads only that provider row (read-only) with `baseUrl` as the source of truth, then updates `model.base_url` (when the profile uses that provider) and `providers.<id>.base_url` in the Hermes profile `config.yaml`. Sync runs on plugin start, model-picker refresh, settings save and every 60 seconds while the plugin is enabled. Only the URL is synced; API keys stay in the Hermes profile's own `.env`.

Sync hardening: the worker checks for the `custom_providers` table and `runtimes` column before reading and reports distinct errors such as `cindy-db-not-found`, `cindy-schema-unsupported` and `provider-base-url-invalid`; SQLite is opened read-only with `busy_timeout`. YAML writes handle quoted scalars, inline comments and CRLF while preserving line-ending style, file permissions and concurrent-modification retries; failures return `config-busy` / `config-write-failed` without corrupting the original file.

Provider full sync and preview:

- `url`: sync only the provider/model `base_url`, matching previous behavior.
- `url+models`: additionally sync usable chat models from Cindy provider `runtimes` into `providers.<id>.models`, filtering embedding/decision-style non-chat models; existing metadata such as context windows is preserved for models still present, new models get an empty mapping, and models removed from Cindy are removed.
- `full`: after `url+models`, if the current `model.default` is no longer in the synced list, select the first available model and sync `providers.<id>.model` as well.
- The settings page adds a Sync scope selector and a Preview sync button. Preview reports base_url, model add/remove/keep and default-model changes without writing the file; actual sync still runs on plugin start, refresh, settings save and the periodic check.
- If the Cindy provider has no usable chat models, model list sync is skipped with a warning and existing model configuration is left untouched.
- The settings page adds a Sync now button that triggers an immediate provider sync, plus a Sync history panel (newest 20 records, stored in `sync-history.json`, redacted: no keys or config contents) with a Clear history button. Consecutive identical successful no-change syncs are merged into one record (`repeatCount`, `firstAt`, `lastAt`) so real changes and failures are not pushed out of the rolling window; legacy v1 history files are compacted on read and upgraded to v2 on the next write, and oversized or corrupt files fall back safely.
- `connectionHealth.components.providerSync` also runs a read-only drift check in local mode against the current Cindy provider (`base_url`, model list and default model within the selected sync scope); SSH and HTTP stay `unknown`, no configured provider stays `skipped`, and syncing clears the drift on the next health check. Health and diagnostics include drift types/counts only, never config file contents or secrets.
- Before each sync modifies the Hermes profile `config.yaml`, the previous file is saved to the plugin data directory under `backups/<profile>/` (rolling newest 10, mode 0600). The settings page lists backups and offers a Preview diff button that compares a backup with the current config read-only using a bounded, redacted line diff (first 500 lines compared, first 80 changed lines shown, URL credentials and secret assignments masked). Restore still requires confirmation, saves the current config as a new backup first, then refreshes backups, health and sync preview.

## Compatibility handled by the entry

- Hermes rejects `session/new` with more than 16 MCP servers; the entry deduplicates servers by name, keeps Cindy's core services first and logs dropped names to stderr.
- Hermes supports HTTP MCP but does not advertise it in `initialize`; the entry adds the declaration so Cindy's tool bridge works (including Orca Workers).
- Hermes edit-approval modes are mapped to Cindy permission modes (`default` ↔ `ask`, `acceptEdits` ↔ `workspace_session`).
- Remote/guest workspace requests are refused because Hermes tools run on the machine Hermes runs on.

The settings page supports `zh-CN`, `en`, `ja` and `ko`, following the Cindy host language from `/app-context` (unknown or failed lookups fall back to English; it never reads the browser or OS language). The layout uses host theme variables with dark-mode fallbacks and a 480px narrow-screen breakpoint.

## Diagnostics center and redacted report


- The settings page provides a Run diagnostics button that uses the current form config (no need to save first) and combines local / SSH / HTTP probing with extra checks:
  - Profile config exists and is readable/writable (local mode)
  - Cindy provider database is readable, schema-compatible, with base_url and chat model count
  - Provider sync preview succeeds and reports the current scope
  - Model discovery count (local/SSH through ACP, HTTP through `/api/model/options`)
  - MCP policy note (session servers deduplicated and capped at 16)
  - `remoteWorkspace` support
- Results are shown as `[OK]` / `[FAIL]` with Copy and Save diagnostic report buttons; Save downloads the redacted report as `hermes-harness-diagnostics-YYYYMMDD-HHMMSS.txt`.
- Each failed check produces a localized, actionable suggestion (for example use HTTPS or confirm plaintext HTTP risk, re-save the Token, choose an existing profile, set the SSH Hermes path, or open Cindy model provider settings), included in both the result panel and the report.
- The newest 10 diagnostics runs are kept in the plugin data directory as redacted summaries (`diagnostics-history.json`, mode 0600), shown in a Diagnostics history panel with a Clear history button; each entry can open its redacted report inline and reuse the Copy/Save report buttons. Diagnostics also include the health history summary and recent entries; repeated blocked states (at least 3 of the newest 5) add a `recurring-health-failure` suggestion.
- Reports also include per-step `timings`, `updateLock` state, `modelCache` state, `statusCache` recovery details (`ok`, `failureCount`, `lastAttemptAt`, `lastSuccessAt`, `nextRetryAt`, `errorCode`) and health history (`entries`, `blockedCount`, `degradedCount`, `lastState`, `lastReason`, plus recent redacted entries); suggestions cover slow startup, network/TLS/proxy jitter, update locks, no configured Cindy provider, stale model cache, `provider-drift` and `recurring-health-failure`, with localized actionable guidance. Import validation errors return structured codes and localized `config-import-fix` guidance.
- The report is plain text containing plugin version, timestamp, mode, target, checks and error codes. Before output it redacts Bearer tokens, `sk-*` secrets, `api_key` / `token` / `secret` / `password` assignments and credentials embedded in URLs; it never includes the settings Token or private key contents.

## Profile discovery and environment probe


- The local profile input is now a dropdown populated from `${HERMES_HOME:-~/.hermes}/profiles/*/config.yaml` plus the default root config; an existing configured value is kept as a fallback option.
- SSH mode adds an SSH remote profile selector that defaults to the remote default profile; running the probe or clicking Probe environment lists the remote profiles.
- The Probe environment button works in all three modes:
  - Local: checks profile config, Hermes version and `acp --check`, and reports whether remote workspace is supported.
  - SSH: runs one SSH command to collect remote `$HOME`, Hermes path/version, remote profile list, whether the selected profile exists, and `acp --check`.
  - HTTP API: checks the base URL and Token (using the Token already saved in Cindy's vault), `/health` version, `/v1/capabilities` features/runtime, `/api/model/options` model catalog, and reports that remote workspace is not supported in HTTP mode with the reason.

## Development

Path resolution lives in `node/paths.cjs` and covers macOS / Linux XDG / Windows plus environment overrides. Compatibility smoke tests live in `test/compatibility.test.cjs`.

```bash
npm run check    # syntax-check all sources
npm test         # run all tests
npm run verify   # syntax checks + all tests + official release-check
```

Stability and diagnostics: `node/error-codes.cjs` defines the canonical error-code catalog (unknown exceptions normalize to `worker-failed` and raw details are redacted); profile config writes, syncs and backup restores are serialized through an in-worker queue; concurrent model discovery is single-flight; corrupted settings, model cache, sync history, diagnostics history, health history, and backup files recover to safe defaults or reject invalid input without breaking later writes. `npm run release-check` validates manifest fields, four locales, READMEs, icon bounds, host-driven locale policy and staged package contents; `npm run stage` creates a clean release staging directory (excluding `test/`, `.git/`, `node_modules/`, dotfiles and `*.cindy`) and runs `release-check --package-dir`; `npm run verify:remote -- <user@host>` runs `npm run verify` on a POSIX host over SSH without macOS `._*` metadata files and cleans up the remote temp directory.

Cross-platform behavior: macOS/Linux use direct executable spawning and POSIX paths; Windows accepts `.cmd/.bat` Hermes shims and routes only those shims through `cmd.exe` with quoted arguments, treats regular shim files as executable, and retries transient rename locks for atomic settings/state/runtime writes. Temporary remote-workspace profiles fall back to copying profile-owned credential files when file symlinks are unavailable on Windows.

GitHub Actions (`.github/workflows/ci.yml`) runs `npm run verify` and `npm run stage` on macOS, Windows and Linux with Node.js 24 so the three-platform test suite is checked continuously.

Troubleshooting logs: `${HERMES_HOME:-~/.hermes}/profiles/<profile>/logs/errors.log` and Cindy's plugin/task logs. In SSH mode, run `hermes_status` first to verify the Hermes version and `acp --check`; extra SSH arguments outside the whitelist are rejected on save.
