/**
 * Auto Join Public Channels
 *
 * Public channel에 대해 봇이 자동으로 join 하도록 주기적으로 스캔합니다.
 * - conversations.list(public_channel)
 * - is_member=false 채널에 conversations.join
 */

import { slack } from "./slack-client.js";
import { sleep } from "./slack-client.js";

const AUTO_JOIN_ENABLED = (process.env.AUTO_JOIN_PUBLIC_CHANNELS || "true").toLowerCase() === "true";
const AUTO_JOIN_INTERVAL_MS = parseInt(process.env.AUTO_JOIN_INTERVAL_MS || "300000", 10); // 5m
const AUTO_JOIN_MAX_PER_CYCLE = parseInt(process.env.AUTO_JOIN_MAX_PER_CYCLE || "50", 10);
const AUTO_JOIN_DELAY_MS = parseInt(process.env.AUTO_JOIN_DELAY_MS || "250", 10);

let autoJoinTimer: ReturnType<typeof setInterval> | null = null;
let autoJoinRunning = false;

function shouldIgnoreJoinError(msg: string): boolean {
  return msg.includes("already_in_channel")
    || msg.includes("method_not_supported_for_channel_type")
    || msg.includes("restricted_action")
    || msg.includes("not_in_channel");
}

async function listPublicChannels(): Promise<Array<{ id: string; name?: string; is_member?: boolean }>> {
  const channels: Array<{ id: string; name?: string; is_member?: boolean }> = [];
  let cursor: string | undefined;

  while (true) {
    const res = await slack.conversations.list({
      types: "public_channel",
      limit: 200,
      exclude_archived: true,
      ...(cursor ? { cursor } : {}),
    });

    const batch = (res.channels || [])
      .filter((c) => !!c.id)
      .map((c) => ({ id: String(c.id), name: c.name, is_member: c.is_member }));
    channels.push(...batch);

    const next = res.response_metadata?.next_cursor;
    if (!next) break;
    cursor = next;
  }

  return channels;
}

export async function autoJoinPublicChannelsOnce(): Promise<{ scanned: number; joined: number; skipped: number }> {
  const channels = await listPublicChannels();
  const targets = channels.filter((c) => !c.is_member);

  let joined = 0;
  let skipped = 0;
  const queue = targets.slice(0, AUTO_JOIN_MAX_PER_CYCLE);

  for (const ch of queue) {
    try {
      await slack.conversations.join({ channel: ch.id });
      joined++;
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes("missing_scope")) {
        console.error("[auto-join] missing_scope: channels:join 권한이 필요합니다.");
        break;
      }
      if (shouldIgnoreJoinError(msg)) {
        skipped++;
      } else {
        console.error(`[auto-join] join 실패 (${ch.id}${ch.name ? `/${ch.name}` : ""}): ${msg}`);
      }
    }

    if (AUTO_JOIN_DELAY_MS > 0) {
      await sleep(AUTO_JOIN_DELAY_MS);
    }
  }

  return {
    scanned: channels.length,
    joined,
    skipped: targets.length - queue.length + skipped,
  };
}

async function runAutoJoinCycle(): Promise<void> {
  if (autoJoinRunning) return;
  autoJoinRunning = true;
  try {
    const result = await autoJoinPublicChannelsOnce();
    if (result.joined > 0) {
      console.error(`[auto-join] scanned=${result.scanned}, joined=${result.joined}, skipped=${result.skipped}`);
    }
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.includes("missing_scope")) {
      console.error("[auto-join] 비활성화: channels:read/channels:join scope를 확인하세요.");
      stopAutoJoinPublicChannels();
      return;
    }
    console.error(`[auto-join] cycle error: ${msg}`);
  } finally {
    autoJoinRunning = false;
  }
}

export function startAutoJoinPublicChannels(): void {
  if (!AUTO_JOIN_ENABLED) {
    console.error("[auto-join] disabled (AUTO_JOIN_PUBLIC_CHANNELS=false)");
    return;
  }
  if (autoJoinTimer) return;

  console.error(`[auto-join] enabled (interval=${AUTO_JOIN_INTERVAL_MS}ms, max_per_cycle=${AUTO_JOIN_MAX_PER_CYCLE})`);

  // Start once after boot
  setTimeout(() => {
    runAutoJoinCycle().catch(() => {});
  }, 2000);

  autoJoinTimer = setInterval(() => {
    runAutoJoinCycle().catch(() => {});
  }, AUTO_JOIN_INTERVAL_MS);

  if (autoJoinTimer && typeof autoJoinTimer === "object" && "unref" in autoJoinTimer) {
    autoJoinTimer.unref();
  }
}

export function stopAutoJoinPublicChannels(): void {
  if (autoJoinTimer) {
    clearInterval(autoJoinTimer);
    autoJoinTimer = null;
    console.error("[auto-join] stopped");
  }
}
