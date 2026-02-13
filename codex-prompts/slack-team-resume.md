Compact 또는 재시작 후 에이전트 팀 조율을 복구합니다.

## 복구 절차

1. `slack_load_state` 호출 → 팀 레지스트리 복원 (팀 ID, 채널, 멤버 목록)
2. 복원된 각 활성 팀에 대해:
   - `slack_team_status(team_id, post_to_channel=false)`로 현재 멤버 상태 확인
   - `slack_read_messages(channel=팀채널ID, limit=20)`으로 최근 활동 파악
   - 각 멤버 마지막 메시지를 분석해 진행 상태 파악
3. 팀 채널에 복구 알림:
   - `slack_team_broadcast(team_id, sender="lead", message="🔄 세션 복구. 현황을 확인 중입니다.")`
4. 중단된 작업이 있으면:
   - 해당 sub-leader/worker에게 `slack_team_send`로 현황 확인 요청
   - 또는 팀 채널 메시지를 추가로 읽어 진행 상태 추적
5. 복구 완료 후 정상 팀 운영 재개

## 핵심 원칙

- 팀 채널 Slack 메시지 히스토리가 진실의 원천(source of truth)
- `state.json`은 팀 ID/채널 ID/멤버 목록 중심의 빠른 복구 정보
- 실제 진행 상태는 Slack 채널 메시지로 판단
- sub-agent 프로세스는 compact 후에도 독립 실행 중일 수 있으므로, 최근 활동 확인 후 판단

## 주의사항

- lead가 compact되어도 sub-agent 메시지는 팀 채널에 계속 누적될 수 있음
- 필요 시 새 sub-agent 생성 또는 기존 sub-agent 완료 대기

`$ARGUMENTS`가 있으면 특정 팀 ID만 복구합니다. 없으면 모든 활성 팀을 복구합니다.
