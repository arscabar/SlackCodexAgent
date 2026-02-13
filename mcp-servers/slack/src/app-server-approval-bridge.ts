#!/usr/bin/env node

/**
 * Codex app-server approval bridge
 *
 * 역할:
 * - codex app-server(stdio) 앞단 프록시로 동작
 * - 승인/입력 요청(ServerRequest)만 가로채 Slack에서 의사결정
 * - 동일 JSON-RPC id로 app-server에 response(result) 반환
 *
 * 참고:
 * - 이 브리지는 app-server 프로토콜용이며 TUI 후킹이 아니다.
 */

import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { SLACK_DEFAULT_CHANNEL, type SlackMessage } from "./types.js";
import { slack, resolveBotUserId, sleep } from "./slack-client.js";

const BRIDGE_TIMEOUT_SEC = parseInt(process.env.APP_SERVER_APPROVAL_TIMEOUT_SEC || "300", 10);
const BRIDGE_POLL_MS = parseInt(process.env.APP_SERVER_APPROVAL_POLL_MS || "3000", 10);
const BRIDGE_CHANNEL = process.env.APP_SERVER_APPROVAL_CHANNEL || SLACK_DEFAULT_CHANNEL;

const APPROVE_REACTIONS = new Set(["white_check_mark", "+1", "heavy_check_mark", "thumbsup"]);
const DECLINE_REACTIONS = new Set(["x", "-1", "thumbsdown", "no_entry_sign", "no_entry"]);
const CANCEL_REACTIONS = new Set(["octagonal_sign"]);

const ACCEPT_WORDS = ["승인", "진행", "예", "yes", "allow", "accept", "ok", "y"];
const DECLINE_WORDS = ["거부", "중단", "아니오", "no", "deny", "decline", "n"];
const CANCEL_WORDS = ["cancel", "취소", "abort", "중지", "stop"];
const SESSION_WORDS = ["always", "세션", "remember", "acceptforsession", "session"];

type JsonRpcId = string | number;
type JsonRpcMessage = Record<string, unknown>;

interface ToolQuestionOption {
  label: string;
  description: string;
}

interface ToolQuestion {
  id: string;
  header: string;
  question: string;
  isOther?: boolean;
  isSecret?: boolean;
  options?: ToolQuestionOption[] | null;
}

interface RequestApprovalParams {
  itemId: string;
  threadId: string;
  turnId: string;
  command?: string | null;
  reason?: string | null;
  cwd?: string | null;
  grantRoot?: string | null;
  proposedExecpolicyAmendment?: string[] | null;
}

interface ToolRequestUserInputParams {
  itemId: string;
  threadId: string;
  turnId: string;
  questions: ToolQuestion[];
}

type CommandDecision = "accept" | "acceptForSession" | "decline" | "cancel";

function writeJsonLine(stream: NodeJS.WritableStream, value: unknown): void {
  stream.write(`${JSON.stringify(value)}\n`);
}

function isServerRequest(msg: JsonRpcMessage): msg is JsonRpcMessage & { id: JsonRpcId; method: string; params: unknown } {
  return (typeof msg.id === "string" || typeof msg.id === "number")
    && typeof msg.method === "string"
    && !("result" in msg)
    && !("error" in msg);
}

function toText(v: unknown): string {
  if (typeof v === "string") return v;
  if (v === null || v === undefined) return "";
  return String(v);
}

function normalize(text: string): string {
  return text.trim().toLowerCase();
}

