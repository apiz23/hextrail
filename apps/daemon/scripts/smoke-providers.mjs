#!/usr/bin/env node
/**
 * Opt-in real-CLI smoke test for the provider-native adapters.
 *
 * Uses the locally installed, locally authenticated provider CLIs:
 *   - claude  (Claude Code)
 *   - codex   (Codex CLI)
 *   - opencode (OpenCode ACP)
 *
 * This is intentionally NOT part of CI: it uses your own provider sessions and
 * quota, with a tiny "reply OK, no tools" prompt in a temporary directory.
 * It never prints raw model output, credentials, or tool payloads.
 *
 * Usage:
 *   node apps/daemon/scripts/smoke-providers.mjs [--timeout-ms 45000] [--only claude|codex|opencode]
 *
 * Build the daemon first: pnpm --filter @hextrail/daemon build
 */

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ClaudeCodeAdapter } from '../dist/adapters/claude-code.js';
import { CodexAdapter } from '../dist/adapters/codex.js';
import { OpenCodeAdapter } from '../dist/adapters/opencode-acp.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PROMPT = 'Reply with exactly: OK. Do not call any tools or modify any files.';
const DEFAULT_TIMEOUT_MS = 45_000;

function parseArgs(argv) {
  let timeoutMs = DEFAULT_TIMEOUT_MS;
  let only = null;
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--timeout-ms') {
      const value = Number(argv[i + 1]);
      if (Number.isFinite(value) && value >= 5_000) timeoutMs = Math.floor(value);
      i += 1;
    } else if (argv[i] === '--only') {
      only = argv[i + 1] ?? null;
      i += 1;
    }
  }
  return { timeoutMs, only };
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForEvent(adapter, predicate, timeoutMs) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      unsubscribe();
      reject(new Error(`Timed out after ${timeoutMs}ms waiting for event`));
    }, timeoutMs);
    timer.unref();

    const unsubscribe = adapter.onEvent((event) => {
      if (settled || !predicate(event)) return;
      settled = true;
      clearTimeout(timer);
      unsubscribe();
      resolve(event);
    });
  });
}

async function makeTempWorkspace() {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'hextrail-smoke-'));
  writeFileSync(path.join(dir, 'README.md'), '# Hextrail smoke workspace\n', 'utf8');
  return dir;
}

async function runProvider(name, createAdapter, timing, timeoutMs) {
  const cwd = await makeTempWorkspace();
  const startedAt = Date.now();
  const eventCounts = {};
  let adapter = null;
  let timedOut = false;
  let resultData = null;
  let errorMessage = null;
  let sessionId = null;

  try {
    adapter = createAdapter(cwd);
    adapter.onEvent((event) => {
      eventCounts[event.kind] = (eventCounts[event.kind] ?? 0) + 1;
      if (
        !sessionId &&
        typeof event.data?.providerSessionId === 'string' &&
        event.data.providerSessionId.length > 0
      ) {
        sessionId = event.data.providerSessionId;
      }
      if (event.kind === 'error' && !errorMessage) {
        const msg = event.data?.message;
        errorMessage = typeof msg === 'string' ? msg.slice(0, 200) : 'adapter error event';
      }
    });

    adapter.start();
    // Adapters handle provider handshakes internally and queue if needed.
    adapter.sendPrompt(PROMPT);

    const completed = await waitForEvent(
      adapter,
      (event) => timing.isCompleted(event),
      timeoutMs,
    );
    resultData = completed.data ?? {};
    if (completed.kind === 'error' || resultData.status === 'error') {
      errorMessage = errorMessage ?? 'provider returned error status';
    }

    // Let the protocol flush any final stdout line, then terminate the child.
    await delay(100);
    adapter.stop();
    await Promise.race([adapter.exit, delay(3_000)]);

    const ok =
      completed.kind !== 'error' && resultData.status !== 'error' && !errorMessage;
    return {
      provider: name,
      ok,
      providerSessionId: sessionId,
      finalStatus: resultData.status ?? null,
      counterparty: timing.describe(resultData),
      durationMs: Date.now() - startedAt,
      eventCounts,
      ...(timedOut ? { timedOut } : {}),
      ...(errorMessage ? { error: errorMessage } : {}),
    };
  } catch (err) {
    try {
      adapter?.stop();
      if (adapter) await Promise.race([adapter.exit, delay(1_500)]);
    } catch {
      // ignore cleanup failures
    }
    return {
      provider: name,
      ok: false,
      durationMs: Date.now() - startedAt,
      eventCounts,
      error: err instanceof Error ? err.message.slice(0, 300) : String(err).slice(0, 300),
    };
  } finally {
    try {
      rmSync(cwd, { recursive: true, force: true });
    } catch {
      // ignore cleanup failures
    }
  }
}

async function main() {
  const { timeoutMs, only } = parseArgs(process.argv.slice(2));
  const providers = {
    claude: () =>
      runProvider(
        'claude',
        (cwd) =>
          new ClaudeCodeAdapter({
            cwd,
            extraArgs: ['--max-budget-usd', '0.10'],
          }),
        {
          isCompleted: (event) =>
            event.kind === 'status_change' &&
            !event.data?.partial &&
            (event.data?.status === 'idle' || event.data?.status === 'error') &&
            typeof event.data?.subtype === 'string',
          describe: (d) =>
            `subtype=${String(d.subtype ?? '')} totalCostUsd=${
              d.totalCostUsd === undefined ? 'n/a' : String(d.totalCostUsd)
            }`,
        },
        timeoutMs,
      ),
    codex: () =>
      runProvider(
        'codex',
        (cwd) =>
          new CodexAdapter({
            cwd,
            ...(process.env.HEXTRAIL_SMOKE_CODEX_MODEL
              ? { model: process.env.HEXTRAIL_SMOKE_CODEX_MODEL }
              : {}),
          }),
        {
          isCompleted: (event) =>
            event.kind === 'status_change' &&
            (event.data?.status === 'idle' ||
              event.data?.status === 'error' ||
              event.data?.status === 'interrupted') &&
            typeof event.data?.turnId === 'string',
          describe: (d) => `turnId=${String(d.turnId ?? '')} statusDetail=${String(d.statusDetail ?? '')}`,
        },
        timeoutMs,
      ),
    opencode: () =>
      runProvider(
        'opencode',
        (cwd) => new OpenCodeAdapter({ cwd }),
        {
          isCompleted: (event) =>
            event.kind === 'status_change' &&
            event.data?.status === 'idle' &&
            'stopReason' in (event.data ?? {}),
          describe: (d) => `stopReason=${String(d.stopReason ?? '')}`,
        },
        timeoutMs,
      ),
  };

  const selected = only ? [only] : Object.keys(providers);
  if (selected.some((name) => !(name in providers))) {
    throw new Error(`Unknown --only value. Expected one of: ${Object.keys(providers).join(', ')}`);
  }

  const results = [];
  for (const name of selected) {
    console.log(`[smoke] running ${name}...`);
    const result = await providers[name]();
    results.push(result);
    console.log(`[smoke] ${JSON.stringify(result)}`);
  }

  console.log(`[smoke] summary: ${JSON.stringify(results.map((r) => ({ provider: r.provider, ok: r.ok })))}`);
  if (results.some((r) => !r.ok)) process.exitCode = 1;
}

main().catch((err) => {
  console.error(`[smoke] fatal: ${err instanceof Error ? err.message : String(err)}`);
  process.exitCode = 1;
});
