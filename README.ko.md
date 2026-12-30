# Hermes Harness

Hermes Agent를 Cindy의 실행 엔진(ACP)으로 실행합니다. 이 플러그인은 이 컴퓨터의 독립적인 프로필에서 Hermes를 실행하거나, SSH로 다른 노드에서 실행하거나, `baseUrl + API Token`으로 LAN 또는 공개 도메인의 Hermes HTTP API Server에 연결할 수 있습니다.

## 설정 방법

1. Hermes CLI를 설치하고 로그인하거나 프로필을 구성합니다.
   - 로컬 모드 기본 프로필은 `cindy`이며 위치는 `~/.hermes/profiles/cindy`입니다.
   - 모델 공급자는 Hermes 프로필 자체의 `config.yaml`과 `.env`에서 설정합니다.
2. Cindy에서 이 플러그인을 설치하거나 업데이트하고 **플러그인 → Hermes Harness** 설정을 엽니다.
3. 실행 모드를 선택하고 저장합니다.
   - **로컬**: 이 컴퓨터에서 `hermes -p <profile> acp`를 실행합니다. 파일 작업과 명령은 실제 프로젝트 디렉터리에 적용됩니다. `profile`을 `default`로 설정하면 `-p` 없이 Hermes 기본 프로필을 사용합니다.
   - **SSH**: `ssh user@host`로 설정한 노드에서 `hermes acp`를 실행합니다. 포트, 개인 키, ProxyJump, 원격 `hermes` 경로, 허용 목록의 추가 SSH 옵션을 지원합니다. 세션 작업 디렉터리는 설정한 원격 디렉터리로 바뀌며, 비워 두면 SSH로 원격 `$HOME`을 조회해 사용합니다. Cindy MCP 서버는 노드에서 로컬 stdio 도구에 접근할 수 없으므로 생략됩니다.
   - **HTTP API**: `baseUrl` + API Token으로 Hermes API Server에 연결합니다(예: `https://hermes.example.com`; LAN에서는 `http://192.0.2.10:8642`도 가능하지만 설정 페이지에서 평문 HTTP 위험 확인이 필요합니다). ACP 진입점은 `session/new`, `session/load`, `session/resume`, `session/fork`, `session/prompt`, 도구 이벤트, `session/request_permission`을 `/api/sessions`, `/api/sessions/{id}/fork`, `/chat/stream`, `/v1/runs/{id}/approval`로 변환합니다. 분기된 HTTP 세션은 원본 세션의 모델과 추론 수준을 상속합니다. `session/list`는 `/api/sessions`를 프록시하고, `session/load` / `session/resume`은 응답 전에 `/api/sessions/{id}/messages`를 ACP 기록 업데이트로 재생합니다. 모델 선택과 추론 수준은 `/api/model/options`에서 가져오며 텍스트와 인라인 이미지 프롬프트를 지원합니다. Token은 Cindy 보안 저장소 `hermes_api_token`에 저장되고 플러그인 Node worker 메모리에만 보관됩니다. 설정 파일과 ACP 진입점에는 전달되지 않으며, worker의 로컬 루프백 브리지를 통해 서버에 접근합니다.

## 설정

설정은 플랫폼 사용자 데이터 디렉터리에 저장됩니다(macOS `~/Library/Application Support/cindy-hermes/settings.json`, Linux `$XDG_DATA_HOME/cindy-hermes/settings.json` 또는 `~/.local/share/cindy-hermes/settings.json`, Windows `%APPDATA%\cindy-hermes\settings.json`; 권한 0600, 비밀 정보 없음). 같은 디렉터리에 마스킹된 상태 캐시 `status-cache.json`(상태 요약과 소요 시간만, Token 없음)과 마스킹된 상태 기록 `health-history.json`(최근 20개 상태 변화, Token과 설정 전문 없음)도 저장됩니다. 경로 재정의: `HERMES_HARNESS_SETTINGS`(설정 파일), `HERMES_HARNESS_RUNTIME`(런타임 브리지 파일), `HERMES_HARNESS_DATA_DIR`(플러그인 데이터 디렉터리), `HERMES_HARNESS_HEALTH_HISTORY`(상태 기록 파일), `HERMES_HOME`(Hermes 루트, 기본 `~/.hermes`). 상태 확인 타임아웃은 기본적으로 `hermes --version` 8초, `acp --check` 10초이며 `HERMES_HARNESS_CLI_TIMEOUT_MS` / `HERMES_HARNESS_ACP_CHECK_TIMEOUT_MS`로 밀리초 단위 재정의할 수 있습니다. 플랫폼 경로가 아직 없으면 기존 `~/.local/share/cindy-hermes/settings.json`도 계속 사용합니다.