async function fetchDecisionFromSlack(
  channel: string,
  messageText: string,
  botUserId: string,
  timeoutSec: number
): Promise<{ decision: CommandDecision; user?: string; rawText?: string }> {
  const posted = await slack.chat.postMessage({
    channel,
    text: messageText,
    mrkdwn: true,
  });
  const ts = posted.ts || "";
  const deadline = Date.now() + timeoutSec * 1000;

  while (Date.now() < deadline) {
    try {
      const reactResult = await slack.reactions.get({ channel, timestamp: ts, full: true });
      const reactions = (reactResult.message as { reactions?: Array<{ name: string; users?: string[] }> })?.reactions || [];
      for (const r of reactions) {
        const nonBotUsers = (r.users || []).filter((u) => u !== botUserId);
        if (nonBotUsers.length === 0) continue;
        if (APPROVE_REACTIONS.has(r.name)) return { decision: "accept", user: nonBotUsers[0], rawText: `:${r.name}:` };
        if (DECLINE_REACTIONS.has(r.name)) return { decision: "decline", user: nonBotUsers[0], rawText: `:${r.name}:` };
        if (CANCEL_REACTIONS.has(r.name)) return { decision: "cancel", user: nonBotUsers[0], rawText: `:${r.name}:` };
      }
    } catch {}

    try {
      const threadResult = await slack.conversations.replies({ channel, ts, oldest: ts, limit: 20 });
      const replies = ((threadResult.messages || []) as SlackMessage[])
        .filter((m) => m.ts !== ts && m.user !== botUserId);
      if (replies.length > 0) {
        const latest = replies[replies.length - 1];
        const text = normalize(latest.text || "");
        if (SESSION_WORDS.some((w) => text.includes(w))) return { decision: "acceptForSession", user: latest.user, rawText: latest.text };
        if (CANCEL_WORDS.some((w) => text.includes(w))) return { decision: "cancel", user: latest.user, rawText: latest.text };
        if (DECLINE_WORDS.some((w) => text.includes(w))) return { decision: "decline", user: latest.user, rawText: latest.text };
        if (ACCEPT_WORDS.some((w) => text.includes(w))) return { decision: "accept", user: latest.user, rawText: latest.text };
      }
    } catch {}

    // Fallback: also allow non-thread channel comments after the prompt.
    try {
      const history = await slack.conversations.history({ channel, oldest: ts, limit: 30 });
      const msgs = ((history.messages || []) as SlackMessage[])
        .filter((m) => m.user && m.user !== botUserId)
        .filter((m) => (m.ts || "") > ts)
        .sort((a, b) => (a.ts || "").localeCompare(b.ts || ""));
      if (msgs.length > 0) {
        const latest = msgs[msgs.length - 1];
        const text = normalize(latest.text || "");
        if (SESSION_WORDS.some((w) => text.includes(w))) return { decision: "acceptForSession", user: latest.user, rawText: latest.text };
        if (CANCEL_WORDS.some((w) => text.includes(w))) return { decision: "cancel", user: latest.user, rawText: latest.text };
        if (DECLINE_WORDS.some((w) => text.includes(w))) return { decision: "decline", user: latest.user, rawText: latest.text };
        if (ACCEPT_WORDS.some((w) => text.includes(w))) return { decision: "accept", user: latest.user, rawText: latest.text };
      }
    } catch {}

    await sleep(BRIDGE_POLL_MS);
  }

  return { decision: "decline", rawText: "timeout" };
}
function buildApprovalPrompt(method: string, params: RequestApprovalParams): string {
  const title = method === "item/fileChange/requestApproval" ? "🧾 *File Change Approval*" : "🛡️ *Command Approval*";
  const lines = [
    title,
    "",
    `thread: \`${toText(params.threadId)}\``,
    `turn: \`${toText(params.turnId)}\``,
    `item: \`${toText(params.itemId)}\``,
  ];

  if (params.command) lines.push(`command: \`${params.command}\``);
  if (params.cwd) lines.push(`cwd: \`${params.cwd}\``);
  if (params.reason) lines.push(`reason: ${params.reason}`);
  if (params.grantRoot) lines.push(`grantRoot: \`${params.grantRoot}\``);
  if (params.proposedExecpolicyAmendment && params.proposedExecpolicyAmendment.length > 0) {
    lines.push(`execpolicy: \`${params.proposedExecpolicyAmendment.join(" | ")}\``);
  }

  lines.push("");
  lines.push("답변: `approve` / `deny` / `cancel` / `always`");
  lines.push("또는 ✅(승인) ❌(거부) 🛑(취소) 리액션");

  return lines.join("\n");
}

