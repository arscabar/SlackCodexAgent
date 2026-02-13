/**
 * Skill tools: save/update/list skill docs from Slack posts.
 */

import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { existsSync, mkdirSync, readFileSync, writeFileSync, readdirSync } from "fs";
import { resolve, join } from "path";
import { STATE_DIR } from "../types.js";
import { resolveChannel } from "../state.js";
import { slack } from "../slack-client.js";
import type { SlackMessage } from "../types.js";

interface SkillIndexItem {
  skill_name: string;
  slug: string;
  file_path: string;
  version: number;
  source_channel: string;
  source_message_ts: string;
  source_thread_ts: string | null;
  updated_at: string;
}

interface SkillIndex {
  by_skill: Record<string, SkillIndexItem>;
  by_source: Record<string, string>; // `${channel}:${message_ts}` -> skill_name
}

const SKILL_STORE_DIR = process.env.SKILL_STORE_DIR
  ? resolve(process.env.SKILL_STORE_DIR)
  : resolve(STATE_DIR, "skills");
const SKILL_INDEX_PATH = join(SKILL_STORE_DIR, "index.json");

function ensureSkillStore(): void {
  if (!existsSync(SKILL_STORE_DIR)) mkdirSync(SKILL_STORE_DIR, { recursive: true });
  if (!existsSync(SKILL_INDEX_PATH)) {
    const init: SkillIndex = { by_skill: {}, by_source: {} };
    writeFileSync(SKILL_INDEX_PATH, JSON.stringify(init, null, 2), "utf-8");
  }
}

function readIndex(): SkillIndex {
  ensureSkillStore();
  try {
    const raw = readFileSync(SKILL_INDEX_PATH, "utf-8");
    const parsed = JSON.parse(raw) as SkillIndex;
    if (!parsed.by_skill || !parsed.by_source) throw new Error("invalid index shape");
    return parsed;
  } catch {
    const fallback: SkillIndex = { by_skill: {}, by_source: {} };
    writeFileSync(SKILL_INDEX_PATH, JSON.stringify(fallback, null, 2), "utf-8");
    return fallback;
  }
}

function writeIndex(index: SkillIndex): void {
  ensureSkillStore();
  writeFileSync(SKILL_INDEX_PATH, JSON.stringify(index, null, 2), "utf-8");
}

function slugify(name: string): string {
  const s = name.trim().toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "");
  return s || "skill";
}

function keyOfSource(channel: string, messageTs: string): string {
  return `${channel}:${messageTs}`;
}

async function fetchMessageByTs(channel: string, messageTs: string, threadTs?: string): Promise<SlackMessage | null> {
  try {
    const h = await slack.conversations.history({
      channel,
      oldest: messageTs,
      latest: messageTs,
      inclusive: true,
      limit: 1,
    });
    const msg = (h.messages || [])[0] as SlackMessage | undefined;
    if (msg && msg.ts === messageTs) return msg;
  } catch {
    // ignore
  }

  const effectiveThreadTs = threadTs || messageTs;
  try {
    const r = await slack.conversations.replies({
      channel,
      ts: effectiveThreadTs,
      limit: 200,
    });
    const found = ((r.messages || []) as SlackMessage[]).find((m) => m.ts === messageTs);
    if (found) return found;
  } catch {
    // ignore
  }

  return null;
}

function buildSkillDoc(args: {
  skillName: string;
  summary?: string;
  channel: string;
  messageTs: string;
  threadTs?: string | null;
  version: number;
  sourceText: string;
}): string {
  const now = new Date().toISOString();
  const summary = args.summary?.trim() || "Slack 게시물 기반 작업 절차";

  return [
    `# ${args.skillName}`,
    "",
    "## Metadata",
    `- source_channel: ${args.channel}`,
    `- source_message_ts: ${args.messageTs}`,
    `- source_thread_ts: ${args.threadTs || ""}`,
    `- version: ${args.version}`,
    `- updated_at: ${now}`,
    "",
    "## Summary",
    summary,
    "",
    "## Instructions",
    args.sourceText.trim() || "(empty)",
    "",
  ].join("\n");
}