| 필드 | 기본값 | 설명 |
|---|---|---|
| `mode` | `local` | `local` / `ssh` / `http` |
| `profile` | `cindy` | 로컬 모드 프로필. `default`는 Hermes 기본 프로필(`-p` 없음) |
| `hermesPath` | 비어 있음 | `hermes` 실행 파일의 절대 경로(선택). 저장 전에 `hermes --version`으로 확인 |
| `cindyProviderId` | 비어 있음 | Hermes 프로필로 동기화할 Cindy 공급자 ID. 비어 있으면 자동 일치(Hermes 프로필 `model.provider`, 다음 설정된 공급자, 마지막으로 첫 번째 유효 공급자. 사용 가능한 공급자가 없으면 동기화를 건너뜀) |
| `syncScope` | `url` | 동기화 범위: `url`은 URL만, `url+models`는 채팅 모델 목록도, `full`은 기본 모델도 보정 |
| `sshHost` | 비어 있음 | SSH 대상(`user@host`). SSH 모드에서 필수 |
| `sshCwd` | 비어 있음 | 원격 세션 작업 디렉터리(절대 경로). 비우면 SSH로 원격 `$HOME` 확인 |
| `sshPort` | 비어 있음 | SSH 포트(1–65535). 비우면 기본 포트 또는 ssh 설정 사용 |
| `sshIdentityFile` | 비어 있음 | 로컬 개인 키 경로. 절대 경로 또는 `~/`로 시작 |
| `sshProxyJump` | 비어 있음 | 점프 호스트 `user@host` 또는 `user@host:port`(`ssh -J`) |
| `sshHermesPath` | 비어 있음 | 원격 `hermes` 명령 이름 또는 경로. 기본 `hermes` |
| `sshExtraArgs` | 비어 있음 | 허용 목록 추가 SSH 인수: `-4/-6/-C/-q/-v`와 제한된 `-o Key=Value`(예 `ConnectTimeout=10`) |
| `sshProfile` | 비어 있음 | SSH 원격 프로필. 비어 있거나 `default`면 원격 기본 프로필 |
| `baseUrl` | 비어 있음 | HTTP API 모드의 Hermes API Server 루트 URL(보통 `https://`, 경로 접두사 가능) |
| `allowInsecureHttp` | `false` | 평문 `http://` URL로 API Token을 보내기 전에 필요한 명시적 위험 확인 |

저장된 설정이 없을 때 레거시 환경 변수(`HERMES_MODE`, `HERMES_PROFILE`, `HERMES_ACP_HOST`, `HERMES_REMOTE_CWD`, `HERMES_BINARY`, `HERMES_BASE_URL`)도 대체 값으로 사용됩니다. 저장 설정이 우선합니다. HTTP API Token은 설정 파일에 저장되지 않으며 설정 페이지에서 입력해 Cindy 보안 저장소에 저장합니다. `CINDY_DATA_DIR`을 명시적으로 설정하면 공급자 동기화는 나열된 디렉터리만 검색하며 플랫폼 기본 Cindy 데이터 디렉터리(Windows `%APPDATA%\Cindy` / `%LOCALAPPDATA%\Cindy`, macOS `~/Library/Application Support/Cindy`, Linux `$XDG_CONFIG_HOME/Cindy`)를 추가하지 않습니다.

