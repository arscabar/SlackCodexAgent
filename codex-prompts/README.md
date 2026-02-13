# Codex Prompts

이 폴더는 Codex CLI용 운영 프롬프트 템플릿입니다.

## 포함 파일

- `slack-loop.md`
- `slack-team-resume.md`

## 설치 방법

1. 로컬 Codex 프롬프트 디렉토리 생성:
   - `~/.codex/prompts/`
2. 이 폴더의 `.md` 파일을 `~/.codex/prompts/`로 복사
3. Codex CLI에서 프롬프트 이름으로 호출

## 참고

- 각 파일의 `$ARGUMENTS`는 실행 시 전달 인자를 의미합니다.
- 프로젝트별로 수정해도 되지만, 원본 워크플로우(상태 복구/루프 재개)는 유지하는 것을 권장합니다.