function parseReplyForQuestion(reply: string, question: ToolQuestion): string {
  const text = reply.trim();
  if (!question.options || question.options.length === 0) return text;

  const n = text.match(/^(\d+)/);
  if (n) {
    const idx = parseInt(n[1], 10) - 1;
    if (idx >= 0 && idx < question.options.length) return question.options[idx].label;
  }
  return text;
}

function buildUserInputPrompt(params: ToolRequestUserInputParams): string {
  const lines: string[] = [
    "📝 *Tool User Input Required*",
    "",
    `thread: \`${params.threadId}\``,
    `turn: \`${params.turnId}\``,
    `item: \`${params.itemId}\``,
    "",
    "아래 형식 중 하나로 답변:",
    "1) 한 줄 텍스트 (질문이 1개일 때)",
    "2) JSON 객체 (질문이 여러 개일 때) 예: {\"q1\":\"1\", \"q2\":\"text\"}",
    "",
  ];

  params.questions.forEach((q, i) => {
    lines.push(`${i + 1}. [${q.header}] ${q.question}`);
    if (q.options && q.options.length > 0) {
      q.options.forEach((opt, idx) => {
        lines.push(`   ${idx + 1}) ${opt.label} - ${opt.description}`);
      });
    }
  });

  return lines.join("\n");
}

async function fetchUserInputFromSlack(
  channel: string,
  params: ToolRequestUserInputParams,
  botUserId: string,
  timeoutSec: number
): Promise<Record<string, { answers: string[] }>> {
  const prompt = buildUserInputPrompt(params);
  const posted = await slack.chat.postMessage({ channel, text: prompt, mrkdwn: true });
  const ts = posted.ts || "";
  const deadline = Date.now() + timeoutSec * 1000;

  while (Date.now() < deadline) {
    try {
      const threadResult = await slack.conversations.replies({
        channel,
        ts,
        oldest: ts,
        limit: 20,
      });
      const replies = ((threadResult.messages || []) as SlackMessage[])
        .filter((m) => m.ts !== ts && m.user !== botUserId);
      if (replies.length > 0) {
        const latest = replies[replies.length - 1];
        const raw = (latest.text || "").trim();

        if (params.questions.length === 1) {
          const q = params.questions[0];
          return { [q.id]: { answers: [parseReplyForQuestion(raw, q)] } };
        }

        try {
          const parsed = JSON.parse(raw) as Record<string, unknown>;
          const out: Record<string, { answers: string[] }> = {};
          for (const q of params.questions) {
            const val = parsed[q.id];
            out[q.id] = { answers: [parseReplyForQuestion(toText(val), q)] };
          }
          return out;
        } catch {
          const tokens = raw.split(",").map((s) => s.trim()).filter(Boolean);
          const out: Record<string, { answers: string[] }> = {};
          params.questions.forEach((q, i) => {
            out[q.id] = { answers: [parseReplyForQuestion(tokens[i] || "", q)] };
          });
          return out;
        }
      }
    } catch {
      // continue
    }

    // Fallback: also accept latest non-thread channel comment after prompt ts.
    try {
      const history = await slack.conversations.history({
        channel,
        oldest: ts,
        limit: 30,
      });
      const msgs = ((history.messages || []) as SlackMessage[])
        .filter((m) => m.user && m.user !== botUserId)
        .filter((m) => (m.ts || "") > ts)
        .sort((a, b) => (a.ts || "").localeCompare(b.ts || ""));

      if (msgs.length > 0) {
        const latest = msgs[msgs.length - 1];
        const raw = (latest.text || "").trim();

        if (params.questions.length === 1) {
          const q = params.questions[0];
          return { [q.id]: { answers: [parseReplyForQuestion(raw, q)] } };
        }

        try {
          const parsed = JSON.parse(raw) as Record<string, unknown>;
          const out: Record<string, { answers: string[] }> = {};
          for (const q of params.questions) {
            const val = parsed[q.id];
            out[q.id] = { answers: [parseReplyForQuestion(toText(val), q)] };
          }
          return out;
        } catch {
          const tokens = raw.split(",").map((s) => s.trim()).filter(Boolean);
          const out: Record<string, { answers: string[] }> = {};
          params.questions.forEach((q, i) => {
            out[q.id] = { answers: [parseReplyForQuestion(tokens[i] || "", q)] };
          });
          return out;
        }
      }
    } catch {
      // continue
    }

    await sleep(BRIDGE_POLL_MS);
  }

  const fallback: Record<string, { answers: string[] }> = {};
  for (const q of params.questions) {
    const firstOption = q.options && q.options.length > 0 ? q.options[0].label : "";
    fallback[q.id] = { answers: [firstOption] };
  }
  return fallback;
}
async function handleInterceptedRequest(
  child: { stdin: NodeJS.WritableStream },
  msg: JsonRpcMessage & { id: JsonRpcId; method: string; params: unknown },
  botUserId: string
): Promise<boolean> {
  if (!BRIDGE_CHANNEL) {
    console.error("[app-server-bridge] APP_SERVER_APPROVAL_CHANNEL or SLACK_DEFAULT_CHANNEL is required");
    return false;
  }

  if (msg.method === "item/commandExecution/requestApproval" || msg.method === "item/fileChange/requestApproval") {
    const params = msg.params as RequestApprovalParams;
    const prompt = buildApprovalPrompt(msg.method, params);
    const decision = await fetchDecisionFromSlack(BRIDGE_CHANNEL, prompt, botUserId, BRIDGE_TIMEOUT_SEC);

    writeJsonLine(child.stdin, {
      id: msg.id,
      result: {
        decision: decision.decision,
      },
    });
    return true;
  }

  if (msg.method === "item/tool/requestUserInput") {
    const params = msg.params as ToolRequestUserInputParams;
    const answers = await fetchUserInputFromSlack(BRIDGE_CHANNEL, params, botUserId, BRIDGE_TIMEOUT_SEC);
    writeJsonLine(child.stdin, {
      id: msg.id,
      result: {
        answers,
      },
    });
    return true;
  }

  return false;
}

