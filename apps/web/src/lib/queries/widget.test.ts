import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  getDb,
  ingestTrace,
  resetSqliteClient,
  updateSettings,
  upsertSyncState,
} from "@/lib/db";
import {
  WIDGET_WINDOW_HOURS,
  buildWidgetSnapshot,
  isStale,
  isWidgetWindow,
} from "./widget";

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
  for (const user of [USER_A, USER_B]) {
    db.prepare(
      `INSERT INTO hx_users (id, email, password_hash, display_name, created_at, updated_at)
       VALUES (?, ?, 'hash', ?, ?, ?)`,
    ).run(user.id, user.email, user.displayName, now, now);
  }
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

function seedUsage() {
  const started = new Date(Date.now() - 2_000).toISOString();
  const ended = new Date(Date.now() - 1_000).toISOString();
  ingestTrace({
    projectId: PROJECT_A,
    externalTraceId: "ext_ok",
    name: "agent-ok",
    status: "ok",
    startedAt: started,
    endedAt: ended,
    provider: "claude",
    spans: [
      {
        externalSpanId: "s1",
        name: "llm.cheap",
        kind: "llm",
        status: "ok",
        startedAt: started,
        endedAt: ended,
        // Most tokens, but the cheaper model.
        attributes: {
          model: "cheap-model",
          inputTokens: 10_000,
          outputTokens: 2_000,
          cacheReadTokens: 300,
          cacheWriteTokens: 40,
          costUsd: 0.1,
        },
      },
    ],
  });
  ingestTrace({
    projectId: PROJECT_A,
    externalTraceId: "ext_err",
    name: "agent-err",
    status: "error",
    startedAt: started,
    endedAt: ended,
    provider: "codex",
    spans: [
      {
        externalSpanId: "s1",
        name: "llm.pricey",
        kind: "llm",
        status: "error",
        startedAt: started,
        endedAt: ended,
        attributes: {
          model: "pricey-model",
          inputTokens: 100,
          outputTokens: 50,
          costUsd: 0.9,
        },
      },
    ],
  });
  // Another user's spend must never leak into USER_A's snapshot.
  ingestTrace({
    projectId: PROJECT_B,
    externalTraceId: "ext_b",
    name: "secret",
    status: "ok",
    startedAt: started,
    endedAt: ended,
    spans: [
      {
        externalSpanId: "s1",
        name: "llm",
        kind: "llm",
        status: "ok",
        startedAt: started,
        endedAt: ended,
        attributes: { model: "pricey-model", inputTokens: 1, costUsd: 50 },
      },
    ],
  });
}

describe("isWidgetWindow", () => {
  it("accepts only the contract windows", () => {
    for (const key of ["1h", "24h", "7d", "30d"]) {
      expect(isWidgetWindow(key)).toBe(true);
    }
    for (const bad of ["", "2h", "bogus", "toString", undefined, null, 24]) {
      expect(isWidgetWindow(bad)).toBe(false);
    }
  });

  it("maps windows to hours", () => {
    expect(WIDGET_WINDOW_HOURS).toEqual({ "1h": 1, "24h": 24, "7d": 168, "30d": 720 });
  });
});

describe("isStale", () => {
  const now = Date.parse("2026-12-11T12:00:00.000Z");
  it("is stale without a sync", () => {
    expect(isStale(null, now)).toBe(true);
  });
  it("is fresh under 30 minutes and stale at 30 minutes", () => {
    expect(isStale("2026-12-11T11:31:00.000Z", now)).toBe(false);
    expect(isStale("2026-12-11T11:30:00.000Z", now)).toBe(true);
  });
  it("treats an unparseable timestamp as stale", () => {
    expect(isStale("nope", now)).toBe(true);
  });
});

