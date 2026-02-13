/**
 * Approval tool: slack_request_approval
 *
 * Flow:
 * 1) Post approval request message to Slack
 * 2) Enqueue request into SQLite (approval_requests)
 * 3) Wait for external approval-worker to resolve the decision
 */

import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { SLACK_DEFAULT_CHANNEL } from "../types.js";
import { teams, getRoleIcon } from "../state.js";
import { slack, sleep } from "../slack-client.js";
import {
  logDecision,
  createApprovalRequest,
  getApprovalRequestById,
  timeoutApprovalRequest,
} from "../db.js";

export function registerApprovalTools(server: McpServer): void {
  server.tool(
    "slack_request_approval",
    "사용자에게 승인을 요청하고 응답을 대기합니다. 메인 채널에 승인 요청을 게시하고, 별도 approval-worker가 리액션/텍스트/선택 응답을 감시하여 결정을 반환합니다.",
    {
      title: z.string().describe("승인 요청 제목 (예: DB 마이그레이션 실행, 프로덕션 배포)"),
      description: z.string().describe("승인이 필요한 이유와 상세 설명"),
      team_id: z.string().optional().describe("팀 식별자 (팀 컨텍스트에서 요청 시)"),
      sender: z.string().optional().describe("요청하는 멤버 ID (팀 컨텍스트)"),
      options: z.array(z.string()).optional().describe("선택지 목록 (예: ['옵션A', '옵션B', '옵션C']). 미지정 시 승인/거부만."),
      channel: z.string().optional().describe("승인 요청을 보낼 채널 (미지정 시 메인 채널)"),
      timeout_seconds: z.number().min(30).max(600).default(300).describe("응답 대기 시간 (초). 기본 300초(5분)."),
      poll_interval_seconds: z.number().min(2).max(30).default(5).describe("DB 폴링 간격 (초). 기본 5초."),
    },
    async ({ title, description, team_id, sender, options, channel, timeout_seconds, poll_interval_seconds }) => {
      const ch = channel || SLACK_DEFAULT_CHANNEL;
      if (!ch) throw new Error("채널이 지정되지 않았습니다.");

      let teamContext = "";
      if (team_id && sender) {
        const team = teams.get(team_id);
        const member = team?.members.get(sender);
        const icon = member ? getRoleIcon(member.role) : "🤖";
        const trackStr = member?.track ? ` [${member.track}]` : "";
        teamContext = `\n요청자: ${icon} *${sender}*${trackStr} (팀 *${team_id}*)`;
      }

      let optionsText = "";
      if (options && options.length > 0) {
        optionsText = "\n\n*선택지:*\n" + options.map((o, i) => `${i + 1}️⃣ ${o}`).join("\n");
        optionsText += "\n\n_번호 또는 텍스트로 응답해주세요._";
      } else {
        optionsText = "\n\n✅ 승인 | ❌ 거부\n_리액션 또는 텍스트(승인/거부)로 응답해주세요._";
      }

      const approvalMsg = await slack.chat.postMessage({
        channel: ch,
        text: [
          `🔔 *[승인 요청]* ${title}`,
          teamContext,
          "",
          description,
          optionsText,
          "",
          `⏳ _${timeout_seconds}초 후 타임아웃_`,
        ].filter(Boolean).join("\n"),
        mrkdwn: true,
      });

      const approvalTs = approvalMsg.ts!;

      if (team_id) {
        const team = teams.get(team_id);
        if (team) {
          await slack.chat.postMessage({
            channel: team.channelId,
            text: `🔔 *승인 대기 중* — ${title}\n메인 채널에서 사용자 응답 대기 중...`,
            mrkdwn: true,
          });
        }
      }

      const approvalId = createApprovalRequest({
        channel_id: ch,
        message_ts: approvalTs,
        title,
        description,
        options,
        team_id,
        sender,
        timeout_seconds,
      });

      const deadline = Date.now() + timeout_seconds * 1000;
      const interval = poll_interval_seconds * 1000;

      while (Date.now() < deadline) {
        const row = getApprovalRequestById(approvalId);
        if (row && row.status !== "pending") {
          if (row.status === "approved" || row.status === "denied") {
            const approved = row.status === "approved";
            if (team_id) {
              logDecision({
                team_id,
                decision_type: "approval",
                question: title,
                answer: approved
                  ? `승인됨 (${row.decision_method || "worker"})`
                  : `거부됨 (${row.decision_method || "worker"})`,
                decided_by: row.decided_by || "user",
              });
            }
            return {
              content: [{
                type: "text",
                text: JSON.stringify({
                  ok: true,
                  approved,
                  method: row.decision_method || "worker",
                  user: row.decided_by,
                  reply_text: row.reply_text,
                  approval_ts: approvalTs,
                  message: approved ? "✅ 승인됨" : "❌ 거부됨",
                }, null, 2),
              }],
            };
          }

          if (row.status === "choice") {
            if (team_id) {
              logDecision({
                team_id,
                decision_type: "approval",
                question: title,
                answer: `선택: ${row.selected_option || row.reply_text || "(unknown)"}`,
                decided_by: row.decided_by || "user",
              });
            }
            return {
              content: [{
                type: "text",
                text: JSON.stringify({
                  ok: true,
                  approved: true,
                  method: "choice",
                  selected_option: row.selected_option,
                  selected_index: row.selected_index,
                  reply_text: row.reply_text,
                  user: row.decided_by,
                  approval_ts: approvalTs,
                  message: `선택됨: ${row.selected_option || row.reply_text || "(입력값)"}`,
                }, null, 2),
              }],
            };
          }

          if (row.status === "timeout") {
            return {
              content: [{
                type: "text",
                text: JSON.stringify({
                  ok: false,
                  approved: null,
                  reason: "timeout",
                  timeout_seconds,
                  approval_ts: approvalTs,
                  message: `⏰ ${timeout_seconds}초 동안 응답 없음. 작업을 중단하거나 다시 요청하세요.`,
                }, null, 2),
              }],
            };
          }
        }

        await sleep(interval);
      }

      timeoutApprovalRequest(approvalId);
      await slack.reactions.add({ channel: ch, name: "hourglass", timestamp: approvalTs }).catch(() => {});

      return {
        content: [{
          type: "text",
          text: JSON.stringify({
            ok: false,
            approved: null,
            reason: "timeout",
            timeout_seconds,
            approval_ts: approvalTs,
            message: `⏰ ${timeout_seconds}초 동안 응답 없음. 작업을 중단하거나 다시 요청하세요.`,
          }, null, 2),
        }],
      };
    }
  );
}
