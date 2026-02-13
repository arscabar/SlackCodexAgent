#!/usr/bin/env node

/**
 * MCP Server Auto-Restart Wrapper
 *
 * Codex CLI ←stdio→ wrapper ←pipe→ index.js
 *
 * index.js가 exit code 42로 종료하면 (slack_reload 호출 시),
 * wrapper가 새 child를 spawn하여 Codex CLI와의 연결을 유지합니다.
 *
 * Additionally starts approval-worker sidecar so Slack approval polling can
 * continue even while the main loop/tool execution is blocked.
 */

import { spawn, type ChildProcess } from "child_process";
import { existsSync } from "fs";
import { fileURLToPath } from "url";
import path from "path";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SERVER_SCRIPT = path.join(__dirname, "index.js");
const APPROVAL_WORKER_SCRIPT = path.join(__dirname, "approval-worker.js");
const RELOAD_EXIT_CODE = 42;

let child: ChildProcess | null = null;
let worker: ChildProcess | null = null;
let stdinForwarder: ((chunk: Buffer) => void) | null = null;
let shuttingDown = false;

function startApprovalWorker(): void {
  if (worker || !existsSync(APPROVAL_WORKER_SCRIPT)) return;

  worker = spawn(process.execPath, [APPROVAL_WORKER_SCRIPT], {
    stdio: ["ignore", "ignore", "inherit"],
    env: process.env,
    cwd: path.resolve(__dirname, ".."),
  });

  worker.on("exit", (code) => {
    const prev = worker;
    worker = null;

    if (shuttingDown) return;
    console.error(`[wrapper] approval-worker exited with code ${code ?? "null"}; restarting...`);

    // Small backoff before restart
    setTimeout(() => {
      if (!shuttingDown && !prev?.killed) {
        startApprovalWorker();
      }
    }, 1000);
  });

  worker.on("error", (err) => {
    console.error(`[wrapper] approval-worker process error: ${err.message}`);
  });
}

function startServer(): void {
  child = spawn(process.execPath, [SERVER_SCRIPT], {
    stdio: ["pipe", "pipe", "inherit"],
    env: process.env,
    cwd: path.resolve(__dirname, ".."),
  });

  // Forward: Codex CLI stdin → child stdin
  stdinForwarder = (chunk: Buffer) => {
    if (child?.stdin?.writable) {
      child.stdin.write(chunk);
    }
  };
  process.stdin.on("data", stdinForwarder);

  // Forward: child stdout → Codex CLI stdout
  child.stdout!.on("data", (chunk: Buffer) => {
    process.stdout.write(chunk);
  });

  child.on("exit", (code) => {
    // Clean up old stdin forwarder
    if (stdinForwarder) {
      process.stdin.removeListener("data", stdinForwarder);
      stdinForwarder = null;
    }

    if (code === RELOAD_EXIT_CODE) {
      console.error("🔄 MCP server reloading...");
      startServer();
      return;
    }

    console.error(`⛔ MCP server exited with code ${code ?? "null"}`);
    shuttingDown = true;
    worker?.kill("SIGTERM");
    process.exit(code ?? 1);
  });

  child.on("error", (err) => {
    console.error("❌ Server process error:", err.message);
    shuttingDown = true;
    worker?.kill("SIGTERM");
    process.exit(1);
  });
}

// Forward signals to child + sidecar
for (const sig of ["SIGINT", "SIGTERM"] as const) {
  process.on(sig, () => {
    shuttingDown = true;
    child?.kill(sig);
    worker?.kill(sig);
  });
}

// Keep wrapper alive even if stdin ends
process.stdin.resume();

startApprovalWorker();
startServer();