describe("buildWidgetSnapshot", () => {
  it("refuses a user with no id", async () => {
    const result = await buildWidgetSnapshot({ ...USER_A, id: "" });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.kind).toBe("unauthorized");
  });

  it("returns a zeroed snapshot for an empty database", async () => {
    const result = await buildWidgetSnapshot(USER_A);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const snap = result.data;

    expect(Number.isFinite(Date.parse(snap.generatedAt))).toBe(true);
    expect(snap).toMatchObject({
      window: "24h",
      projectId: null,
      currency: "USD",
      costUsd: 0,
      todayCostUsd: 0,
      tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      cacheHitPct: 0,
      traces: { total: 0, ok: 0, error: 0, running: 0, errorRate: 0 },
      burnUsdPerHour: 0,
      budget: { dailyUsd: 5, spentTodayUsd: 0, remainingUsd: 5, usedPct: 0 },
      topModel: null,
      topProvider: null,
      comparison: {
        prevCostUsd: 0,
        costDeltaPct: 0,
        prevTraces: 0,
        tracesDeltaPct: 0,
        prevTokens: 0,
        tokensDeltaPct: 0,
      },
      providers: [],
      models: [],
      syncedAt: null,
      stale: true,
    });
    expect(snap.series).toHaveLength(8);
    for (const point of snap.series) {
      expect(Number.isFinite(Date.parse(point.label))).toBe(true);
      expect(point.costUsd).toBe(0);
      expect(point.traces).toBe(0);
      expect(point.tokens).toBe(0);
    }
  });

  it("summarizes seeded usage, picks the top model by cost, and reads budget and sync", async () => {
    seedUsage();
    updateSettings({ dailyBudgetUsd: 2 });
    const syncedAt = new Date(Date.now() - 60_000).toISOString();
    upsertSyncState({
      filePath: "/tmp/session.jsonl",
      provider: "claude",
      mtimeMs: 1,
      fileSize: 1,
      lastSyncedAt: syncedAt,
    });
    upsertSyncState({
      filePath: "/tmp/older.jsonl",
      provider: "codex",
      mtimeMs: 1,
      fileSize: 1,
      lastSyncedAt: new Date(Date.now() - 86_400_000).toISOString(),
    });

    const result = await buildWidgetSnapshot(USER_A, { window: "24h" });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const snap = result.data;

    expect(snap.costUsd).toBe(1);
    expect(snap.todayCostUsd).toBe(1);
    expect(snap.tokens).toEqual({
      input: 10_100,
      output: 2_050,
      cacheRead: 300,
      cacheWrite: 40,
    });
    expect(snap.traces).toEqual({
      total: 2,
      ok: 1,
      error: 1,
      running: 0,
      errorRate: 0.5,
    });
    expect(snap.burnUsdPerHour).toBe(0.0417);
    expect(snap.budget).toEqual({
      dailyUsd: 2,
      spentTodayUsd: 1,
      remainingUsd: 1,
      usedPct: 50,
    });
    expect(snap.topModel).toEqual({
      name: "pricey-model",
      costUsd: 0.9,
      sharePct: 90,
    });
    expect(snap.topProvider).toEqual({
      name: "codex",
      costUsd: 0.9,
      sharePct: 90,
    });
    expect(snap.cacheHitPct).toBe(3);
    expect(snap.comparison).toEqual({
      prevCostUsd: 0,
      costDeltaPct: null,
      prevTraces: 0,
      tracesDeltaPct: null,
      prevTokens: 0,
      tokensDeltaPct: null,
    });
    expect(snap.providers).toEqual([
      { name: "codex", costUsd: 0.9, tokens: 150, sharePct: 90 },
      { name: "claude", costUsd: 0.1, tokens: 12_000, sharePct: 10 },
    ]);
    expect(snap.models).toEqual([
      { name: "pricey-model", costUsd: 0.9, tokens: 150, sharePct: 90, provider: "codex" },
      { name: "cheap-model", costUsd: 0.1, tokens: 12_000, sharePct: 10, provider: "claude" },
    ]);
    expect(snap.series).toHaveLength(8);
    expect(snap.series[7]).toMatchObject({
      costUsd: 1,
      traces: 2,
      tokens: 12_150,
    });
    expect(snap.syncedAt).toBe(syncedAt);
    expect(snap.stale).toBe(false);
  });

  it("compares current window against the previous equal-length window", async () => {
    const now = Date.now();
    const hour = 3_600_000;
    const addTrace = (
      projectId: string,
      id: string,
      hoursAgo: number,
      costUsd: number,
      inputTokens: number,
    ) => {
      const started = new Date(now - hoursAgo * hour).toISOString();
      const ended = new Date(now - hoursAgo * hour + 1_000).toISOString();
      ingestTrace({
        projectId,
        externalTraceId: id,
        name: id,
        status: "ok",
        startedAt: started,
        endedAt: ended,
        provider: "claude",
        spans: [
          {
            externalSpanId: `${id}_s1`,
            name: "llm",
            kind: "llm",
            status: "ok",
            startedAt: started,
            endedAt: ended,
            attributes: { model: "claude-sonnet-4-5", inputTokens, costUsd },
          },
        ],
      });
    };

    // Previous 24h window: [now - 48h, now - 24h) => cost 2.0, traces 4, tokens 4000
    addTrace(PROJECT_A, "prev_1", 30, 0.5, 1_000);
    addTrace(PROJECT_A, "prev_2", 34, 0.5, 1_000);
    addTrace(PROJECT_A, "prev_3", 38, 0.5, 1_000);
    addTrace(PROJECT_A, "prev_4", 42, 0.5, 1_000);
    // Older than previous window (must be excluded)
    addTrace(PROJECT_A, "too_old", 60, 99, 99_000);
    // Another user's previous-window trace (must never leak)
    addTrace(PROJECT_B, "prev_other", 32, 50, 50_000);

    // Current 24h window => cost 1.5, traces 2, tokens 6000
    addTrace(PROJECT_A, "curr_1", 2, 1.0, 4_000);
    addTrace(PROJECT_A, "curr_2", 5, 0.5, 2_000);

    const result = await buildWidgetSnapshot(USER_A, { window: "24h" });
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.data.comparison).toEqual({
      prevCostUsd: 2,
      costDeltaPct: -25,
      prevTraces: 4,
      tracesDeltaPct: -50,
      prevTokens: 4_000,
      tokensDeltaPct: 50,
    });
  });

  it("buckets current-window spend, traces, and tokens into 8 evenly-spaced series points", async () => {
    const now = Date.now();
    const hour = 3_600_000;
    const add = (
      projectId: string,
      id: string,
      hoursAgo: number,
      costUsd: number,
      inputTokens: number,
    ) => {
      const started = new Date(now - hoursAgo * hour).toISOString();
      const ended = new Date(now - hoursAgo * hour + 1_000).toISOString();
      ingestTrace({
        projectId,
        externalTraceId: id,
        name: id,
        status: "ok",
        startedAt: started,
        endedAt: ended,
        provider: "claude",
        spans: [
          {
            externalSpanId: `${id}_s1`,
            name: "llm",
            kind: "llm",
            status: "ok",
            startedAt: started,
            endedAt: ended,
            attributes: { model: "claude-opus-4-5", inputTokens, costUsd },
          },
        ],
      });
    };

    // 24h window -> 3h per bucket:
    // bucket 0: [24h..21h ago] -> 22.5h ago
    // bucket 4: [12h..9h ago]  -> 10.5h ago
    // bucket 7: [3h..0h ago]   -> 1h ago
    add(PROJECT_A, "b0", 22.5, 0.25, 1_000);
    add(PROJECT_A, "b4a", 10.5, 0.5, 2_000);
    add(PROJECT_A, "b4b", 10.0, 0.75, 3_000);
    add(PROJECT_A, "b7", 1.0, 1.5, 4_000);
    // Out of window and other-user noise
    add(PROJECT_A, "outside", 26, 10, 10_000);
    add(PROJECT_B, "other_user", 1.0, 20, 20_000);

    const result = await buildWidgetSnapshot(USER_A, { window: "24h" });
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    const { series } = result.data;
    expect(series).toHaveLength(8);
    // Labels are evenly spaced by 3 hours
    const stepMs = Date.parse(series[1].label) - Date.parse(series[0].label);
    expect(stepMs).toBe(3 * hour);
    for (let i = 1; i < series.length; i += 1) {
      expect(Date.parse(series[i].label) - Date.parse(series[i - 1].label)).toBe(stepMs);
    }

    expect(series[0]).toMatchObject({ costUsd: 0.25, traces: 1, tokens: 1_000 });
    expect(series[1]).toMatchObject({ costUsd: 0, traces: 0, tokens: 0 });
    expect(series[4]).toMatchObject({ costUsd: 1.25, traces: 2, tokens: 5_000 });
    expect(series[7]).toMatchObject({ costUsd: 1.5, traces: 1, tokens: 4_000 });
  });

  it("ranks top 4 providers and top 4 models by cost descending", async () => {
    const started = new Date(Date.now() - 5_000).toISOString();
    const ended = new Date(Date.now() - 1_000).toISOString();
    const items = [
      { provider: "p-cheap", model: "m-cheap", cost: 0.05, input: 50_000, cacheRead: 10_000 },
      { provider: "p-mid", model: "m-mid", cost: 0.3, input: 5_000, cacheRead: 1_000 },
      { provider: "p-top", model: "m-top", cost: 0.5, input: 1_000, cacheRead: 500 },
      { provider: "p-fourth", model: "m-fourth", cost: 0.1, input: 2_000, cacheRead: 0 },
      { provider: "p-fifth", model: "m-fifth", cost: 0.05, input: 100, cacheRead: 0 },
    ];

    for (const [idx, item] of items.entries()) {
      ingestTrace({
        projectId: PROJECT_A,
        externalTraceId: `rank_${idx}`,
        name: `rank_${idx}`,
        status: "ok",
        startedAt: started,
        endedAt: ended,
        provider: item.provider,
        spans: [
          {
            externalSpanId: `s_${idx}`,
            name: "llm",
            kind: "llm",
            status: "ok",
            startedAt: started,
            endedAt: ended,
            attributes: {
              model: item.model,
              inputTokens: item.input,
              cacheReadTokens: item.cacheRead,
              costUsd: item.cost,
            },
          },
        ],
      });
    }

    const result = await buildWidgetSnapshot(USER_A, { window: "24h" });
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.data.providers).toHaveLength(4);
    expect(result.data.providers.map((p) => p.name)).toEqual([
      "p-top",
      "p-mid",
      "p-fourth",
      "p-cheap",
    ]);
    expect(result.data.providers[0]).toEqual({
      name: "p-top",
      costUsd: 0.5,
      tokens: 1_000,
      sharePct: 50,
    });
    expect(result.data.providers[3]).toEqual({
      name: "p-cheap",
      costUsd: 0.05,
      tokens: 50_000,
      sharePct: 5,
    });

    expect(result.data.models).toHaveLength(4);
    expect(result.data.models.map((m) => m.name)).toEqual([
      "m-top",
      "m-mid",
      "m-fourth",
      "m-cheap",
    ]);
    expect(result.data.models[0]).toEqual({
      name: "m-top",
      provider: "p-top",
      costUsd: 0.5,
      tokens: 1_000,
      sharePct: 50,
    });
  });

  it("computes cacheHitPct using max(input, cacheRead + cacheWrite)", async () => {
    const started = new Date(Date.now() - 2_000).toISOString();
    const ended = new Date(Date.now() - 1_000).toISOString();
    // Anthropic-style: non-cached input is small, cacheRead + cacheWrite is larger.
    ingestTrace({
      projectId: PROJECT_A,
      externalTraceId: "cache_anthropic",
      name: "cache_test",
      status: "ok",
      startedAt: started,
      endedAt: ended,
      provider: "claude",
      spans: [
        {
          externalSpanId: "c1",
          name: "llm",
          kind: "llm",
          status: "ok",
          startedAt: started,
          endedAt: ended,
          attributes: {
            model: "claude-opus-4-5",
            inputTokens: 100,
            outputTokens: 50,
            cacheReadTokens: 800,
            cacheWriteTokens: 200,
            costUsd: 0.2,
          },
        },
      ],
    });

    const result = await buildWidgetSnapshot(USER_A, { window: "24h" });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    // 800 / max(100, 800 + 200) * 100 = 80.0%
    expect(result.data.cacheHitPct).toBe(80);
  });

  it("keeps today's budget spend for the 1h window", async () => {
    seedUsage();
    const result = await buildWidgetSnapshot(USER_A, { window: "1h" });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.window).toBe("1h");
    expect(result.data.costUsd).toBe(1);
    expect(result.data.burnUsdPerHour).toBe(1);
    expect(result.data.budget.spentTodayUsd).toBe(1);
    expect(result.data.budget.usedPct).toBe(20);
  });

  it("marks an old sync as stale", async () => {
    upsertSyncState({
      filePath: "/tmp/old.jsonl",
      provider: "claude",
      mtimeMs: 1,
      fileSize: 1,
      lastSyncedAt: new Date(Date.now() - 2 * 3_600_000).toISOString(),
    });
    const result = await buildWidgetSnapshot(USER_A);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.syncedAt).not.toBeNull();
    expect(result.data.stale).toBe(true);
  });

  it("returns null syncedAt when hx_sync_state is missing", async () => {
    getDb().exec("DROP TABLE hx_sync_state");
    const result = await buildWidgetSnapshot(USER_A);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.syncedAt).toBeNull();
    expect(result.data.stale).toBe(true);
  });
});
