# Slack MCP Server (Codex CLI)

Slack을 통해 Codex CLI 에이전트를 원격 제어하기 위한 MCP 서버입니다.

## 설치

```bash
cd mcp-servers/slack
npm install
npm run build
```

## Codex CLI 설정

`~/.codex/config.toml`:

```toml
[mcp_servers.slack]
command = "node"
args = ["C:/path/to/SlackCodexAgent/mcp-servers/slack/dist/wrapper.js"]
env = { SLACK_BOT_TOKEN = "xoxb-your-bot-token", SLACK_DEFAULT_CHANNEL = "C0123456789", MCP_STATE_DIR = "C:/path/to/SlackCodexAgent/mcp-servers/slack", COST_REPORT_PROVIDER = "openai", OPENAI_ADMIN_KEY = "sk-admin-..." }
tool_timeout_sec = 300
required = true
```

여러 채널을 채널별 워크스페이스로 분리 운영하려면 루트 스크립트를 사용하세요:

```powershell
pwsh -File .\scripts\setup-channel-workspaces.ps1
```

이 스크립트는 채널별 `.codex/config.toml`과 `MCP_STATE_DIR` 분리 경로를 자동 생성합니다.
기본값은 공개채널 자동 발견이며, OpenAI 비용 리포트 설정을 함께 넣습니다.
워크스페이스의 `start-codex.ps1`는 `slack-loop` 프롬프트를 자동으로 넣어 Slack 루프를 즉시 시작합니다.

## 중요한 설정

- `tool_timeout_sec`는 `300` 이상으로 설정하세요.
- `slack_command_loop`, `slack_request_approval`는 장시간 폴링이 필요합니다.
- Windows에서는 경로를 `C:/...` 형식으로 지정하는 것을 권장합니다.
- `approval-hook.ts`는 Codex CLI에서 사용하지 않는 레거시 파일입니다.
- 공개채널 자동 참가가 기본 활성화되어 새 공개채널을 주기적으로 자동 join합니다.

## 환경 변수

- `SLACK_BOT_TOKEN` (필수): Slack Bot User OAuth Token (`xoxb-...`)
- `SLACK_DEFAULT_CHANNEL` (권장): 기본 채널 ID
- `MCP_STATE_DIR` (선택): 상태/DB/다운로드 저장 경로
- `COST_REPORT_PROVIDER` (권장): `openai`
- `OPENAI_ADMIN_KEY` (권장): OpenAI Usage API용 `sk-admin-...`
- `BG_POLL_INTERVAL` (선택): 백그라운드 폴링 간격(ms)
- `AUTO_JOIN_PUBLIC_CHANNELS` (선택, 기본 `true`): 공개채널 자동 join on/off
- `AUTO_JOIN_INTERVAL_MS` (선택, 기본 `300000`): 자동 join 스캔 주기(ms)
- `AUTO_JOIN_MAX_PER_CYCLE` (선택, 기본 `50`): 사이클당 최대 join 수
- `AUTO_JOIN_DELAY_MS` (선택, 기본 `250`): join 사이 지연(ms)

## 비용 리포트

`slack_cost_report` 권장 설정:

```bash
COST_REPORT_PROVIDER=openai
OPENAI_ADMIN_KEY=sk-admin-...
```

## 제공 도구

총 49개 도구를 제공합니다.

- 기본 통신 + 응답
- 명령 루프 + 인박스
- 팀 관리 + 팀 컨텍스트
- 승인 + 파일
- 상태 + 비용
- 대시보드 + 운영

## App-Server Approval Bridge (Experimental)

`codex app-server` 프로토콜에서 오는 승인/입력 요청을 Slack으로 처리하려면:

```bash
cd mcp-servers/slack
npm run build
npm run app-server-bridge
```

필수 환경변수:
- `SLACK_BOT_TOKEN`
- `APP_SERVER_APPROVAL_CHANNEL` 또는 `SLACK_DEFAULT_CHANNEL`

옵션:
- `APP_SERVER_APPROVAL_TIMEOUT_SEC` (기본 300)
- `APP_SERVER_APPROVAL_POLL_MS` (기본 3000)
