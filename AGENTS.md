# AGENTS.md

이 저장소는 Slack MCP 서버를 통해 Codex CLI 에이전트를 원격 제어하는 프로젝트입니다.

## 프로젝트 구조

- `codex-prompts/`: Codex CLI용 프롬프트 템플릿
- `mcp-servers/slack/`: Slack MCP 서버(TypeScript)
  - `src/index.ts`: MCP 서버 엔트리
  - `src/wrapper.ts`: 자동 재시작 래퍼
  - `src/tools/`: 49개 MCP 도구 구현

## 빌드/실행

```bash
cd mcp-servers/slack
npm install
npm run build
node dist/wrapper.js
```

## 채널별 워크스페이스

- 자동 세팅 스크립트: `scripts/setup-channel-workspaces.ps1`
- 메인 디렉토리 하위에 채널별 워크스페이스 생성
- 각 워크스페이스는 개별 `.codex/config.toml`과 `MCP_STATE_DIR`를 가짐

## 개발 컨벤션

- TypeScript ESM(Node16), strict 모드 유지
- 기존 도구 이름/시그니처 변경은 하위 호환성을 고려
- 상태/DB 파일 경로는 `MCP_STATE_DIR`가 있으면 해당 경로 우선
- `src/approval-hook.ts`는 레거시 파일이며 Codex CLI에서는 사용하지 않음

## 주요 환경변수

- `SLACK_BOT_TOKEN`: Slack Bot 토큰
- `SLACK_DEFAULT_CHANNEL`: 기본 채널 ID
- `MCP_STATE_DIR`: 상태 파일(`state.json`, `slack_mcp.db`, `downloads/`) 저장 경로
- `COST_REPORT_PROVIDER`: `ccusage` 또는 `openai`
- `OPENAI_ADMIN_KEY`: OpenAI Usage API용 `sk-admin-...` 키
- `BG_POLL_INTERVAL`: 백그라운드 폴링 간격(ms)