export function registerSkillTools(server: McpServer): void {
  ensureSkillStore();

  server.tool(
    "slack_skill_init",
    "스킬 저장 폴더와 인덱스를 초기화/검증합니다.",
    {},
    async () => {
      ensureSkillStore();
      const files = readdirSync(SKILL_STORE_DIR).filter((f) => f.endsWith(".md"));
      return {
        content: [{
          type: "text",
          text: JSON.stringify({
            ok: true,
            skill_store_dir: SKILL_STORE_DIR,
            index_path: SKILL_INDEX_PATH,
            skill_count: files.length,
          }, null, 2),
        }],
      };
    }
  );

  server.tool(
    "slack_skill_save_from_post",
    "Slack 게시물(메시지/댓글) 내용을 스킬 문서로 저장합니다.",
    {
      skill_name: z.string().describe("스킬 이름"),
      message_ts: z.string().describe("원본 게시물 ts"),
      channel: z.string().optional().describe("채널 ID (미지정 시 기본 채널)"),
      thread_ts: z.string().optional().describe("원본이 스레드 댓글일 경우 루트 thread ts"),
      summary: z.string().optional().describe("스킬 요약(미지정 시 기본값)"),
      overwrite: z.boolean().default(false).describe("이미 존재하면 덮어쓰기 여부"),
      post_to_channel: z.boolean().default(true).describe("저장 결과를 채널에 안내 메시지로 게시할지 여부"),
    },
    async ({ skill_name, message_ts, channel, thread_ts, summary, overwrite, post_to_channel }) => {
      ensureSkillStore();
      const ch = resolveChannel(channel);
      const msg = await fetchMessageByTs(ch, message_ts, thread_ts);
      if (!msg) {
        throw new Error(`메시지를 찾을 수 없습니다. channel=${ch}, message_ts=${message_ts}, thread_ts=${thread_ts || ""}`);
      }

      const index = readIndex();
      const slug = slugify(skill_name);
      const skillPath = join(SKILL_STORE_DIR, `${slug}.md`);
      const sourceKey = keyOfSource(ch, message_ts);

      const existing = index.by_skill[skill_name];
      if (existing && !overwrite) {
        return {
          content: [{
            type: "text",
            text: JSON.stringify({
              ok: false,
              reason: "exists",
              message: `이미 존재하는 스킬입니다: ${skill_name}. overwrite=true로 재시도하세요.`,
              existing,
            }, null, 2),
          }],
        };
      }

      const version = existing ? existing.version + 1 : 1;
      const doc = buildSkillDoc({
        skillName: skill_name,
        summary,
        channel: ch,
        messageTs: message_ts,
        threadTs: msg.thread_ts || thread_ts || null,
        version,
        sourceText: msg.text || "",
      });
      writeFileSync(skillPath, doc, "utf-8");

      const row: SkillIndexItem = {
        skill_name,
        slug,
        file_path: skillPath,
        version,
        source_channel: ch,
        source_message_ts: message_ts,
        source_thread_ts: msg.thread_ts || thread_ts || null,
        updated_at: new Date().toISOString(),
      };
      index.by_skill[skill_name] = row;
      index.by_source[sourceKey] = skill_name;
      writeIndex(index);

      if (post_to_channel) {
        await slack.chat.postMessage({
          channel: ch,
          text: `🧠 스킬 저장 완료: *${skill_name}*\n- version: ${version}\n- file: \`${skillPath}\`\n- source: ${message_ts}`,
          thread_ts: msg.thread_ts || thread_ts,
          mrkdwn: true,
        }).catch(() => {});
      }

      return {
        content: [{
          type: "text",
          text: JSON.stringify({
            ok: true,
            saved: row,
          }, null, 2),
        }],
      };
    }
  );

  server.tool(
    "slack_skill_update_from_post",
    "기존 스킬을 게시물 수정본(또는 지정 게시물)으로 갱신합니다.",
    {
      skill_name: z.string().describe("수정할 스킬 이름"),
      channel: z.string().optional().describe("새 소스 채널 (미지정 시 기존 매핑 채널)"),
      message_ts: z.string().optional().describe("새 소스 메시지 ts (미지정 시 기존 매핑 ts)"),
      thread_ts: z.string().optional().describe("스레드 댓글일 경우 루트 thread ts"),
      summary: z.string().optional().describe("요약 변경 시 지정"),
      post_to_channel: z.boolean().default(true).describe("수정 결과를 채널에 게시할지 여부"),
    },
    async ({ skill_name, channel, message_ts, thread_ts, summary, post_to_channel }) => {
      ensureSkillStore();
      const index = readIndex();
      const existing = index.by_skill[skill_name];
      if (!existing) {
        throw new Error(`스킬을 찾을 수 없습니다: ${skill_name}`);
      }

      const ch = resolveChannel(channel || existing.source_channel);
      const srcTs = message_ts || existing.source_message_ts;
      const msg = await fetchMessageByTs(ch, srcTs, thread_ts || existing.source_thread_ts || undefined);
      if (!msg) {
        throw new Error(`메시지를 찾을 수 없습니다. channel=${ch}, message_ts=${srcTs}`);
      }

      const version = existing.version + 1;
      const doc = buildSkillDoc({
        skillName: skill_name,
        summary,
        channel: ch,
        messageTs: srcTs,
        threadTs: msg.thread_ts || thread_ts || existing.source_thread_ts,
        version,
        sourceText: msg.text || "",
      });
      writeFileSync(existing.file_path, doc, "utf-8");

      const oldSourceKey = keyOfSource(existing.source_channel, existing.source_message_ts);
      const newSourceKey = keyOfSource(ch, srcTs);
      delete index.by_source[oldSourceKey];
      index.by_source[newSourceKey] = skill_name;

      const next: SkillIndexItem = {
        ...existing,
        version,
        source_channel: ch,
        source_message_ts: srcTs,
        source_thread_ts: msg.thread_ts || thread_ts || existing.source_thread_ts,
        updated_at: new Date().toISOString(),
      };
      index.by_skill[skill_name] = next;
      writeIndex(index);

      if (post_to_channel) {
        await slack.chat.postMessage({
          channel: ch,
          text: `♻️ 스킬 갱신 완료: *${skill_name}*\n- version: ${version}\n- file: \`${existing.file_path}\`\n- source: ${srcTs}`,
          thread_ts: msg.thread_ts || thread_ts || undefined,
          mrkdwn: true,
        }).catch(() => {});
      }

      return {
        content: [{
          type: "text",
          text: JSON.stringify({ ok: true, updated: next }, null, 2),
        }],
      };
    }
  );

  server.tool(
    "slack_skill_list",
    "저장된 스킬 목록과 소스 게시물 매핑을 조회합니다.",
    {},
    async () => {
      ensureSkillStore();
      const index = readIndex();
      const skills = Object.values(index.by_skill).sort((a, b) => a.skill_name.localeCompare(b.skill_name));
      return {
        content: [{
          type: "text",
          text: JSON.stringify({
            ok: true,
            skill_store_dir: SKILL_STORE_DIR,
            count: skills.length,
            skills,
          }, null, 2),
        }],
      };
    }
  );
}
