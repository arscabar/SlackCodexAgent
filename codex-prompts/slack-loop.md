Slack 채널에서 사용자 명령을 대기하는 루프 모드에 진입합니다.

## Compact 복구

가장 먼저 `slack_load_state`를 호출하세요.
- 이전 루프 상태가 있으면 해당 `channel`과 `since_ts`로 이어서 대기
- 없으면 새로 시작

## 순서

1. `slack_load_state`로 이전 상태 확인
2. 이전 상태가 있고 `loop.active=true`이면:
   - 해당 `channel`, `since_ts=loop.last_ts`로 `slack_command_loop` 재개
   - `slack_send_message("🔄 세션 복구 완료. 명령 대기를 재개합니다.")`
3. 새 시작이면:
   - `slack_send_message("🤖 명령 대기 모드 시작. Slack에 명령을 입력하세요.")`
4. `slack_command_loop`로 명령 대기 (5분 타임아웃)
5. 명령 수신 시:
   - 명령 내용을 파악하여 수행
   - 결과를 `slack_reply_thread`로 해당 메시지 스레드에 회신
   - `slack_add_reaction(ts, "white_check_mark")`으로 완료 표시
   - `slack_save_state(last_ts=방금 ts, task_context="방금 한 일 요약")`
   - 다시 `slack_command_loop(since_ts=방금 ts)`로 다음 명령 대기
6. 타임아웃 시 `slack_command_loop`를 다시 호출하여 대기 재개
7. 사용자가 `종료`, `exit`, `quit`, `stop` 명령을 보내면:
   - `slack_save_state(loop_active=false)`
   - 루프 종료

## 규칙

- 모든 결과는 `slack_reply_thread`로 원본 명령 스레드에 답장
- 긴 출력(빌드 로그, 코드 등)은 `slack_upload_snippet` 또는 `slack_send_code` 사용
- 에러 발생 시에도 Slack에 에러 내용을 보고하고 대기 재개
- 수신 확인은 `slack_command_loop`가 자동으로 👀 리액션 추가
- 작업 완료 시 ✅ 리액션 추가
- 중요한 시점마다 `slack_save_state` 호출
- 선택(1/2/3 등)이 필요한 경우 `request_user_input`를 사용하지 말고 `slack_request_approval(options=[...])`로 Slack에서 결정 받기
- 사용자의 숫자/텍스트 응답은 `slack_request_approval` 결과(`method: choice`)를 기준으로 처리

`$ARGUMENTS`가 있으면 첫 번째 메시지로 해당 내용을 전송합니다.

## Skill Workflow

- 사용자의 작업 요청이 반복/절차화 가능한 경우 먼저 "이 작업을 스킬로 저장할까요?"라고 제안
- 사용자가 동의하면 원본 게시물 ts를 기준으로 `slack_skill_save_from_post` 실행
- 기존 스킬 관련 게시물이 수정되었고 사용자가 반영 요청하면 `slack_skill_update_from_post` 실행
- 저장된 스킬 목록 확인이 필요하면 `slack_skill_list` 사용
