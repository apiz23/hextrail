import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

import { getDb, ingestTrace, resetSqliteClient } from "@/lib/db";
import { createApiKey } from "@/lib/api-keys/keys";
import { createProject, getTrace } from "@/lib/queries/traces";
import { redactRecord } from "./redact";

/**
 * Real local SQLite end-to-end integration tests covering:
 *  - Atomic trace/span ingestion, rollback, idempotency, and running->final updates
 *  - HTTP route handlers (`POST /api/v1/traces`, `POST /api/v1/otlp/v1/traces`,
 *    `GET /api/health`, `GET/PATCH /api/settings`, `POST /api/settings/prune`,
 *    `PATCH/DELETE /api/projects/[projectId]`)
 */

vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: () => undefined,
  }),
}));

const { ensureLocalUser } = await import("@/lib/auth/session");
const { POST: postTraces } = await import("@/app/api/v1/traces/route");
const { POST: postOtlp } = await import("@/app/api/v1/otlp/v1/traces/route");
const { POST: postSignup } = await import("@/app/api/auth/signup/route");
const { GET: getHealth } = await import("@/app/api/health/route");
const { GET: getSettings, PATCH: patchSettings } = await import(
  "@/app/api/settings/route"
);
const { POST: postPrune } = await import("@/app/api/settings/prune/route");
const { PATCH: patchProject, DELETE: deleteProjectRoute } = await import(
  "@/app/api/projects/[projectId]/route"
);

let projectId: string;
let otherProjectId: string;
let apiKey: string;

beforeEach(async () => {
  resetSqliteClient();
  delete process.env.HEXTRAIL_AUTH_MODE;
  delete process.env.HEXTRAIL_PASSWORD;

  const localUser = ensureLocalUser();
  const db = getDb();
  const existing = db
    .prepare(`SELECT id FROM hx_projects WHERE owner_id = ?`)
    .get(localUser.id) as { id: string };
  projectId = existing.id;

  const secondProj = await createProject(localUser, { name: "Second Project" });
  if (!secondProj.ok) throw new Error("Failed to seed second project");
  otherProjectId = secondProj.data.id;

  const createdKey = await createApiKey(localUser, {
    projectId,
    name: "itest-key",
  });
  if (!createdKey.ok) throw new Error("Failed to create test key");
  apiKey = createdKey.data.rawKey;
});

afterEach(() => {
  resetSqliteClient();
  delete process.env.HEXTRAIL_AUTH_MODE;
  delete process.env.HEXTRAIL_PASSWORD;
  delete process.env.HEXTRAIL_ALLOW_SIGNUP;
});

