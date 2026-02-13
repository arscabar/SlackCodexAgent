# SlackCodexAgent

Slack 기반 Codex CLI 원격 제어 및 멀티 에이전트 팀 관리 MCP 서버입니다.

## 구성

```text
codex-prompts/                      # Codex CLI 프롬프트 템플릿
├── slack-loop.md
└── slack-team-resume.md

mcp-servers/slack/                  # Slack MCP 서버
├── src/
│   ├── index.ts
│   ├── wrapper.ts
│   ├── approval-hook.ts            # 레거시(Claude 전용), Codex에서는 미사용
│   └── tools/                      # 총 49개 도구
├── package.json
├── tsconfig.json
└── .env.example
```

## 빠른 시작

```bash
git clone https://github.com/arscabar/SlackCodexAgent.git
cd SlackCodexAgent/mcp-servers/slack
npm install
npm run build
```

## Codex CLI 등록

`~/.codex/config.toml` 예시:

```toml
[mcp_servers.slack]
command = "node"
args = ["C:/path/to/SlackCodexAgent/mcp-servers/slack/dist/wrapper.js"]
env = { SLACK_BOT_TOKEN = "xoxb-your-bot-token", SLACK_DEFAULT_CHANNEL = "C0123456789", MCP_STATE_DIR = "C:/path/to/SlackCodexAgent/mcp-servers/slack", COST_REPORT_PROVIDER = "openai", OPENAI_ADMIN_KEY = "sk-admin-..." }
tool_timeout_sec = 300
required = true
```

- `tool_timeout_sec`는 반드시 `300` 이상으로 설정하세요.
- `slack_command_loop`, `slack_request_approval`는 장시간 폴링 도구라 Codex 기본 60초 타임아웃에서 중단됩니다.
- Windows 경로는 `C:/...` 형식을 권장합니다.
- Codex CLI는 샌드박스로 안전성이 확보되므로 approval-hook 연결이 필요 없습니다.

## 채널별 워크스페이스 자동 세팅

채널마다 별도 워크스페이스(메인 디렉토리 하위 폴더)를 만들고 싶다면 아래 스크립트를 1회 실행하세요.

```powershell
pwsh -File .\scripts\setup-channel-workspaces.ps1
```

팝업(UI) 방식으로 실행:

```powershell
pwsh -File .\scripts\setup-channel-workspaces-gui.ps1
```

비대화식(한 번에 실행) 예시:

```powershell
pwsh -File .\scripts\setup-channel-workspaces.ps1 `
  -MainDir "D:/work/main" `
  -SlackBotToken "xoxb-..." `
  -OpenAIAdminKey "sk-admin-..." `
  -AutoDiscoverChannels
```

스크립트가 자동으로 수행하는 작업:

- 메인 디렉토리 생성 (기본: `./workspaces`)
- 공개채널 자동 발견 후 채널별 워크스페이스 폴더 생성
- 워크스페이스별 `.codex/config.toml` 생성
  - `SLACK_DEFAULT_CHANNEL`을 해당 채널 ID로 고정
  - `MCP_STATE_DIR`을 워크스페이스 내부 경로로 분리
  - `COST_REPORT_PROVIDER="openai"` + `OPENAI_ADMIN_KEY` 자동 설정
  - `tool_timeout_sec = 300` 자동 설정
- 워크스페이스별 `start-codex.ps1` 생성
- `workspace-map.json`, `open-workspace.ps1` 생성

실행 후 운영 방식:

- 채널마다 Codex 인스턴스를 별도 실행
- 각 인스턴스는 자기 워크스페이스에서만 작업
- 각 채널은 자기 워크스페이스와 1:1 매핑
- `start-codex.ps1`는 `slack-loop` 프롬프트를 자동 주입해 Slack 대기 루프로 시작
- 일반 대화로 시작하려면 `start-codex-manual.ps1` 사용

## 환경 변수

- `SLACK_BOT_TOKEN` (필수)
- `SLACK_DEFAULT_CHANNEL` (권장)
- `MCP_STATE_DIR` (선택): `state.json`, `slack_mcp.db`, `downloads/` 경로 오버라이드
- `COST_REPORT_PROVIDER` (권장): `openai`
- `OPENAI_ADMIN_KEY` (권장): `sk-admin-...`
- `AUTO_JOIN_PUBLIC_CHANNELS` (선택, 기본 `true`): 공개채널 자동 참가 활성화
- `AUTO_JOIN_INTERVAL_MS` (선택, 기본 `300000`): 자동 참가 스캔 주기(ms)
- `AUTO_JOIN_MAX_PER_CYCLE` (선택, 기본 `50`): 한 사이클 최대 join 수
- `AUTO_JOIN_DELAY_MS` (선택, 기본 `250`): 채널 join 사이 대기(ms)

## 비용 리포트 프로바이더

- 권장 운영값: `COST_REPORT_PROVIDER=openai`
- 필수 키: `OPENAI_ADMIN_KEY=sk-admin-...`

## 제공 도구

총 49개 도구를 제공하며, 주요 범주는 다음과 같습니다.

- 기본 통신/응답
- 명령 루프/인박스
- 팀 관리/팀 컨텍스트
- 승인/파일 전송
- 상태 저장/복구/비용 리포트
- 대시보드/운영

상세 도구 설명은 `mcp-servers/slack/README.md`를 참고하세요.

## 라이선스

MIT