`hermes_status` 도구는 사용 가능 여부와 ACP 의존성을 확인하고 엔진 상태와 권한 모드를 Cindy에 보고합니다. 상태 확인은 연결 설정과 일방향 Token 다이제스트로 구분한 키로 `status-cache.json` 또는 메모리 캐시를 읽습니다. 성공 결과는 5분, 실패 결과는 30초부터 최대 5분까지 지수 백오프, Hermes 업데이트 잠금은 15초 동안 유효합니다(실패 시에도 마지막 성공 스냅샷을 유지하고 구 v1 캐시는 자동 이전됩니다). `status { refresh: true }`와 설정 페이지의 다시 확인/상태 새로고침은 강제로 실시간 확인합니다. 첫 확인은 `hermes --version`과 `hermes acp --check`를 병렬 실행하고, 같은 연결의 동시 요청은 single-flight로 한 번만 실행하며, 만료된 성공 캐시는 이전 결과를 먼저 반환하고 백그라운드에서 새로고침합니다. `.hermes-update-in-progress` 마커나 CLI 업데이트 잠금 문구를 감지하면 전체 타임아웃을 기다리지 않고 즉시 `hermes-update-in-progress`(`retryable: true`, 제안 `hermes-update`)를 반환하며 업데이트 프로세스를 종료하지 않습니다. 반환되는 `timings`에는 마스킹된 `versionMs` / `acpCheckMs` / `totalMs`가 포함됩니다. `sync`에는 `status`(`ok` / `error`), `ok`, `lastAttemptAt`, `lastSuccessAt`, `failureCount`, `lastError`, `nextCheckAt`, `providerId`, `baseUrl`, `error` 등의 구조화 진단이 포함되며 설정 페이지에도 최근 동기화 결과가 표시됩니다. 로컬과 SSH 모델 목록은 worker가 짧은 수명의 Hermes ACP 세션을 시작해 `session/new`가 반환한 모델 목록을 읽습니다(SSH는 먼저 원격 `$HOME` 확인). 모델 카탈로그는 플러그인 데이터 디렉터리의 `model-cache.json`(권한 0600, 자격 증명 없음)에 저장됩니다. 로컬/SSH ACP 캐시는 30분, HTTP API 캐시는 5분 동안 유효합니다. 재시작한 worker는 디스크 캐시를 즉시 재사용합니다. worker는 TTL 만료 시점에 맞춰 백그라운드 새로고침을 자동 예약하고 실패한 새로고침은 백오프 후 재시도합니다. 새로고침 중에도 이전 목록을 반환하며, 새로고침 실패나 빈 카탈로그 응답 시 이전 캐시로 대체합니다. 설정 페이지와 `hermes_status`는 캐시 출처, 업데이트 시간, 모델 수, 최신/새로고침 대기 상태를 표시합니다. 설정 페이지에는 “모델 목록 새로고침” 버튼도 있어 TTL과 실패 백오프를 무시하고 모델 카탈로그를 강제로 다시 가져와 발견된 모델 목록을 표시하며, 새로고침 실패 시 이전 캐시를 유지합니다. 플러그인은 프로필 `.env` 자격 증명을 읽지 않습니다. HTTP API 모드는 `baseUrl` + Token을 설정한 뒤 worker 브리지를 통해 `/api/model/options`를 읽고 Bearer Token으로 `/health`와 `/v1/capabilities`를 확인합니다. 평문 `http://`는 설정 페이지에서 명시적으로 확인하지 않으면 거부됩니다. 로컬 HTTP 브리지는 `/health`, `/api/*`, `/v1/*`만 허용하며 경로 순회, 백슬래시, 인코딩된 순회 경로를 거부합니다. 원격 API 오류 메시지는 마스킹되고 SSE 이벤트 버퍼는 1 MiB로 제한됩니다. SSH 대상은 선행 하이픈을 거부하고 대괄호 IPv6 호스트를 지원하며 `ssh` 실행 전에 방어적 호스트 검사를 수행합니다. HTTP API 확인과 모델 카탈로그 요청은 일시적 네트워크 오류, HTTP 429, 5xx를 최대 3회 재시도하며 인증 오류는 즉시 반환합니다. HTTP ACP 모드에서는 선택한 모델이 지원한다고 알린 추론 수준만 선택지로 표시하고, 스트림 사고 이벤트를 `agent_thought_chunk` 업데이트로, 도구 진행 이벤트를 실행 중 `tool_call_update` 알림으로 변환하며, `/api/model/options`를 일시적으로 사용할 수 없을 때 저장된 모델 캐시로 대체합니다. `hermes_status` 결과에는 간단한 `health` 요약(`state`, `reasonCode`, `failureCount`, `lastAttemptAt`, `lastSuccessAt`, `nextRetryAt`, 컴포넌트 상태, 공급자 드리프트 종류, 안전한 `actions`, 기록 개수와 최근 변화)도 포함되며 동일한 캐시 상태·모델 캐시·동기화 결과를 재사용하고 추가 Hermes CLI 프로세스를 실행하지 않습니다. 자격 증명이나 profile 설정 전문은 포함하지 않습니다. `hermes_status`는 선택 매개변수 `refresh`(boolean: 상태 캐시를 우회해 실시간 확인하며, `light` 모드의 `connectionHealth`에서도 로컬 Gateway를 프로브하지 않고 상태만 갱신)와 `compact`(boolean: `ok`, `mode`, `target`, `version`, `health`, `modelCache`, `sync`, `publish` 요약만 반환하고 전체 `status.output`, 원본 `publish.sync`, 모델 목록을 제외)를 지원합니다. 매개변수 없이 호출하면 기존 전체 응답과 호환됩니다.

