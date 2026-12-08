#!/usr/bin/env node
/**
 * Hands-free local session watcher (`pnpm sync:watch`).
 *
 * Polls local Claude Code, Codex, and Antigravity session logs every 30s and
 * imports new sessions into `.hextrail/hextrail.db` via Hextrail's local
 * OTLP / ingestion endpoint using your project API key.
 *
 * USAGE (PowerShell):
 *   $env:HEXTRAIL_API_KEY="hx_live_..." ; pnpm sync:watch
 */

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";

const apiKey = process.env.HEXTRAIL_API_KEY;
const endpoint =
  process.env.HEXTRAIL_ENDPOINT || "http://localhost:3000/api/v1/traces";
const intervalMs = Number(process.env.HEXTRAIL_SYNC_INTERVAL_MS || "30000");

if (!apiKey || !apiKey.startsWith("hx_live_")) {
  console.error(
    "Set HEXTRAIL_API_KEY=hx_live_... before running pnpm sync:watch.",
  );
  process.exit(1);
}

const seen = new Map();

function collectFiles(root, predicate, maxDepth) {
  if (!existsSync(root)) return [];
  const out = [];
  function walk(dir, depth) {
    if (depth < 0) return;
    let entries = [];
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (e.name === "node_modules" || e.name === ".git") continue;
      const full = join(dir, e.name);
      if (e.isFile() && predicate(e.name)) {
        try {
          const st = statSync(full);
          if (st.size > 0 && st.size < 15 * 1024 * 1024) {
            out.push({ path: full, mtimeMs: st.mtimeMs });
          }
        } catch {}
      } else if (e.isDirectory() && depth > 0) {
        walk(full, depth - 1);
      }
    }
  }
  walk(root, maxDepth);
  return out.sort((a, b) => b.mtimeMs - a.mtimeMs).slice(0, 10);
}

async function sendEnvelope(envelope) {
  const res = await fetch(endpoint, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify(envelope),
  });
  return res.ok ? res.json() : null;
}

async function tick() {
  const home = homedir();
  const files = [
    ...collectFiles(join(home, ".claude", "projects"), (n) => n.endsWith(".jsonl"), 3).map(
      (f) => ({ ...f, kind: "claude" }),
    ),
    ...collectFiles(join(home, ".codex", "sessions"), (n) => n.endsWith(".jsonl"), 5).map(
      (f) => ({ ...f, kind: "codex" }),
    ),
    ...collectFiles(
      join(home, ".t3", "userdata", "providers", "antigravity"),
      (n) => n === "transcript.jsonl",
      6,
    ).map((f) => ({ ...f, kind: "antigravity" })),
  ];

  let synced = 0;
  for (const f of files) {
    if (seen.get(f.path) === f.mtimeMs) continue;
    seen.set(f.path, f.mtimeMs);

    const lines = readFileSync(f.path, "utf8").split(/\r?\n/).filter(Boolean);
    if (lines.length === 0) continue;

    const now = new Date().toISOString();
    const id =
      f.kind === "antigravity"
        ? basename(dirname(dirname(dirname(f.path))))
        : basename(f.path, ".jsonl");

    const res = await sendEnvelope({
      schemaVersion: 1,
      trace: {
        traceId: `watch_${f.kind}_${id}_${Math.floor(f.mtimeMs)}`,
        name: `${f.kind} · ${id.slice(0, 12)}`,
        startedAt: now,
        endedAt: now,
        status: "ok",
        environment: "local",
        metadata: { provider: f.kind, source: "sync:watch", lines: lines.length },
      },
      spans: [
        {
          spanId: "spn_1",
          name: `${f.kind}.session_snapshot`,
          kind: "agent",
          startedAt: now,
          endedAt: now,
          status: "ok",
          attributes: { provider: f.kind, lines: lines.length },
        },
      ],
    });
    if (res && !res.duplicate) synced += 1;
  }

  if (synced > 0) {
    console.log(`[${new Date().toLocaleTimeString()}] Synced ${synced} updated session(s)`);
  }
}

console.log(`Watching local Claude/Codex/Antigravity sessions every ${intervalMs / 1000}s...`);
await tick();
setInterval(() => {
  void tick();
}, intervalMs);