async function main(): Promise<void> {
  const botUserId = await resolveBotUserId();
  if (!botUserId) throw new Error("Failed to resolve Slack bot user id");

  const childArgs = ["app-server", "--listen", "stdio://", ...process.argv.slice(2)];
  const codexBin = process.env.CODEX_BIN
    || (process.platform === "win32" ? "codex.cmd" : "codex");

  const isWinPs1 = process.platform === "win32" && codexBin.toLowerCase().endsWith(".ps1");
  const launchCmd = isWinPs1 ? "powershell.exe" : codexBin;
  const launchArgs = isWinPs1
    ? ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", codexBin, ...childArgs]
    : childArgs;

  const child = spawn(launchCmd, launchArgs, {
    stdio: ["pipe", "pipe", "inherit"],
    env: process.env,
    shell: process.platform === "win32" && !isWinPs1,
  });
  const parentIn = createInterface({ input: process.stdin });
  parentIn.on("line", (line) => {
    child.stdin.write(`${line}\n`);
  });

  let queue = Promise.resolve();
  const childOut = createInterface({ input: child.stdout });
  childOut.on("line", (line) => {
    queue = queue.then(async () => {
      let parsed: JsonRpcMessage | null = null;
      try {
        parsed = JSON.parse(line) as JsonRpcMessage;
      } catch {
        process.stdout.write(`${line}\n`);
        return;
      }

      if (parsed && isServerRequest(parsed)) {
        const intercepted = await handleInterceptedRequest(child, parsed, botUserId);
        if (intercepted) return;
      }

      process.stdout.write(`${line}\n`);
    }).catch((err) => {
      console.error(`[app-server-bridge] processing error: ${err instanceof Error ? err.message : String(err)}`);
    });
  });

  child.on("exit", (code) => {
    process.exit(code ?? 1);
  });
  child.on("error", (err) => {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") {
      console.error("[app-server-bridge] codex executable not found. Set CODEX_BIN to full path (e.g. C:\\Users\\<user>\\AppData\\Roaming\\npm\\codex.cmd).");
    }
    console.error(`[app-server-bridge] child error: ${err.message}`);
    process.exit(1);
  });
}

main().catch((err) => {
  console.error(`[app-server-bridge] fatal: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});





