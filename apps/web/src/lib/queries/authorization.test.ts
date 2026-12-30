import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { getDb, ingestTrace, resetSqliteClient, updateSettings } from "@/lib/db";
import {
  MAX_PAGE_SIZE,
  createProject,
  decodeCursor,
  deleteProject,
  getActivity,
  getOverviewStats,
  getSkillUsageStats,
  getSpanAnalytics,
  getTrace,
  listProjects,
  listTraces,
  ownedProject,
  ownedProjectIds,
  renameProject,
} from "./traces";

/**
 * Authorization, isolation, pagination, filtering, and real SQL aggregate tests
 * running directly against in-memory SQLite.
 */

const USER_A = {
  id: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
  email: "a@example.test",
  displayName: "A",
};

const USER_B = {
  id: "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb",
  email: "b@example.test",
  displayName: "B",
};

const PROJECT_A = "11111111-1111-1111-1111-111111111111";
const PROJECT_B = "22222222-2222-2222-2222-222222222222";

beforeEach(() => {
  resetSqliteClient();
  const db = getDb();
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO hx_users (id, email, password_hash, display_name, created_at, updated_at)
     VALUES (?, ?, 'hash', ?, ?, ?)`,
  ).run(USER_A.id, USER_A.email, USER_A.displayName, now, now);
  db.prepare(
    `INSERT INTO hx_users (id, email, password_hash, display_name, created_at, updated_at)
     VALUES (?, ?, 'hash', ?, ?, ?)`,
  ).run(USER_B.id, USER_B.email, USER_B.displayName, now, now);
  db.prepare(
    `INSERT INTO hx_projects (id, owner_id, name, created_at, updated_at)
     VALUES (?, ?, 'Project A', ?, ?)`,
  ).run(PROJECT_A, USER_A.id, now, now);
  db.prepare(
    `INSERT INTO hx_projects (id, owner_id, name, created_at, updated_at)
     VALUES (?, ?, 'Project B', ?, ?)`,
  ).run(PROJECT_B, USER_B.id, now, now);
});

afterEach(() => {
  resetSqliteClient();
});

describe("ownedProjectIds & ownedProject", () => {
  it("returns only projects owned by the session user", async () => {
    expect(await ownedProjectIds(USER_A)).toEqual({ ok: true, data: [PROJECT_A] });
    expect(await ownedProjectIds(USER_B)).toEqual({ ok: true, data: [PROJECT_B] });
  });

  it("refuses a user with no id", async () => {
    const result = await ownedProjectIds({ ...USER_A, id: "" });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.kind).toBe("unauthorized");
  });

  it("returns null when requesting another user's project", async () => {
    expect(await ownedProject(USER_A, PROJECT_A)).toEqual({
      ok: true,
      data: { id: PROJECT_A, name: "Project A" },
    });
    expect(await ownedProject(USER_A, PROJECT_B)).toEqual({
      ok: true,
      data: null,
    });
  });
});

describe("listTraces isolation, pagination, and filters", () => {
  it("isolates traces by owner and returns exact total with cursor pagination", async () => {
    const base = Date.now() - 100_000;
    for (let i = 0; i < 5; i += 1) {
      ingestTrace({
        projectId: PROJECT_A,
        externalTraceId: `ext_a_${i}`,
        name: i % 2 === 0 ? "agent-alpha" : "agent-beta",
        status: i === 0 ? "error" : "ok",
        startedAt: new Date(base + i * 1000).toISOString(),
        endedAt: new Date(base + i * 1000 + 500).toISOString(),
        provider: i % 2 === 0 ? "claude" : "codex",
        spans: [
          {
            externalSpanId: "spn_1",
            name: "llm.step",
            kind: "llm",
            status: "ok",
            startedAt: new Date(base + i * 1000).toISOString(),
            endedAt: new Date(base + i * 1000 + 400).toISOString(),
            attributes: {
              model: i % 2 === 0 ? "claude-sonnet" : "gpt-4o",
              inputTokens: 100,
              outputTokens: 50,
            },
          },
        ],
      });
    }

    ingestTrace({
      projectId: PROJECT_B,
      externalTraceId: "ext_b_1",
      name: "secret-agent",
      status: "ok",
      startedAt: new Date(base + 10_000).toISOString(),
      endedAt: new Date(base + 10_500).toISOString(),
      spans: [],
    });

    // Page 1 for USER_A: total is 5, never leaks USER_B's trace.
    const p1 = await listTraces(USER_A, { projectId: null, limit: 2 });
    expect(p1.ok).toBe(true);
    if (!p1.ok) return;
    expect(p1.data.total).toBe(5);
    expect(p1.data.items).toHaveLength(2);
    expect(p1.data.hasMore).toBe(true);
    expect(p1.data.nextCursor).not.toBeNull();
    expect(decodeCursor(p1.data.nextCursor ?? undefined)?.id).toBe(
      p1.data.items[1].id,
    );

    // Page 2 via cursor returns next 2 distinct items.
    const p2 = await listTraces(USER_A, {
      projectId: null,
      limit: 2,
      cursor: p1.data.nextCursor ?? undefined,
    });
    expect(p2.ok).toBe(true);
    if (!p2.ok) return;
    expect(p2.data.total).toBe(5);
    expect(p2.data.items).toHaveLength(2);
    expect(p2.data.items[0].id).not.toBe(p1.data.items[0].id);
    expect(p2.data.items[0].id).not.toBe(p1.data.items[1].id);

    // Asking for USER_B's project returns empty page.
    const unowned = await listTraces(USER_A, { projectId: PROJECT_B });
    expect(unowned).toEqual({
      ok: true,
      data: { items: [], total: 0, nextCursor: null, hasMore: false },
    });

    // Filter by provider, model, status, and query.
    const byProvider = await listTraces(USER_A, {
      projectId: PROJECT_A,
      provider: "claude",
    });
    expect(byProvider.ok && byProvider.data.total).toBe(3);

    const byModel = await listTraces(USER_A, {
      projectId: PROJECT_A,
      model: "gpt-4o",
    });
    expect(byModel.ok && byModel.data.total).toBe(2);

    const byStatus = await listTraces(USER_A, {
      projectId: PROJECT_A,
      status: "error",
    });
    expect(byStatus.ok && byStatus.data.total).toBe(1);

    const byQuery = await listTraces(USER_A, {
      projectId: PROJECT_A,
      query: "alpha",
    });
    expect(byQuery.ok && byQuery.data.total).toBe(3);
  });

  it("filters loopsOnly (>= 20 spans)", async () => {
    const now = new Date().toISOString();
    ingestTrace({
      projectId: PROJECT_A,
      externalTraceId: "short_trace",
      name: "short",
      status: "ok",
      startedAt: now,
      endedAt: now,
      spans: [
        {
          externalSpanId: "s0",
          name: "step",
          kind: "tool",
          status: "ok",
          startedAt: now,
        },
      ],
    });
    ingestTrace({
      projectId: PROJECT_A,
      externalTraceId: "loop_trace",
      name: "runaway",
      status: "error",
      startedAt: now,
      endedAt: now,
      spans: Array.from({ length: 22 }, (_, i) => ({
        externalSpanId: `s${i}`,
        name: "tool.retry",
        kind: "tool",
        status: "ok",
        startedAt: now,
      })),
    });

    const loops = await listTraces(USER_A, {
      projectId: PROJECT_A,
      loopsOnly: true,
    });
    expect(loops.ok).toBe(true);
    if (!loops.ok) return;
    expect(loops.data.total).toBe(1);
    expect(loops.data.items[0].name).toBe("runaway");
  });

  it("matches provider filter aliases for sdk (sdk/otlp/custom/empty) and claude (claude/claude-code)", async () => {
    const now = new Date().toISOString();
    const providers: Array<{ id: string; provider?: string | null }> = [
      { id: "p_sdk", provider: "sdk" },
      { id: "p_otlp", provider: "otlp" },
      { id: "p_custom", provider: "custom" },
      { id: "p_empty", provider: null },
      { id: "p_claude", provider: "claude" },
      { id: "p_claude_code", provider: "claude-code" },
      { id: "p_codex", provider: "codex" },
    ];

    for (const item of providers) {
      ingestTrace({
        projectId: PROJECT_A,
        externalTraceId: item.id,
        name: item.id,
        status: "ok",
        startedAt: now,
        endedAt: now,
        provider: item.provider ?? null,
        spans: [],
      });
    }

    const sdkFiltered = await listTraces(USER_A, {
      projectId: PROJECT_A,
      provider: "sdk",
    });
    expect(sdkFiltered.ok).toBe(true);
    if (!sdkFiltered.ok) return;
    expect(sdkFiltered.data.items.map((t) => t.name).sort()).toEqual([
      "p_custom",
      "p_empty",
      "p_otlp",
      "p_sdk",
    ]);

    const claudeFiltered = await listTraces(USER_A, {
      projectId: PROJECT_A,
      provider: "claude",
    });
    expect(claudeFiltered.ok).toBe(true);
    if (!claudeFiltered.ok) return;
    expect(claudeFiltered.data.items.map((t) => t.name).sort()).toEqual([
      "p_claude",
      "p_claude_code",
    ]);
  });
});

describe("real SQL aggregates beyond MAX_PAGE_SIZE (100)", () => {
  it("computes exact overview stats, activity, span analytics, and skill usage across 130 traces", async () => {
    const base = Date.now() - 3_600_000;
    const totalCount = MAX_PAGE_SIZE + 30; // 130 > 100

    for (let i = 0; i < totalCount; i += 1) {
      const started = new Date(base + i * 20_000).toISOString();
      const ended = new Date(base + i * 20_000 + 1000).toISOString();
      ingestTrace({
        projectId: PROJECT_A,
        externalTraceId: `bulk_${i}`,
        name: "bulk-agent",
        status: i < 10 ? "error" : "ok",
        startedAt: started,
        endedAt: ended,
        provider: i % 2 === 0 ? "claude" : "codex",
        spans: [
          {
            externalSpanId: "spn_llm",
            name: "llm.call",
            kind: "llm",
            status: i < 10 ? "error" : "ok",
            startedAt: started,
            endedAt: ended,
            attributes: {
              model: "gpt-4o-mini",
              inputTokens: 100,
              outputTokens: 50,
              cacheReadTokens: 25,
              cacheWriteTokens: 10,
              skill: i < 20 ? "code-review" : undefined,
            },
          },
        ],
      });
    }

    const since = new Date(base - 60_000).toISOString();
    const overview = await getOverviewStats(USER_A, {
      projectId: PROJECT_A,
      since,
    });
    expect(overview.ok).toBe(true);
    if (!overview.ok) return;
    expect(overview.data.stats.totalTraces).toBe(130);
    expect(overview.data.stats.errorCount).toBe(10);
    expect(overview.data.stats.avgLatencyMs).toBe(1000);

    const activity = await getActivity(USER_A, {
      projectId: PROJECT_A,
      since,
      buckets: 10,
    });
    expect(activity.ok).toBe(true);
    if (!activity.ok) return;
    const sumTraces = activity.data.reduce((sum, p) => sum + p.traces, 0);
    const sumErrors = activity.data.reduce((sum, p) => sum + p.errors, 0);
    expect(sumTraces).toBe(130);
    expect(sumErrors).toBe(10);
    for (const point of activity.data) {
      const split = Object.values(point.byProvider).reduce((a, b) => a + b, 0);
      expect(split).toBe(point.traces);
    }

    const spans = await getSpanAnalytics(USER_A, {
      projectId: PROJECT_A,
      since,
    });
    expect(spans.ok).toBe(true);
    if (!spans.ok) return;
    expect(spans.data.totalInputTokens).toBe(130 * 100);
    expect(spans.data.totalOutputTokens).toBe(130 * 50);
    expect(spans.data.totalCacheReadTokens).toBe(130 * 25);
    expect(spans.data.totalCacheWriteTokens).toBe(130 * 10);
    expect(spans.data.providerUsage.map((p) => p.provider).sort()).toEqual([
      "claude",
      "codex",
    ]);

    const skills = await getSkillUsageStats(USER_A, {
      projectId: PROJECT_A,
      since,
    });
    expect(skills.ok).toBe(true);
    if (!skills.ok) return;
    expect(skills.data).toHaveLength(1);
    expect(skills.data[0].skill).toBe("code-review");
    expect(skills.data[0].calls).toBe(20);
  });

  it("applies customPricing and cache rates in getSpanAnalytics without double-counting", async () => {
    updateSettings({
      customPricing: {
        "gpt-4.1": {
          inputPer1M: 10,
          outputPer1M: 20,
          cacheReadPer1M: 2,
          cacheWritePer1M: 4,
        },
      },
    });

    const now = new Date().toISOString();
    ingestTrace({
      projectId: PROJECT_A,
      externalTraceId: "pricing_analytics_1",
      name: "pricing-check",
      status: "ok",
      startedAt: now,
      endedAt: now,
      provider: "sdk",
      spans: [
        {
          externalSpanId: "spn_1",
          name: "llm.gpt-4.1",
          kind: "llm",
          status: "ok",
          startedAt: now,
          endedAt: now,
          attributes: {
            model: "gpt-4.1",
            inputTokens: 1_000_000,
            outputTokens: 100_000,
            cacheReadTokens: 600_000,
            cacheWriteTokens: 100_000,
          },
        },
      ],
    });

    const analytics = await getSpanAnalytics(USER_A, {
      projectId: PROJECT_A,
    });
    expect(analytics.ok).toBe(true);
    if (!analytics.ok) return;
    // uncached = 300k @ $10 ($3) + output = 100k @ $20 ($2) + cacheRead = 600k @ $2 ($1.2) + cacheWrite = 100k @ $4 ($0.4) = $6.6
    expect(analytics.data.totalCostUsd).toBeCloseTo(6.6, 6);
  });

  it("uses the cost stored by local sync, unless the trace is external or has a custom price", async () => {
    const now = new Date().toISOString();
    const ingest = (id: string, model: string, source?: string) =>
      ingestTrace({
        projectId: PROJECT_A,
        externalTraceId: id,
        name: id,
        status: "ok",
        startedAt: now,
        endedAt: now,
        provider: "codex",
        metadata: source ? { source } : {},
        spans: [
          {
            externalSpanId: `${id}_span`,
            name: `llm.${model}`,
            kind: "llm",
            status: "ok",
            startedAt: now,
            endedAt: now,
            attributes: {
              model,
              inputTokens: 1_000_000,
              outputTokens: 0,
              estimatedCostUsd: 7.5,
            },
          },
        ],
      });
    updateSettings({
      customPricing: {
        "custom-a": { inputPer1M: 1, outputPer1M: 1 },
        "custom-b": { inputPer1M: 2, outputPer1M: 2 },
      },
    });
    ingest("synced", "gpt-4.1", "local-sync");
    ingest("synced_custom", "custom-a", "local-sync");
    ingest("external", "custom-b");

    const analytics = await getSpanAnalytics(USER_A, { projectId: PROJECT_A });
    expect(analytics.ok).toBe(true);
    if (!analytics.ok) return;
    const byModel = new Map(
      analytics.data.modelUsage.map((point) => [point.model, point]),
    );
    expect(byModel.get("gpt-4.1")?.costUsd).toBeCloseTo(7.5, 6);
    expect(byModel.get("gpt-4.1")?.provider).toBe("codex");
    expect(byModel.get("custom-a")?.costUsd).toBeCloseTo(1, 6);
    expect(byModel.get("custom-b")?.costUsd).toBeCloseTo(2, 6);
  });
});

describe("getTrace authorization & project CRUD", () => {
  it("reports not_found for another user's trace and rejects malformed ids", async () => {
    const now = new Date().toISOString();
    const { traceId } = ingestTrace({
      projectId: PROJECT_B,
      externalTraceId: "b_only",
      name: "private-agent",
      status: "ok",
      startedAt: now,
      endedAt: now,
      spans: [],
    });

    const allowed = await getTrace(USER_B, traceId);
    expect(allowed.ok).toBe(true);

    const denied = await getTrace(USER_A, traceId);
    expect(denied.ok).toBe(false);
    if (!denied.ok) expect(denied.error.kind).toBe("not_found");

    for (const badId of ["not-a-uuid", "", "1; drop table hx_traces"]) {
      const bad = await getTrace(USER_A, badId);
      expect(bad.ok).toBe(false);
      if (!bad.ok) expect(bad.error.kind).toBe("not_found");
    }
  });

  it("creates, lists, renames, and deletes owned projects only", async () => {
    const created = await createProject(USER_A, { name: "Extra" });
    expect(created.ok).toBe(true);
    if (!created.ok) return;

    const listA = await listProjects(USER_A);
    expect(listA.ok && listA.data).toHaveLength(2);

    // USER_B cannot rename or delete USER_A's project.
    const deniedRename = await renameProject(USER_B, created.data.id, {
      name: "Hijack",
    });
    expect(deniedRename.ok).toBe(false);
    const deniedDel = await deleteProject(USER_B, created.data.id);
    expect(deniedDel.ok).toBe(false);

    // USER_A can rename and delete it.
    const renamed = await renameProject(USER_A, created.data.id, {
      name: "Extra Renamed",
      description: "New desc",
    });
    expect(renamed.ok && renamed.data.name).toBe("Extra Renamed");

    const deleted = await deleteProject(USER_A, created.data.id);
    expect(deleted).toEqual({ ok: true, data: { id: created.data.id } });
  });
});