설정 페이지는 비밀번호가 아닌 연결 설정을 `hermes-harness-config-YYYYMMDD-HHMMSS.json`으로 내보낼 수 있습니다(schemaVersion, exportedAt, generator, 허용된 설정 필드만 포함; API Token, 비밀, 캐시, 로그, 기록은 내보내지 않으며 `allowInsecureHttp`는 항상 false로 초기화). 가져오기 미리보기는 64 KB 제한, schema 버전, 필드 허용 목록을 검증하고 필드 차이와 경고(호환되지 않는 경로, 실행 파일/profile/SSH 키 없음, 평문 HTTP 확인)를 표시합니다. 폼에 채우기만 하며 자동 저장하지 않습니다. 평문 HTTP를 가져오면 `allowInsecureHttp: false`를 유지하고 위험 확인을 다시 체크해야 하며, HTTP 설정을 가져온 경우 저장 전에 API Token을 다시 입력해야 합니다.

진단 막대에는 “지원 번들 내보내기” 버튼(`hermes-harness-support-YYYYMMDD-HHMMSS.json`)도 제공되어 플랫폼 정보, 허용된 비비밀 설정(`allowInsecureHttp: false`), 상태 요약, 상태/동기화/진단 기록, 최신 마스킹 진단 보고서를 함께 내보냅니다. 전체 256 KB 제한(초과 시 오래된 기록 항목이나 긴 보고서를 잘라내고 `truncated: true` 표시)을 적용하며, `.env`, 보안 저장소, 공급자 인증, profile 설정 전문은 읽지 않고 손상되거나 누락된 기록 파일은 빈 기록으로 처리합니다.

로직 페이지는 공급자 동기화, 브리지 설정, 상태 게시, 상태 확인을 직렬화해 시작, 설정 저장, 상태 도구, 주기적 확인이 서로 덮어쓰지 않도록 합니다. 주기적 동기화와 상태 새로고침은 지터 간격을 사용하고 연속 실패 시 지수 백오프하면서 마지막으로 사용 가능한 결과를 유지합니다. HTTP 모드는 세션 생성, 모델 카탈로그, 승인, 취소 요청에 타임아웃을 적용하고 SSE 스트림에는 연결과 유휴 타임아웃을 둡니다. 세션 취소 시 SSE를 중단하고 가능한 한 `/v1/runs/{id}/stop`을 호출합니다. 승인 프롬프트는 타임아웃 시 기본적으로 거부됩니다.

## 빠른 연결 및 연결 상태

- 설정 페이지 상단에 현재 호스트명, profile, 채널 요약을 표시합니다. **빠른 연결**은 로컬 Hermes 자동 감지와 권장 설정 사용 및 테스트를 제공합니다. 감지는 로컬 경로, Hermes 설정, profile 목록만 읽고 Hermes CLI를 실행하지 않습니다. 권장 profile은 기존 `cindy`, 다음 `default`, 다음 첫 번째 기존 profile을 우선합니다.
- **저장 및 테스트**는 폼과 연결(경로/profile, 기본 상태, 모델 검색 가능 여부)을 먼저 검증하고 통과한 경우에만 저장합니다. 실패하면 입력을 유지하고 항목별 결과, 오류 코드, 현지화된 수정 제안을 표시하며 저장하지 않습니다. 고급 항목(Hermes 경로, 동기화 범위, 미리보기 동기화)은 기본적으로 접혀 있고, **원클릭 유지관리**에 환경 다시 감지, 모델 목록 새로고침, 동기화 미리보기, 백업 보기/복원을 모았습니다. 플러그인은 Hermes 소스 수정, Hermes 프로세스 종료, 시스템 프록시/DNS/TLS 변경, 업데이트 잠금 삭제를 하지 않습니다.
- **연결 상태** 패널은 Hermes, profile, Gateway, 모델 캐시, 공급자 동기화, 업데이트 잠금을 요약하고 마지막 성공 시간, 다음 자동 새로고침 시간, 최근 실패 이유, 연속 실패 횟수, 다음 재시도 시간을 표시합니다. 상태는 `healthy` / `degraded` / `blocked` 세 단계이며 현지화된 다음 단계 안내를 제공합니다. 상태 새로고침은 실시간 상태 확인과 로컬 Gateway 재확인을 강제합니다. 상태와 진단은 기본적으로 외부 네트워크를 탐색하지 않으며, 전체 확인은 사용자가 진단 실행을 클릭할 때만 수행합니다. 패널은 최근 20개 마스킹된 상태 변화(`health-history.json`, 연속 동일 상태 중복 제거)와 기록 지우기 버튼을 표시하고 현재 상태에서 안전한 작업 버튼(지금 동기화, 모델 목록 새로고침, 로컬 Hermes/profile 다시 감지, 진단 실행)만 보여 줍니다. SSH/HTTP에서는 로컬 전용 감지 작업을 표시하지 않으며 업데이트 잠금에서는 진단만 제공합니다. 페이지가 다시 보이거나 포커스를 받으면 조용히 상태를 새로고침하고(숨겨진 페이지는 요청하지 않음), 진행 중인 비강제 요청을 공유하며 오래된 응답을 무시합니다.
- 상태 확인 실패로 이전 성공 스냅샷이 지워지지 않습니다. `status`와 `connectionHealth`는 `lastSuccess`, `lastAttemptAt`, `lastSuccessAt`, `failureCount`, `nextRetryAt`을 반환합니다. 실패 재시도는 30초 → 60초 → 2분 → 5분(상한) 지수 백오프하며 성공 시 초기화되고, 업데이트 잠금은 계속 15초의 짧은 TTL로 빠르게 저하됩니다. 공급자 동기화 상태는 `healthy` / `drift` / `skipped` / `unknown` / `degraded`를 구분하며, 선택된 동기화 범위에서 `base_url`, 모델 목록, 기본 모델 차이를 읽기 전용으로 감지합니다(`config.yaml`은 쓰지 않음). 드리프트가 감지되면 상태 패널에 지금 동기화 버튼이 표시됩니다.

