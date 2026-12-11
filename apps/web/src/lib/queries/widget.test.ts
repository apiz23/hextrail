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
      traces: { total: 0, ok: 0, error: 0, running: 0, errorRate: 0 },
      burnUsdPerHour: 0,
      budget: { dailyUsd: 5, spentTodayUsd: 0, remainingUsd: 5, usedPct: 0 },
      topModel: null,
      topProvider: null,
      syncedAt: null,
      stale: true,
    });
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
    expect(snap.syncedAt).toBe(syncedAt);
    expect(snap.stale).toBe(false);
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
