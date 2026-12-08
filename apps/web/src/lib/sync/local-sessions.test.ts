import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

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
            usage: { input_tokens: 500, output_tokens: 120, cache_read_input_tokens: 100 },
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
            info: { total_token_usage: { input_tokens: 900, output_tokens: 250 } },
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

    const codex = sessions.find((s) => s.provider === "codex");
    expect(codex?.envelope.trace.traceId).toBe("local_codex_codex-1");
    expect(codex?.envelope.spans[0].attributes).toMatchObject({
      model: "gpt-4o",
      inputTokens: 900,
      outputTokens: 250,
    });

    const agy = sessions.find((s) => s.provider === "antigravity");
    expect(agy?.envelope.trace.traceId).toBe("local_antigravity_conv-12345678");
    expect(agy?.envelope.spans).toHaveLength(2);
  });
});