## 원격 호출(동일 계정)

플러그인이 로컬 또는 SSH Hermes 모드로 실행 중이면 `remoteWorkspace: true`를 선언해 Cindy가 같은 계정의 다른 컴퓨터에 엔진을 제공할 수 있습니다(플러그인 설정의 “원격 호출 허용”은 Cindy가 관리하며 기본은 꺼짐).

원격 작업에서는 진입점이 `--cindy-remote-workspace`를 받습니다:

- **로컬 모드**: `${HERMES_HOME:-~/.hermes}/profiles/cindy-remote-*` 아래에 로컬 일회용 프로필을 만들고 Hermes를 시작합니다. 임시 설정에도 `gateway.standalone: true`를 강제하여 named 프로필이 호스트 gateway의 multiplex 목록에 의존하지 않고 자체 단명 gateway를 시작하도록 합니다.
- **SSH 모드**: 먼저 SSH로 원격 노드의 `${HERMES_HOME:-~/.hermes}/profiles/cindy-remote-*` 아래에 일회용 프로필을 만들고, `HERMES_HOME`을 해당 프로필로, `cwd`를 빈 샌드박스 디렉터리로 지정해 원격 Hermes를 시작합니다. 임시 설정에는 `gateway.standalone: true`를 강제로 기록해 임시 named profile이 원격 기본 gateway의 multiplex 목록에 의존하지 않고 자체 단명 gateway를 시작하도록 합니다. 이렇게 하면 단일 프로필 gateway가 `profile_parked (only one profile exists (nothing to multiplex))`로 거부하는 문제를 Hermes 소스, 기본 프로필, systemd gateway 설정을 변경하지 않고 해결합니다.

두 모드 공통 격리 규칙:

- `platform_toolsets.acp`를 `[]`로 강제하고 개인 `plugins` / `mcp_servers` / `hooks` 설정을 제거하며 빈 샌드박스 디렉터리에서 실행합니다.
- Cindy가 `session/new` 또는 `session/fork`로 전달하는 HTTP MCP 서버(예: `cindy_exec`, `cindy_helper`)만 사용 가능하며 비 MCP 도구 호출은 차단하고 작업을 페일 클로즈합니다.
- `.env` / 인증 자격 증명 / 모델 캐시를 원본 프로필에서 심볼릭 링크로 공유하고 종료 시 임시 프로필과 bootstrap 기록을 삭제합니다.
- 게스트 공유(`--cindy-guest-workspace`)와 HTTP API 모드의 원격 호출은 계속 지원하지 않으며 페일 클로즈로 종료합니다.

## Cindy 공급자 동기화

