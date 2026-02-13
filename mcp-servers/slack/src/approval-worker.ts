#!/usr/bin/env node

/**
 * Approval Worker (sidecar)
 *
 * Runs independently from tool invocation loops and resolves pending
 * approval_requests by polling Slack reactions/thread replies.
 */

import type { SlackMessage } from "./types.js";
import { slack, resolveBotUserId, sleep } from "./slack-client.js";
import {
  getPendingApprovalRequests,
  resolveApprovalRequest,
  timeoutApprovalRequest,
  logDecision,
  type ApprovalRequestRow,
} from "./db.js";

const WORKER_INTERVAL_MS = parseInt(process.env.APPROVAL_WORKER_INTERVAL_MS || "3000", 10);
const MAX_PER_CYCLE = parseInt(process.env.APPROVAL_WORKER_MAX_PER_CYCLE || "25", 10);

const APPROVE_REACTIONS = new Set(["white_check_mark", "+1", "heavy_check_mark", "thumbsup"]);
const DENY_REACTIONS = new Set(["x", "-1", "no_entry", "thumbsdown", "no_entry_sign"]);

const approvePatterns = ["승인", "확인", "진행", "ㅇㅇ", "ㄱㄱ", "ok", "yes", "approve", "approved", "lgtm", "go", "proceed"];
const denyPatterns = ["거부", "거절", "중단", "취소", "ㄴㄴ", "no", "deny", "denied", "reject", "stop", "cancel", "abort"];

function parseSqliteUtcToEpochMs(value: string): number {
  // SQLite datetime('now') -> "YYYY-MM-DD HH:MM:SS" (UTC)
  return Date.parse(value.replace(" ", "T") + "Z");
}

function parseOptions(row: ApprovalRequestRow): string[] {
  if (!row.options_json) return [];
  try {
    const parsed = JSON.parse(row.options_json);
    return Array.isArray(parsed) ? parsed.map((v) => String(v)) : [];
  } catch {
    return [];
  }
}

async function handleTimeout(row: ApprovalRequestRow): Promise<boolean> {
  const createdMs = parseSqliteUtcToEpochMs(row.created_at);
  if (!Number.isFinite(createdMs)) return false;
  const elapsedSec = (Date.now() - createdMs) / 1000;
  if (elapsedSec < row.timeout_seconds) return false;

  const changed = timeoutApprovalRequest(row.id);
  if (changed) {
    await slack.reactions.add({ channel: row.channel_id, name: "hourglass", timestamp: row.message_ts }).catch(() => {});
    if (row.team_id) {
      logDecision({
        team_id: row.team_id,
        decision_type: "approval",
        question: row.title,
        answer: "타임아웃",
        decided_by: "system",
      });
    }
  }
  return changed;
}

async function handleByReaction(row: ApprovalRequestRow, botUserId: string): Promise<boolean> {
  try {
    const reactResult = await slack.reactions.get({
      channel: row.channel_id,
      timestamp: row.message_ts,
      full: true,
    });

    const reactions = (reactResult.message as { reactions?: Array<{ name: string; users?: string[] }> })?.reactions || [];
    for (const r of reactions) {
      const nonBotUsers = (r.users || []).filter((u) => u !== botUserId);
      if (nonBotUsers.length === 0) continue;

      if (APPROVE_REACTIONS.has(r.name)) {
        const changed = resolveApprovalRequest(row.id, {
          status: "approved",
          method: "reaction",
          decided_by: nonBotUsers[0],
          reply_text: `:${r.name}:`,
        });
        if (changed) {
          await slack.reactions.add({ channel: row.channel_id, name: "white_check_mark", timestamp: row.message_ts }).catch(() => {});
          if (row.team_id) {
            logDecision({
              team_id: row.team_id,
              decision_type: "approval",
              question: row.title,
              answer: `승인됨 (리액션 :${r.name}:)`,
              decided_by: nonBotUsers[0],
            });
          }
        }
        return changed;
      }

      if (DENY_REACTIONS.has(r.name)) {
        const changed = resolveApprovalRequest(row.id, {
          status: "denied",
          method: "reaction",
          decided_by: nonBotUsers[0],
          reply_text: `:${r.name}:`,
        });
        if (changed) {
          await slack.reactions.add({ channel: row.channel_id, name: "x", timestamp: row.message_ts }).catch(() => {});
          if (row.team_id) {
            logDecision({
              team_id: row.team_id,
              decision_type: "approval",
              question: row.title,
              answer: `거부됨 (리액션 :${r.name}:)`,
              decided_by: nonBotUsers[0],
            });
          }
        }
        return changed;
      }
    }
  } catch {
    // ignore and continue
  }

  return false;
}

