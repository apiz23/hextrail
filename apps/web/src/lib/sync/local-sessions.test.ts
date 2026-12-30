import { randomUUID } from "node:crypto";
import { mkdtempSync, mkdirSync, rmSync, truncateSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import {
  ingestTrace,
  openSqliteDatabase,
  updateSettings,
} from "@/lib/db";
import { scanLocalAgentSessions } from "./local-sessions";

let tempHome: string | null = null;

afterEach(() => {
  if (tempHome) {
    rmSync(tempHome, { recursive: true, force: true });
    tempHome = null;
  }
});

describe("scanLocalAgentSessions", () => {
  it("parses Claude Code, Codex, and Antigravity JSONL logs without storing prompts", () => {
    tempHome = mkdtempSync(join(tmpdir(), "hx-sync-test-"));

    // 1. Claude Code fixture
    const claudeDir = join(tempHome, ".claude", "projects", "C--dev--hextrail");
    mkdirSync(claudeDir, { recursive: true });
    writeFileSync(
      join(claudeDir, "sess-claude-1.jsonl"),
      [
        JSON.stringify({
          type: "user",
          timestamp: "2026-12-06T08:00:00.000Z",
          message: { content: "SUPER_SECRET_USER_PROMPT" },
        }),
        JSON.stringify({
          type: "assistant",
          timestamp: "2026-12-06T08:00:02.000Z",
          message: {
            model: "claude-3-5-sonnet",
            usage: {
              input_tokens: 500,
              output_tokens: 120,
              cache_read_input_tokens: 100,
              cache_creation_input_tokens: 50,
            },
            content: [{ type: "tool_use", name: "Bash" }],
          },
        }),
      ].join("\n"),
    );

    // 2. Codex fixture
    const codexDir = join(tempHome, ".codex", "sessions", "2026", "12", "06");
    mkdirSync(codexDir, { recursive: true });
    writeFileSync(
      join(codexDir, "rollout-1.jsonl"),
      [
        JSON.stringify({
          type: "session_meta",
          timestamp: "2026-12-06T08:05:00.000Z",
          payload: { session_id: "codex-1", cwd: "/dev/hextrail" },
        }),
        JSON.stringify({
          type: "turn_context",
          timestamp: "2026-12-06T08:05:01.000Z",
          payload: { model: "gpt-4o" },
        }),
        JSON.stringify({
          type: "response_item",
          timestamp: "2026-12-06T08:05:02.000Z",
          payload: { type: "function_call", name: "exec_command" },
        }),
        JSON.stringify({
          type: "event_msg",
          timestamp: "2026-12-06T08:05:04.000Z",
          payload: {
            type: "token_count",
            info: {
              total_token_usage: {
                input_tokens: 900,
                output_tokens: 250,
                cached_input_tokens: 400,
                reasoning_output_tokens: 50,
              },
            },
          },
        }),
      ].join("\n"),
    );

    // 3. Antigravity fixture
    const agyDir = join(
      tempHome,
      ".t3",
      "userdata",
      "providers",
      "antigravity",
      "hash1",
      "antigravity-acp",
      "brain",
      "conv-12345678",
      ".system_generated",
      "logs",
    );
    mkdirSync(agyDir, { recursive: true });
    writeFileSync(
      join(agyDir, "transcript.jsonl"),
      JSON.stringify({
        type: "PLANNER_RESPONSE",
        created_at: "2026-12-06T08:10:00.000Z",
        model: "gemini-2.5-flash",
        input_tokens: 700,
        output_tokens: 180,
        cache_read_tokens: 300,
        cache_write_tokens: 100,
        status: "ok",
        tool_calls: [{ name: "read_file" }],
      }),
    );

    const sessions = scanLocalAgentSessions({ home: tempHome });
    expect(sessions).toHaveLength(3);

    const serialized = JSON.stringify(sessions);
    expect(serialized).not.toContain("SUPER_SECRET_USER_PROMPT");

    const claude = sessions.find((s) => s.provider === "claude");
    expect(claude?.envelope.trace.traceId).toBe("local_claude_sess-claude-1");
    expect(claude?.envelope.spans).toHaveLength(2);
    expect(claude?.totalInputTokens).toBe(650);
    expect(claude?.totalOutputTokens).toBe(120);
    expect(claude?.totalCacheReadTokens).toBe(100);
    expect(claude?.totalCacheWriteTokens).toBe(50);
    expect(claude?.totalCostUsd).toBeGreaterThan(0);
    expect(claude?.fileSize).toBeGreaterThan(0);
    expect(claude?.mtimeMs).toBeGreaterThan(0);
    expect(claude?.envelope.trace.metadata).toMatchObject({
      totalInputTokens: 650,
      totalOutputTokens: 120,
      totalCacheReadTokens: 100,
      totalCacheWriteTokens: 50,
      workspace: "hextrail",
      model: "claude-3-5-sonnet",
    });

    const codex = sessions.find((s) => s.provider === "codex");
    expect(codex?.envelope.trace.traceId).toBe("local_codex_codex-1");
    expect(codex?.totalInputTokens).toBe(900);
    expect(codex?.totalOutputTokens).toBe(250); // Reasoning (50) is already part of the 250.
    expect(codex?.totalCacheReadTokens).toBe(400);
    expect(codex?.envelope.spans[0].attributes).toMatchObject({
      model: "gpt-4o",
      inputTokens: 900,
      outputTokens: 250,
      cachedInputTokens: 400,
      reasoningOutputTokens: 50,
    });

    const agy = sessions.find((s) => s.provider === "antigravity");
    expect(agy?.envelope.trace.traceId).toBe("local_antigravity_conv-12345678");
    expect(agy?.envelope.spans).toHaveLength(2);
    expect(agy?.totalInputTokens).toBe(700);
    expect(agy?.totalOutputTokens).toBe(180);
    expect(agy?.totalCacheReadTokens).toBe(300);
    expect(agy?.totalCacheWriteTokens).toBe(100);
  });

  it("accumulates exact token totals and costs on long sessions (> 60 turns) without dropping turns 61+", () => {
    tempHome = mkdtempSync(join(tmpdir(), "hx-sync-long-"));

    // 75 Claude turns (each has 1 LLM turn + 1 tool call = 150 events > MAX_SPANS_PER_SESSION=60)
    const claudeDir = join(tempHome, ".claude", "projects", "C--dev--long-repo");
    mkdirSync(claudeDir, { recursive: true });
    const claudeLines: string[] = [];
    for (let i = 0; i < 75; i++) {
      claudeLines.push(
        JSON.stringify({
          type: "assistant",
          timestamp: `2026-12-06T09:${String(Math.floor(i / 60)).padStart(2, "0")}:${String(i % 60).padStart(2, "0")}.000Z`,
          message: {
            model: "claude-sonnet-4",
            usage: {
              input_tokens: 100,
              output_tokens: 50,
              cache_read_input_tokens: 200,
              cache_creation_input_tokens: 25,
            },
            content: [{ type: "tool_use", name: "Read" }],
          },
        }),
      );
    }
    writeFileSync(join(claudeDir, "long-claude.jsonl"), claudeLines.join("\n"));

    // 75 Antigravity turns
    const agyDir = join(
      tempHome,
      ".gemini",
      "antigravity",
      "brain",
      "conv-long-75",
      ".system_generated",
      "logs",
    );
    mkdirSync(agyDir, { recursive: true });
    const agyLines: string[] = [];
    for (let i = 0; i < 75; i++) {
      agyLines.push(
        JSON.stringify({
          type: "PLANNER_RESPONSE",
          created_at: `2026-12-06T10:${String(Math.floor(i / 60)).padStart(2, "0")}:${String(i % 60).padStart(2, "0")}.000Z`,
          model: "gemini-2.5-pro",
          input_tokens: 400,
          output_tokens: 80,
          cache_read_tokens: 100,
          status: "ok",
          tool_calls: [{ name: "run_command" }],
        }),
      );
    }
    writeFileSync(join(agyDir, "transcript.jsonl"), agyLines.join("\n"));

    const sessions = scanLocalAgentSessions({ home: tempHome });
    expect(sessions).toHaveLength(2);

    const claude = sessions.find((s) => s.provider === "claude");
    expect(claude?.envelope.spans.length).toBeLessThanOrEqual(60); // Span cap respected
    expect(
      claude?.envelope.spans.some((s) => s.spanId === "spn_llm_overflow_1"),
    ).toBe(true);
    expect(claude?.totalInputTokens).toBe(75 * (100 + 200 + 25)); // 24,375
    expect(claude?.totalOutputTokens).toBe(75 * 50); // 3,750
    expect(claude?.totalCacheReadTokens).toBe(75 * 200); // 15,000
    expect(claude?.totalCacheWriteTokens).toBe(75 * 25); // 1,875
    const claudeSpanInputSum = (claude?.envelope.spans ?? []).reduce(
      (sum, s) => sum + Number(s.attributes?.inputTokens ?? 0),
      0,
    );
    const claudeSpanOutputSum = (claude?.envelope.spans ?? []).reduce(
      (sum, s) => sum + Number(s.attributes?.outputTokens ?? 0),
      0,
    );
    expect(claudeSpanInputSum).toBe(24_375);
    expect(claudeSpanOutputSum).toBe(3_750);
    // Built-in estimate stored under estimatedCostUsd (not costUsd) so customPricing works
    expect(claude?.envelope.spans[0].attributes?.costUsd).toBeUndefined();
    expect(claude?.envelope.spans[0].attributes?.estimatedCostUsd).toBeGreaterThan(0);
    expect(claude?.envelope.trace.metadata).toMatchObject({
      llmTurns: 75,
      toolCalls: 75,
      totalInputTokens: 24_375,
      totalOutputTokens: 3_750,
    });

    const agy = sessions.find((s) => s.provider === "antigravity");
    expect(agy?.envelope.spans.length).toBeLessThanOrEqual(60);
    expect(
      agy?.envelope.spans.some((s) => s.spanId === "spn_llm_overflow_1"),
    ).toBe(true);
    expect(agy?.totalInputTokens).toBe(75 * 400); // 30,000
    expect(agy?.totalOutputTokens).toBe(75 * 80); // 6,000
    expect(agy?.totalCacheReadTokens).toBe(75 * 100); // 7,500
    const agySpanInputSum = (agy?.envelope.spans ?? []).reduce(
      (sum, s) => sum + Number(s.attributes?.inputTokens ?? 0),
      0,
    );
    expect(agySpanInputSum).toBe(30_000);
    expect(agy?.envelope.trace.metadata).toMatchObject({
      llmTurns: 75,
      toolCalls: 75,
      totalInputTokens: 30_000,
      totalOutputTokens: 6_000,
    });

    // Ingest overflow Claude session into SQLite and confirm hx_traces preserves 100%
    // of tokens AND respects customPricing overrides!
    const db = openSqliteDatabase(":memory:");
    try {
      const now = new Date().toISOString();
      const userId = randomUUID();
      const projectId = randomUUID();
      db.prepare(
        `INSERT INTO hx_users (id, email, password_hash, display_name, created_at, updated_at)
         VALUES (?, ?, 'hash', 'Dev', ?, ?)`,
      ).run(userId, `${userId}@example.test`, now, now);
      db.prepare(
        `INSERT INTO hx_projects (id, owner_id, name, created_at, updated_at)
         VALUES (?, ?, 'Local AI Agents', ?, ?)`,
      ).run(projectId, userId, now, now);

      updateSettings(
        {
          customPricing: {
            "claude-sonnet-4": {
              inputPer1M: 100,
              outputPer1M: 200,
              cacheReadPer1M: 10,
              cacheWritePer1M: 50,
            },
          },
        },
        db,
      );

      const { trace, spans } = claude!.envelope;
      const { traceId } = ingestTrace(
        {
          projectId,
          externalTraceId: trace.traceId,
          name: trace.name,
          status: trace.status,
          startedAt: trace.startedAt,
          endedAt: trace.endedAt ?? null,
          environment: trace.environment ?? "local",
          provider: "claude",
          metadata: trace.metadata ?? {},
          spans: spans.map((s) => ({
            externalSpanId: s.spanId,
            parentExternalSpanId: s.parentSpanId ?? null,
            name: s.name,
            kind: s.kind,
            status: s.status,
            startedAt: s.startedAt,
            endedAt: s.endedAt ?? null,
            attributes: s.attributes ?? {},
          })),
        },
        db,
      );

      const stored = db
        .prepare(
          `SELECT total_input_tokens, total_output_tokens, total_cache_read_tokens,
                  total_cache_write_tokens, total_cost_usd
           FROM hx_traces WHERE id = ?`,
        )
        .get(traceId) as {
        total_input_tokens: number;
        total_output_tokens: number;
        total_cache_read_tokens: number;
        total_cache_write_tokens: number;
        total_cost_usd: number;
      };

      expect(stored.total_input_tokens).toBe(24_375);
      expect(stored.total_output_tokens).toBe(3_750);
      expect(stored.total_cache_read_tokens).toBe(15_000);
      expect(stored.total_cache_write_tokens).toBe(1_875);
      // 75 turns: uncached=7500 @ $100/1M ($0.75) + output=3750 @ $200/1M ($0.75)
      // + cacheRead=15000 @ $10/1M ($0.15) + cacheWrite=1875 @ $50/1M ($0.09375) = $1.74375
      expect(stored.total_cost_usd).toBeCloseTo(1.74375, 6);
    } finally {
      db.close();
    }
  });

  it("counts usage once when Claude Code logs one reply as several lines", () => {
    tempHome = mkdtempSync(join(tmpdir(), "hx-sync-dup-"));
    const dir = join(tempHome, ".claude", "projects", "repo");
    mkdirSync(dir, { recursive: true });
    const reply = (id: string, second: number, block: Record<string, unknown>) =>
      JSON.stringify({
        type: "assistant",
        timestamp: `2026-12-06T09:00:0${second}.000Z`,
        message: {
          id,
          model: "claude-sonnet-4",
          usage: { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 100 },
          content: [block],
        },
      });
    writeFileSync(
      join(dir, "s.jsonl"),
      [
        reply("msg_1", 0, { type: "text", text: "a" }),
        reply("msg_1", 1, { type: "tool_use", name: "Read" }),
        reply("msg_1", 2, { type: "tool_use", name: "Bash" }),
        reply("msg_2", 3, { type: "text", text: "b" }),
      ].join("\n"),
    );

    const [session] = scanLocalAgentSessions({ home: tempHome });
    expect(session.totalInputTokens).toBe(220);
    expect(session.totalOutputTokens).toBe(10);
    expect(session.envelope.trace.metadata).toMatchObject({ llmTurns: 2, toolCalls: 2 });
  });

  it("prices each Codex request with its own model and prompt length", () => {
    tempHome = mkdtempSync(join(tmpdir(), "hx-sync-codex-cost-"));
    const dir = join(tempHome, ".codex", "sessions", "2026", "12", "06");
    mkdirSync(dir, { recursive: true });
    const line = (type: string, payload: Record<string, unknown>) =>
      JSON.stringify({ type, timestamp: "2026-12-06T09:00:00.000Z", payload });
    const usage = (input_tokens: number, output_tokens: number) => ({ input_tokens, output_tokens });
    const tokens = (total: [number, number], last: [number, number]) =>
      line("event_msg", {
        type: "token_count",
        info: { total_token_usage: usage(...total), last_token_usage: usage(...last) },
      });
    writeFileSync(
      join(dir, "rollout-cost.jsonl"),
      [
        line("turn_context", { model: "gpt-6-luna" }),
        tokens([200_000, 1_000], [200_000, 1_000]),
        tokens([200_000, 1_000], [200_000, 1_000]), // Repeated event.
        line("turn_context", { model: "gpt-6.2-sol" }),
        tokens([500_000, 2_000], [300_000, 1_000]), // Above 272K: long-prompt rates.
      ].join("\n"),
    );

    const [session] = scanLocalAgentSessions({ home: tempHome });
    const luna = 0.2 * 0.1 + 0.001 * 0.5;
    const sol = 0.3 * 4 + 0.001 * 15;
    expect(session.totalInputTokens).toBe(500_000);
    expect(session.totalOutputTokens).toBe(2_000);
    expect(session.totalCostUsd).toBeCloseTo(luna + sol, 6);
    expect(session.envelope.trace.metadata?.modelBreakdown).toMatchObject({
      "gpt-6-luna": { calls: 1, inputTokens: 200_000 },
      "gpt-6.2-sol": { calls: 1, inputTokens: 300_000 },
    });
    expect(session.envelope.spans.map((s) => s.attributes?.model)).toEqual([
      "gpt-6-luna",
      "gpt-6.2-sol",
    ]);
  });

  it("keeps a Codex subagent log apart from its parent session", () => {
    tempHome = mkdtempSync(join(tmpdir(), "hx-sync-codex-sub-"));
    const dir = join(tempHome, ".codex", "sessions", "2026", "12", "06");
    mkdirSync(dir, { recursive: true });
    const line = (type: string, payload: Record<string, unknown>) =>
      JSON.stringify({ type, timestamp: "2026-12-06T09:00:00.000Z", payload });
    const tokens = (input_tokens: number) =>
      line("event_msg", { type: "token_count", info: { total_token_usage: { input_tokens } } });
    const parentMeta = line("session_meta", { id: "parent", session_id: "parent" });
    writeFileSync(join(dir, "rollout-a.jsonl"), [parentMeta, tokens(5_000)].join("\n"));
    writeFileSync(
      join(dir, "rollout-b.jsonl"),
      [line("session_meta", { id: "child", session_id: "parent" }), parentMeta, tokens(70)].join("\n"),
    );

    const byId = Object.fromEntries(
      scanLocalAgentSessions({ home: tempHome }).map((s) => [
        s.envelope.trace.traceId,
        s.totalInputTokens,
      ]),
    );
    expect(byId).toEqual({ local_codex_parent: 5_000, local_codex_child: 70 });
  });

  it("prices 1-hour Claude cache writes apart from 5-minute writes", () => {
    tempHome = mkdtempSync(join(tmpdir(), "hx-sync-cache-1h-"));
    const dir = join(tempHome, ".claude", "projects", "repo");
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, "s.jsonl"),
      JSON.stringify({
        type: "assistant",
        timestamp: "2026-12-06T09:00:00.000Z",
        message: {
          id: "msg_1",
          model: "claude-opus-5-6",
          usage: {
            input_tokens: 0,
            output_tokens: 0,
            cache_creation_input_tokens: 100_000,
            cache_creation: {
              ephemeral_5m_input_tokens: 40_000,
              ephemeral_1h_input_tokens: 60_000,
            },
          },
        },
      }),
    );
    const [session] = scanLocalAgentSessions({ home: tempHome });
    expect(session.totalCostUsd).toBeCloseTo(0.04 * 5 + 0.06 * 8, 6);
  });

  it("re-reads a large growing file only after the resync delay", () => {
    tempHome = mkdtempSync(join(tmpdir(), "hx-sync-large-"));
    const dir = join(tempHome, ".claude", "projects", "repo");
    mkdirSync(dir, { recursive: true });
    const file = join(dir, "s.jsonl");
    writeFileSync(
      file,
      JSON.stringify({
        type: "assistant",
        timestamp: "2026-12-06T09:00:00.000Z",
        message: { id: "msg_1", model: "claude-sonnet-4", usage: { input_tokens: 10 } },
      }) + "\n",
    );
    truncateSync(file, 26 * 1024 * 1024); // Sparse padding, above the large-file size.

    const home = tempHome;
    const scan = (known: number) =>
      scanLocalAgentSessions({ home, sinceMtimeByPath: new Map([[file, known]]) });
    expect(scanLocalAgentSessions({ home: tempHome })).toHaveLength(1);
    expect(scan(Date.now() - 60_000)).toHaveLength(0);
    expect(scan(Date.now() - 6 * 60_000)).toHaveLength(1);
  });

  it("extracts skill slugs from SKILL.md paths and skill tool calls without leaking prompt text", () => {
    tempHome = mkdtempSync(join(tmpdir(), "hx-sync-skills-"));

    // Claude with Windows SKILL.md path + Skill tool call
    const claudeDir = join(tempHome, ".claude", "projects", "C--dev--app");
    mkdirSync(claudeDir, { recursive: true });
    writeFileSync(
      join(claudeDir, "skills-claude.jsonl"),
      [
        JSON.stringify({
          type: "user",
          timestamp: "2026-12-06T11:00:00.000Z",
          message: {
            content:
              "TOP_SECRET_PROMPT read C:\\Users\\Alice\\.claude\\skills\\Design-Taste-Frontend\\SKILL.md",
          },
        }),
        JSON.stringify({
          type: "assistant",
          timestamp: "2026-12-06T11:00:02.000Z",
          message: {
            model: "claude-sonnet-4",
            usage: { input_tokens: 200, output_tokens: 50 },
            content: [
              { type: "tool_use", name: "Skill", input: { skill: "HyperFrames" } },
              {
                type: "tool_use",
                name: "Read",
                input: { file_path: "/home/alice/.claude/skills/design-taste-frontend/SKILL.md" },
              },
            ],
          },
        }),
      ].join("\n"),
    );

    // Codex with activate_skill + Unix SKILL.md path
    const codexDir = join(tempHome, ".codex", "sessions", "2026", "12", "06");
    mkdirSync(codexDir, { recursive: true });
    writeFileSync(
      join(codexDir, "rollout-skill.jsonl"),
      [
        JSON.stringify({
          type: "session_meta",
          timestamp: "2026-12-06T11:05:00.000Z",
          payload: { session_id: "codex-skill-1", cwd: "C:\\dev\\hextrail" },
        }),
        JSON.stringify({
          type: "response_item",
          timestamp: "2026-12-06T11:05:02.000Z",
          payload: {
            type: "function_call",
            name: "activate_skill",
            arguments: JSON.stringify({ name: "Run-Workflow" }),
          },
        }),
        JSON.stringify({
          type: "event_msg",
          timestamp: "2026-12-06T11:05:03.000Z",
          payload: {
            type: "token_count",
            info: { total_token_usage: { input_tokens: 300, output_tokens: 100 } },
          },
        }),
      ].join("\n"),
    );

    // Gemini CLI with use_skill + SKILL.md path
    const geminiChatsDir = join(tempHome, ".gemini", "tmp", "project-abc", "chats");
    mkdirSync(geminiChatsDir, { recursive: true });
    writeFileSync(
      join(geminiChatsDir, "session-2026-12-06-1.json"),
      JSON.stringify({
        sessionId: "gem-skill-1",
        startTime: "2026-12-06T11:10:00.000Z",
        lastUpdated: "2026-12-06T11:12:00.000Z",
        messages: [
          {
            type: "user",
            timestamp: "2026-12-06T11:10:00.000Z",
            content: "PRIVATE_GEMINI_PROMPT /opt/skills/Media-Use/SKILL.md",
          },
          {
            type: "gemini",
            timestamp: "2026-12-06T11:11:00.000Z",
            model: "gemini-2.5-flash",
            tokens: { input: 600, output: 140, cached: 200 },
            toolCalls: [
              {
                name: "use_skill",
                args: { skill_name: "Agy-Customizations" },
                status: "success",
              },
            ],
          },
        ],
      }),
    );

    const sessions = scanLocalAgentSessions({ home: tempHome });
    expect(sessions).toHaveLength(3);

    const serialized = JSON.stringify(sessions);
    expect(serialized).not.toContain("TOP_SECRET_PROMPT");
    expect(serialized).not.toContain("PRIVATE_GEMINI_PROMPT");

    const claude = sessions.find((s) => s.provider === "claude");
    expect(claude?.skillsUsed).toEqual(["design-taste-frontend", "hyperframes"]);
    expect(claude?.envelope.trace.metadata?.skillsUsed).toEqual([
      "design-taste-frontend",
      "hyperframes",
    ]);

    const codex = sessions.find((s) => s.provider === "codex");
    expect(codex?.skillsUsed).toEqual(["run-workflow"]);
    expect(codex?.envelope.trace.metadata?.workspace).toBe("hextrail");

    const gemini = sessions.find((s) => s.provider === "gemini");
    expect(gemini?.envelope.trace.traceId).toBe("local_gemini_gem-skill-1");
    expect(gemini?.skillsUsed).toEqual(["agy-customizations", "media-use"]);
    expect(gemini?.totalInputTokens).toBe(600);
    expect(gemini?.totalOutputTokens).toBe(140);
    expect(gemini?.totalCacheReadTokens).toBe(200);
  });

  it("deduplicates Antigravity across T3 userdata & standalone brain, and skips unchanged files with sinceMtimeByPath", () => {
    tempHome = mkdtempSync(join(tmpdir(), "hx-sync-inc-"));

    // Same convId in both T3 userdata (older) and standalone ~/.gemini/antigravity/brain (newer)
    const t3Dir = join(
      tempHome,
      ".t3",
      "userdata",
      "providers",
      "antigravity",
      "h1",
      "antigravity-acp",
      "brain",
      "conv-shared",
      ".system_generated",
      "logs",
    );
    const standaloneDir = join(
      tempHome,
      ".gemini",
      "antigravity",
      "brain",
      "conv-shared",
      ".system_generated",
      "logs",
    );
    mkdirSync(t3Dir, { recursive: true });
    mkdirSync(standaloneDir, { recursive: true });

    const t3File = join(t3Dir, "transcript.jsonl");
    const standaloneFile = join(standaloneDir, "transcript.jsonl");

    writeFileSync(
      t3File,
      JSON.stringify({
        type: "PLANNER_RESPONSE",
        created_at: "2026-12-06T12:00:00.000Z",
        model: "gemini-2.5-flash",
        input_tokens: 100,
        output_tokens: 20,
      }),
    );
    writeFileSync(
      standaloneFile,
      JSON.stringify({
        type: "PLANNER_RESPONSE",
        created_at: "2026-12-06T12:05:00.000Z",
        model: "gemini-2.5-pro",
        input_tokens: 500,
        output_tokens: 100,
      }),
    );

    // Ensure standaloneFile has strictly newer mtime than t3File
    const older = new Date("2026-12-06T12:00:00.000Z");
    const newer = new Date("2026-12-06T12:05:00.000Z");
    utimesSync(t3File, older, older);
    utimesSync(standaloneFile, newer, newer);

    const firstPass = scanLocalAgentSessions({ home: tempHome });
    expect(firstPass).toHaveLength(1);
    expect(firstPass[0].filePath).toBe(standaloneFile);
    expect(firstPass[0].totalInputTokens).toBe(500);

    // Second pass with sinceMtimeByPath should skip the unchanged file
    const mtimeMap = new Map(firstPass.map((s) => [s.filePath, s.mtimeMs]));
    const secondPass = scanLocalAgentSessions({
      home: tempHome,
      sinceMtimeByPath: mtimeMap,
    });
    expect(secondPass).toHaveLength(0);

    // Modify standalone file with a newer mtime -> should re-parse
    writeFileSync(
      standaloneFile,
      [
        JSON.stringify({
          type: "PLANNER_RESPONSE",
          created_at: "2026-12-06T12:05:00.000Z",
          model: "gemini-2.5-pro",
          input_tokens: 500,
          output_tokens: 100,
        }),
        JSON.stringify({
          type: "PLANNER_RESPONSE",
          created_at: "2026-12-06T12:06:00.000Z",
          model: "gemini-2.5-pro",
          input_tokens: 250,
          output_tokens: 50,
        }),
      ].join("\n"),
    );
    const updatedTime = new Date("2026-12-06T12:06:00.000Z");
    utimesSync(standaloneFile, updatedTime, updatedTime);

    const thirdPass = scanLocalAgentSessions({
      home: tempHome,
      sinceMtimeByPath: mtimeMap,
    });
    expect(thirdPass).toHaveLength(1);
    expect(thirdPass[0].totalInputTokens).toBe(750);
    expect(thirdPass[0].totalOutputTokens).toBe(150);
  });
});