플러그인이 상주하는 동안 Cindy 로컬 `custom_providers` 테이블(읽기 전용)에서 선택한 공급자를 읽습니다. 설정 페이지 공급자 목록은 `listCindyProviders`에서 제공하며, 기본 자동 일치 옵션은 Hermes 프로필의 `model.provider`(ID 또는 표시 이름 일치), 다음 설정된 공급자, 마지막으로 첫 번째 유효 공급자 순으로 대체합니다. Cindy에 설정된 공급자가 없으면 오류 대신 `skipped`(`no-provider-configured`)를 반환합니다. 해당 공급자 행만 읽기 전용으로 읽고 `baseUrl`을 기준으로 Hermes 프로필 `config.yaml`의 `model.base_url`(프로필이 해당 공급자를 사용하는 경우)과 `providers.<id>.base_url`을 업데이트합니다. 동기화는 플러그인 시작, 모델 선택기 새로고침, 설정 저장, 활성 기간 60초마다 실행됩니다. URL만 동기화하며 API 키는 Hermes 프로필 자체 `.env`에 남습니다.

동기화 강화: worker는 읽기 전에 `custom_providers` 테이블과 `runtimes` 컬럼을 확인하고 `cindy-db-not-found`, `cindy-schema-unsupported`, `provider-base-url-invalid` 등의 오류를 구분합니다. SQLite는 읽기 전용으로 열고 `busy_timeout`을 설정합니다. YAML 쓰기는 따옴표 스칼라, 인라인 주석, CRLF를 지원하며 줄바꿈 스타일, 파일 권한, 동시 수정 재시도를 유지합니다. 실패 시 `config-busy` / `config-write-failed`를 반환하고 원본 파일을 손상시키지 않습니다.

공급자 전체 연동 및 미리보기:

- `url`: 공급자/모델 `base_url`만 동기화(기존 동작).
- `url+models`: Cindy 공급자 `runtimes`의 사용 가능한 채팅 모델을 `providers.<id>.models`에 동기화합니다. 임베딩/판정 등 비채팅 모델은 제외합니다. 남아 있는 모델의 `context_window` 같은 기존 설정은 유지하고 새 모델은 빈 매핑, Cindy에서 삭제된 모델은 제거합니다.
- `full`: `url+models` 후 현재 `model.default`가 동기화 목록에 없으면 첫 번째 사용 가능한 모델을 선택하고 `providers.<id>.model`도 동기화합니다.
- 설정 페이지에 동기화 범위 선택기와 “동기화 미리보기” 버튼이 있습니다. 미리보기는 파일을 쓰지 않고 base_url, 모델 추가/제거/유지, 기본 모델 변경을 표시합니다. 실제 동기화는 기존처럼 시작, 새로고침, 설정 저장, 주기적 확인에서 실행됩니다.
- Cindy 공급자에 사용 가능한 채팅 모델이 없으면 경고를 표시하고 모델 목록 동기화를 건너뛰며 기존 모델 설정을 변경하지 않습니다.
- 설정 페이지에 “지금 동기화” 버튼과 “동기화 기록” 패널(`sync-history.json`에 저장되는 최근 20개, 키나 설정 내용이 없는 마스킹 기록) 및 기록 지우기 버튼을 추가했습니다. 연속된 동일한 성공·변경 없음 동기화는 하나로 합쳐(`repeatCount`, `firstAt`, `lastAt`) 실제 변경이나 실패가 순환 창에서 밀려나지 않게 합니다. 구 v1 기록은 읽을 때 압축되고 다음 쓰기에서 v2로 업그레이드되며, 과대하거나 손상된 파일은 안전하게 대체됩니다.
- `connectionHealth.components.providerSync`는 로컬 모드에서 현재 Cindy 공급자에 대해서도 읽기 전용 드리프트 검사를 수행합니다(선택된 동기화 범위의 `base_url`, 모델 목록, 기본 모델). SSH와 HTTP는 `unknown`, 공급자 미설정은 `skipped`로 유지되며 동기화 후 다시 확인하면 드리프트가 사라집니다. 상태와 진단에는 차이 종류/개수만 포함되며 설정 파일 전문이나 비밀은 포함되지 않습니다.
- 동기화가 Hermes 프로필의 `config.yaml`을 수정하기 전에 이전 파일을 플러그인 데이터 디렉터리의 `backups/<profile>/`에 저장합니다(최근 10개 롤링 보관, 권한 0600). 설정 페이지에서 백업 목록을 확인하고 읽기 전용 차이 미리보기(앞쪽 500줄 비교, 변경된 앞쪽 80줄 표시, URL 자격 증명과 비밀 값 할당 마스킹) 및 확인 클릭 후 복원을 사용할 수 있습니다. 복원 전에도 현재 설정을 새 백업으로 저장하고, 복원 후 백업 목록·상태·동기화 미리보기를 새로고침합니다.