async function handleByThreadReply(row: ApprovalRequestRow, botUserId: string): Promise<boolean> {
  try {
    const threadResult = await slack.conversations.replies({
      channel: row.channel_id,
      ts: row.message_ts,
      oldest: row.message_ts,
      limit: 20,
    });

    const replies = ((threadResult.messages || []) as SlackMessage[])
      .filter((m) => m.ts !== row.message_ts && m.user !== botUserId);

    if (replies.length === 0) return false;

    const latest = replies[replies.length - 1];
    const rawText = (latest.text || "").trim();
    const text = rawText.toLowerCase();

    const isApproved = approvePatterns.some((p) => text.includes(p));
    const isDenied = denyPatterns.some((p) => text.includes(p));

    if (isApproved || isDenied) {
      const status = isApproved ? "approved" : "denied" as const;
      const emoji = isApproved ? "white_check_mark" : "x";
      const changed = resolveApprovalRequest(row.id, {
        status,
        method: "text",
        decided_by: latest.user,
        reply_text: latest.text,
      });
      if (changed) {
        await slack.reactions.add({ channel: row.channel_id, name: emoji, timestamp: row.message_ts }).catch(() => {});
        if (row.team_id) {
          logDecision({
            team_id: row.team_id,
            decision_type: "approval",
            question: row.title,
            answer: isApproved ? `승인됨: ${latest.text}` : `거부됨: ${latest.text}`,
            decided_by: latest.user || "user",
          });
        }
      }
      return changed;
    }

    const options = parseOptions(row);
    if (options.length > 0) {
      const numMatch = text.match(/^(\d+)/);
      const selectedIdx = numMatch ? parseInt(numMatch[1], 10) - 1 : -1;
      const selectedOption = selectedIdx >= 0 && selectedIdx < options.length
        ? options[selectedIdx]
        : rawText;

      const changed = resolveApprovalRequest(row.id, {
        status: "choice",
        method: "choice",
        decided_by: latest.user,
        reply_text: latest.text,
        selected_index: selectedIdx >= 0 ? selectedIdx : null,
        selected_option: selectedOption,
      });
      if (changed) {
        await slack.reactions.add({ channel: row.channel_id, name: "white_check_mark", timestamp: row.message_ts }).catch(() => {});
        if (row.team_id) {
          logDecision({
            team_id: row.team_id,
            decision_type: "approval",
            question: row.title,
            answer: `선택: ${selectedOption}`,
            decided_by: latest.user || "user",
          });
        }
      }
      return changed;
    }
  } catch {
    // ignore and continue
  }

  return false;
}

async function processOne(row: ApprovalRequestRow, botUserId: string): Promise<void> {
  if (await handleTimeout(row)) return;
  if (await handleByReaction(row, botUserId)) return;
  await handleByThreadReply(row, botUserId);
}

async function run(): Promise<void> {
  const botUserId = await resolveBotUserId();
  if (!botUserId) {
    throw new Error("Failed to resolve bot user id");
  }

  console.error(`[approval-worker] started (interval=${WORKER_INTERVAL_MS}ms, max=${MAX_PER_CYCLE})`);

  while (true) {
    try {
      const pending = getPendingApprovalRequests(MAX_PER_CYCLE);
      for (const row of pending) {
        await processOne(row, botUserId);
      }
    } catch (err) {
      console.error(`[approval-worker] loop error: ${err instanceof Error ? err.message : String(err)}`);
    }

    await sleep(WORKER_INTERVAL_MS);
  }
}

run().catch((err) => {
  console.error(`[approval-worker] fatal: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