describe("ingestion & HTTP routes: real SQLite integration", () => {
  it("ingests a trace via POST /api/v1/traces, enforces idempotency, and redacts secrets", async () => {
    const startedAt = new Date(Date.now() - 1000).toISOString();
    const endedAt = new Date().toISOString();
    const payload = {
      schemaVersion: 1,
      trace: {
        traceId: "trc_http_1",
        name: "integration-agent",
        status: "ok",
        startedAt,
        endedAt,
        environment: "local",
        metadata: {
          region: "localhost",
          access_token: "super-secret-value",
          nested: { password: "also-secret" },
        },
      },
      spans: [
        {
          spanId: "spn_1",
          name: "llm.plan",
          kind: "llm",
          status: "ok",
          startedAt,
          endedAt,
          attributes: { model: "gpt-4o-mini", inputTokens: 320, outputTokens: 80 },
        },
      ],
    };

    const req1 = new NextRequest("http://localhost:3000/api/v1/traces", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify(payload),
    });

    const res1 = await postTraces(req1);
    expect(res1.status).toBe(201);
    const body1 = await res1.json();
    expect(body1.duplicate).toBe(false);
    expect(body1.spansAccepted).toBe(1);

    // Duplicate final submission is a 200 no-op.
    const req2 = new NextRequest("http://localhost:3000/api/v1/traces", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({ ...payload, spans: [] }),
    });
    const res2 = await postTraces(req2);
    expect(res2.status).toBe(200);
    const body2 = await res2.json();
    expect(body2.duplicate).toBe(true);
    expect(body2.traceId).toBe(body1.traceId);

    // Verify stored trace is redacted and keeps original span.
    const localUser = ensureLocalUser();
    const loaded = await getTrace(localUser, body1.traceId);
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) return;
    expect(loaded.data.spans).toHaveLength(1);
    const metaJson = JSON.stringify(loaded.data.metadata);
    expect(metaJson).not.toContain("super-secret-value");
    expect(metaJson).not.toContain("also-secret");
    expect(loaded.data.metadata).toMatchObject({ region: "localhost" });

    // Default provider on POST /api/v1/traces is "sdk" when metadata.provider is unset.
    const traceRow = getDb()
      .prepare(`SELECT provider FROM hx_traces WHERE id = ?`)
      .get(body1.traceId) as { provider: string | null };
    expect(traceRow.provider).toBe("sdk");
  });

  it("isolates external trace ids between projects and rolls back invalid spans atomically", () => {
    const now = new Date().toISOString();
    ingestTrace({
      projectId,
      externalTraceId: "shared_ext_1",
      name: "agent-a",
      status: "ok",
      startedAt: now,
      endedAt: now,
      spans: [],
    });
    ingestTrace({
      projectId: otherProjectId,
      externalTraceId: "shared_ext_1",
      name: "agent-b",
      status: "ok",
      startedAt: now,
      endedAt: now,
      spans: [],
    });

    const rows = getDb()
      .prepare(`SELECT project_id FROM hx_traces WHERE external_trace_id = ?`)
      .all("shared_ext_1") as { project_id: string }[];
    expect(rows).toHaveLength(2);

    // Second span violates ended_at >= started_at: entire transaction must roll back.
    expect(() =>
      ingestTrace({
        projectId,
        externalTraceId: "atomic_rollback_1",
        name: "atomic-agent",
        status: "ok",
        startedAt: new Date(Date.now() - 1000).toISOString(),
        endedAt: now,
        metadata: redactRecord({ ok: true }),
        spans: [
          {
            externalSpanId: "spn_ok",
            name: "llm.ok",
            kind: "llm",
            status: "ok",
            startedAt: new Date(Date.now() - 900).toISOString(),
          },
          {
            externalSpanId: "spn_bad",
            name: "tool.bad",
            kind: "tool",
            status: "ok",
            startedAt: now,
            endedAt: new Date(Date.now() - 5000).toISOString(),
          },
        ],
      }),
    ).toThrow();

    const rolledBack = getDb()
      .prepare(`SELECT id FROM hx_traces WHERE external_trace_id = ?`)
      .all("atomic_rollback_1");
    expect(rolledBack).toHaveLength(0);
  });

  it("accepts OTLP JSON via POST /api/v1/otlp/v1/traces and reports partialSuccess accurately", async () => {
    const startNano = String((Date.now() - 2000) * 1_000_000);
    const endNano = String((Date.now() - 500) * 1_000_000);

    const req = new NextRequest("http://localhost:3000/api/v1/otlp/v1/traces", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        resourceSpans: [
          {
            resource: {
              attributes: [
                { key: "service.name", value: { stringValue: "claude-code" } },
              ],
            },
            scopeSpans: [
              {
                spans: [
                  {
                    traceId: "abcd1234abcd1234abcd1234abcd1234",
                    spanId: "1234567890abcdef",
                    name: "llm.completion",
                    startTimeUnixNano: startNano,
                    endTimeUnixNano: endNano,
                    attributes: [
                      {
                        key: "gen_ai.request.model",
                        value: { stringValue: "claude-sonnet" },
                      },
                      {
                        key: "gen_ai.usage.input_tokens",
                        value: { intValue: "500" },
                      },
                    ],
                  },
                ],
              },
            ],
          },
        ],
      }),
    });

    const res = await postOtlp(req);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.tracesAccepted).toBe(1);
    expect(body.spansAccepted).toBe(1);
    expect(body.partialSuccess).toEqual({});
  });

  it("exposes /api/health, /api/settings, /api/settings/prune, and /api/projects/[projectId]", async () => {
    // Health
    const healthRes = await getHealth();
    expect(healthRes.status).toBe(200);
    const health = await healthRes.json();
    expect(health.status).toBe("ok");
    expect(health.storage).toBe("sqlite");

    // Settings GET & PATCH
    const settingsRes1 = await getSettings();
    expect(settingsRes1.status).toBe(200);
    const s1 = await settingsRes1.json();
    expect(s1.settings.dailyBudgetUsd).toBe(5);
    expect(s1.authRequired).toBe(false);

    const patchRes = await patchSettings(
      new NextRequest("http://localhost:3000/api/settings", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ dailyBudgetUsd: 25, retentionDays: 7 }),
      }),
    );
    expect(patchRes.status).toBe(200);
    const patched = await patchRes.json();
    expect(patched.settings.dailyBudgetUsd).toBe(25);
    expect(patched.settings.retentionDays).toBe(7);

    // Prune old trace
    const oldStart = new Date(Date.now() - 20 * 86_400_000).toISOString();
    ingestTrace({
      projectId,
      externalTraceId: "old_prune_me",
      name: "old",
      status: "ok",
      startedAt: oldStart,
      endedAt: oldStart,
      spans: [],
    });
    const pruneRes = await postPrune(
      new NextRequest("http://localhost:3000/api/settings/prune", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ retentionDays: 7 }),
      }),
    );
    expect(pruneRes.status).toBe(200);
    const pruned = await pruneRes.json();
    expect(pruned.deletedTraces).toBe(1);

    // Rename & delete project
    const renameRes = await patchProject(
      new NextRequest(`http://localhost:3000/api/projects/${otherProjectId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: "Renamed Agent", description: "Updated" }),
      }),
      { params: Promise.resolve({ projectId: otherProjectId }) },
    );
    expect(renameRes.status).toBe(200);
    const renamed = await renameRes.json();
    expect(renamed.project.name).toBe("Renamed Agent");

    const delRes = await deleteProjectRoute(
      new NextRequest(`http://localhost:3000/api/projects/${otherProjectId}`, {
        method: "DELETE",
      }),
      { params: Promise.resolve({ projectId: otherProjectId }) },
    );
    expect(delRes.status).toBe(200);
    const deleted = await delRes.json();
    expect(deleted.deleted).toBe(true);
  });

  it("blocks POST /api/auth/signup with 403 and hides /api/health internals when HEXTRAIL_PASSWORD is set", async () => {
    process.env.HEXTRAIL_PASSWORD = "correct-horse-battery-staple";

    const signupRes = await postSignup(
      new NextRequest("http://localhost:3000/api/auth/signup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: "attacker@example.test",
          password: "password1234",
        }),
      }),
    );
    expect(signupRes.status).toBe(403);
    const signupBody = await signupRes.json();
    expect(signupBody.error.code).toBe("signup_disabled");

    // Unauthenticated health probe must omit dbPath and counts
    const healthRes = await getHealth();
    expect(healthRes.status).toBe(200);
    const healthBody = await healthRes.json();
    expect(healthBody).toEqual({ status: "ok", storage: "sqlite" });
    expect(healthBody.dbPath).toBeUndefined();
    expect(healthBody.traceCount).toBeUndefined();

    // Also blocks signup under HEXTRAIL_AUTH_MODE=required unless HEXTRAIL_ALLOW_SIGNUP=true
    delete process.env.HEXTRAIL_PASSWORD;
    process.env.HEXTRAIL_AUTH_MODE = "required";
    const blockedReq = await postSignup(
      new NextRequest("http://localhost:3000/api/auth/signup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: "blocked@example.test",
          password: "password1234",
        }),
      }),
    );
    expect(blockedReq.status).toBe(403);
  });

  it("defaults provider to otlp on POST /api/v1/otlp/v1/traces when metadata.provider is unset", async () => {
    const startNano = String((Date.now() - 2000) * 1_000_000);
    const endNano = String((Date.now() - 500) * 1_000_000);

    const req = new NextRequest("http://localhost:3000/api/v1/otlp/v1/traces", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        resourceSpans: [
          {
            resource: { attributes: [] },
            scopeSpans: [
              {
                spans: [
                  {
                    traceId: "99991234999912349999123499991234",
                    spanId: "abcdef1234567890",
                    name: "agent.step",
                    startTimeUnixNano: startNano,
                    endTimeUnixNano: endNano,
                    attributes: [],
                  },
                ],
              },
            ],
          },
        ],
      }),
    });

    const res = await postOtlp(req);
    expect(res.status).toBe(200);
    const row = getDb()
      .prepare(`SELECT provider FROM hx_traces WHERE external_trace_id = ?`)
      .get("otlp_99991234999912349999123499991234") as { provider: string | null } | undefined;
    expect(row?.provider).toBe("otlp");
  });
});