## 진입점이 처리하는 호환성

- Hermes의 `session/new`는 MCP 서버를 최대 16개까지만 허용합니다. 진입점은 이름으로 중복을 제거하고 Cindy 핵심 서비스를 우선 유지하며 제거된 이름을 stderr에 기록합니다.
- Hermes는 HTTP MCP를 지원하지만 `initialize`에서 선언하지 않습니다. 진입점이 선언을 보완해 Cindy 도구 브리지와 Orca Worker가 동작합니다.
- Hermes 편집 승인 모드를 Cindy 권한 모드로 양방향 매핑합니다(`default` ↔ `ask`, `acceptEdits` ↔ `workspace_session`).
- 원격/게스트 작업 공간 요청은 Hermes 도구가 Hermes가 실행되는 컴퓨터에서 동작하므로 거부됩니다.

설정 페이지는 `zh-CN`, `en`, `ja`, `ko`를 지원하며 Cindy 호스트가 `/app-context`로 제공하는 언어를 따릅니다(알 수 없거나 읽기 실패 시 영어로 대체하며 브라우저나 OS 언어는 읽지 않습니다). 레이아웃은 호스트 테마 변수를 사용하며 다크 모드 대체 색상과 480px 좁은 화면 브레이크포인트를 제공합니다.

## 진단 센터 및 마스킹된 진단 보고서

- 설정 페이지의 “진단 실행” 버튼은 현재 폼 설정을 사용하며(저장 전에도 가능) 로컬 / SSH / HTTP 확인과 추가 검사를 함께 실행합니다:
  - 프로필 설정이 존재하고 읽기/쓰기 가능한지(로컬 모드)
  - Cindy 공급자 DB를 읽을 수 있고 스키마가 호환되며 base_url과 채팅 모델 수를 얻을 수 있는지
  - 공급자 동기화 미리보기가 성공하고 현재 범위를 보고하는지
  - 모델 검색 수(로컬 / SSH는 ACP, HTTP는 `/api/model/options`)
  - MCP 정책(세션 서버 중복 제거 및 최대 16개 제한)
  - `remoteWorkspace` 지원 여부
- 결과는 `[OK]` / `[FAIL]`로 표시되며 “진단 보고서 복사”와 “진단 보고서 저장” 버튼이 있습니다. 저장하면 마스킹된 보고서를 `hermes-harness-diagnostics-YYYYMMDD-HHMMSS.txt` 파일로 다운로드합니다.
- 실패한 각 검사 항목에는 실행 가능한 현지화된 수정 제안이 생성됩니다(HTTPS 사용 또는 평문 HTTP 위험 확인, Token 다시 저장, 기존 profile 선택, SSH 원격 hermes 경로 입력, Cindy 모델 공급자 설정 열기 등). 결과 패널과 보고서 모두에 표시됩니다.
- 최근 10회 진단은 마스킹된 요약으로 플러그인 데이터 디렉터리의 `diagnostics-history.json`(권한 0600)에 저장되며, 설정 페이지의 “진단 기록” 패널과 기록 지우기 버튼에서 확인·삭제할 수 있습니다. 각 기록의 마스킹된 보고서를 펼쳐 볼 수 있으며 “진단 보고서 복사/저장” 버튼을 그대로 사용할 수 있습니다. 진단에는 상태 기록 요약과 최근 항목도 포함되며, 최근 5개 중 3개 이상이 blocked이면 `recurring-health-failure` 제안을 추가합니다.
- 보고서에는 단계별 소요 시간 `timings`, 업데이트 잠금 상태 `updateLock`, 모델 캐시 상태 `modelCache`, 상태 캐시 복구 정보 `statusCache`(`ok`, `failureCount`, `lastAttemptAt`, `lastSuccessAt`, `nextRetryAt`, `errorCode`)와 상태 기록 요약(개수, blocked/degraded 횟수, 최근 상태/이유, 최근 마스킹된 항목)도 포함됩니다. 제안은 느린 시작, 네트워크/TLS/프록시, 업데이트 잠금, Cindy 공급자 미설정, 모델 캐시 만료, `provider-drift`, `recurring-health-failure`를 다루며 4개 언어의 실행 가능한 안내를 제공합니다. 가져오기 검증 오류는 구조화 코드와 현지화된 `config-import-fix` 안내를 반환합니다.
- 보고서는 플러그인 버전, 생성 시간, 모드, 대상, 검사 항목, 오류 코드를 포함한 일반 텍스트입니다. 출력 전 Bearer Token, `sk-*` 형식 비밀, `api_key` / `token` / `secret` / `password` 할당, URL 내장 자격 증명을 마스킹하며 설정 Token이나 개인 키 내용은 포함하지 않습니다.

## 프로필 자동 검색 및 환경 확인

- 로컬 프로필 입력은 `${HERMES_HOME:-~/.hermes}/profiles/*/config.yaml`과 기본 루트 설정에서 채운 드롭다운으로 바뀌었습니다. 기존 설정값도 대체 항목으로 유지합니다.
- SSH 모드에는 원격 프로필 선택기가 추가되었고 기본은 원격 기본 프로필입니다. 확인을 실행하거나 “환경 확인”을 클릭하면 원격 프로필이 나열됩니다.
- “환경 확인” 버튼은 세 모드 모두에서 동작합니다:
  - 로컬: 프로필 설정, Hermes 버전, `acp --check`, 원격 작업 공간 지원 여부를 확인합니다.
  - SSH: 한 번의 SSH 명령으로 원격 `$HOME`, Hermes 경로/버전, 원격 프로필 목록, 선택 프로필 존재 여부, `acp --check`를 수집합니다.
  - HTTP API: `baseUrl`과 Token(Cindy 보안 저장소에 저장된 Token 사용), `/health` 버전, `/v1/capabilities` 기능/런타임, `/api/model/options` 모델 카탈로그를 확인하고 HTTP 모드에서 원격 작업 공간이 지원되지 않는 이유를 표시합니다.

## 개발

경로 해석은 `node/paths.cjs`에 모여 있으며 macOS / Linux XDG / Windows와 환경 변수 재정의를 지원합니다. 호환성 스모크 테스트는 `test/compatibility.test.cjs`에 있습니다.

```bash
npm run check    # 모든 소스 구문 검사
npm test         # 모든 테스트 실행
npm run verify   # 구문 검사 + 모든 테스트 + 공식 릴리스 사전 점검
```

안정성과 진단: `node/error-codes.cjs`가 표준 오류 코드 목록을 정의하며(알 수 없는 예외는 `worker-failed`로 정규화하고 원본 상세는 마스킹), 프로필 설정 쓰기·동기화·백업 복원은 worker 내부 큐로 직렬화됩니다. 동시 모델 발견은 단일 실행으로 공유되고, 설정·모델 캐시·동기화 기록·진단 기록·상태 기록·백업 파일이 손상되면 안전한 기본값으로 복구하거나 잘못된 입력을 거부해 이후 쓰기를 막지 않습니다. `npm run release-check`는 매니페스트, 4개 언어 리소스, README, 아이콘 제한, 호스트 주도 언어 정책, 스테이징 패키지 내용을 검증하며, `npm run stage`는 `test/`·`.git/`·`node_modules/`·숨김 파일·`*.cindy`를 제외한 깨끗한 스테이징 디렉터리를 생성하고 `release-check --package-dir`를 실행하며, `npm run verify:remote -- <user@host>`는 `._*` 메타데이터 없이 SSH로 원격 POSIX 호스트에서 `npm run verify`를 실행하고 임시 디렉터리를 정리합니다.

크로스 플랫폼 동작: macOS/Linux는 실행 파일을 직접 실행하고 POSIX 경로를 사용합니다. Windows는 Hermes의 `.cmd/.bat` 셰임을 지원하며 해당 셰임만 인용된 인수와 함께 `cmd.exe`를 거쳐 실행하고, 일반 셰임 파일을 실행 가능으로 판단하며, 설정·상태·런타임 원자적 쓰기에서 일시적 이름 변경 잠금을 재시도합니다. Windows에서 파일 심볼릭 링크를 사용할 수 없으면 임시 원격 작업 공간 프로필은 프로필 소유 자격 증명 파일 복사로 대체합니다.

GitHub Actions(`.github/workflows/ci.yml`)는 macOS, Windows, Linux에서 Node.js 24로 `npm run verify`와 `npm run stage`를 실행해 세 플랫폼 테스트를 지속적으로 회귀 검증합니다.

문제 해결 로그: `${HERMES_HOME:-~/.hermes}/profiles/<profile>/logs/errors.log` 및 Cindy 플러그인/작업 로그. SSH 모드에서는 먼저 `hermes_status`로 Hermes 버전과 `acp --check`를 확인하세요. 허용 목록 밖의 추가 SSH 인수는 저장 시 거부됩니다.
