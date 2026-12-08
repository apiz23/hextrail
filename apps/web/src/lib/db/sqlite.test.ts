import { describe, expect, it } from "vitest";
import { createHash } from "node:crypto";

import { createSqliteClient } from "./sqlite";

describe("local SQLite adapter (:memory:)", () => {
  it("supports user, session, project, key, atomic trace ingest, and rate limiting", async () => {
    const db = createSqliteClient(":memory:");

    // 1. User creation + duplicate email detection (23505)
    const userRes = await db
      .from("hx_users")
      .insert({
        email: "local@hextrail.dev",
        password_hash: "$2b$12$" + "a".repeat(53),
        display_name: "Local Dev",
      })
      .select("id, email, display_name")
      .single<{ id: string; email: string; display_name: string }>();

    expect(userRes.error).toBeNull();
    expect(userRes.data?.email).toBe("local@hextrail.dev");
    const userId = userRes.data!.id;

    const dupUser = await db
      .from("hx_users")
      .insert({
        email: "LOCAL@HEXTRAIL.DEV",
        password_hash: "$2b$12$" + "a".repeat(53),
      })
      .select("id")
      .single();
    expect(dupUser.error?.code).toBe("23505");

    // 2. Session creation + join lookup
    const tokenHash = createHash("sha256").update("tok_secret").digest("hex");
    await db.from("hx_sessions").insert({
      user_id: userId,
      token_hash: tokenHash,
      expires_at: new Date(Date.now() + 60_000).toISOString(),
    });

    const sessionRes = await db
      .from("hx_sessions")
      .select("id, expires_at, revoked_at, hx_users(id, email, display_name)")
      .eq("token_hash", tokenHash)
      .maybeSingle<{ hx_users: { id: string; email: string } | null }>();

    expect(sessionRes.data?.hx_users?.id).toBe(userId);

    // 3. Project creation
    const projRes = await db
      .from("hx_projects")
      .insert({
        owner_id: userId,
        name: "Local Agent",
        description: "Test project",
      })
      .select("id, name")
      .single<{ id: string; name: string }>();

    expect(projRes.error).toBeNull();
    const projectId = projRes.data!.id;

    // 4. Atomic trace + spans ingestion & idempotency
    const startedAt = new Date(Date.now() - 2000).toISOString();
    const endedAt = new Date(Date.now() - 500).toISOString();
    const ingestArgs = {
      p_project_id: projectId,
      p_external_trace_id: "trc_sqlite_1",
      p_name: "support-agent",
      p_status: "ok",
      p_started_at: startedAt,
      p_ended_at: endedAt,
      p_environment: "local",
      p_metadata: { region: "localhost" },
      p_spans: [
        {
          externalSpanId: "spn_1",
          parentExternalSpanId: null,
          name: "llm.plan",
          kind: "llm",
          status: "ok",
          startedAt,
          endedAt,
          attributes: { model: "gpt-4o-mini" },
        },
      ],
    };

    const first = await db.rpc("hx_ingest_trace", ingestArgs);
    expect(first.error).toBeNull();
    const firstRow = (first.data as { trace_id: string; inserted: boolean }[])[0];
    expect(firstRow.inserted).toBe(true);

    const second = await db.rpc("hx_ingest_trace", ingestArgs);
    const secondRow = (second.data as { trace_id: string; inserted: boolean }[])[0];
    expect(secondRow.inserted).toBe(false);
    expect(secondRow.trace_id).toBe(firstRow.trace_id);

    // 5. Trace list with nested project name & span count
    const listRes = await db
      .from("hx_traces")
      .select(
        "id, project_id, external_trace_id, name, status, started_at, ended_at, environment, hx_projects(name), hx_spans(count)",
      )
      .in("project_id", [projectId])
      .order("started_at", { ascending: false });

    expect(listRes.error).toBeNull();
    expect(listRes.data).toHaveLength(1);
    const row = listRes.data![0] as {
      hx_projects: { name: string };
      hx_spans: { count: number }[];
    };
    expect(row.hx_projects.name).toBe("Local Agent");
    expect(row.hx_spans[0].count).toBe(1);

    // 6. Rate limiter
    const r1 = await db.rpc("hx_rate_limit_consume", {
      p_key: "test:k1",
      p_limit: 2,
      p_window_seconds: 60,
    });
    const r2 = await db.rpc("hx_rate_limit_consume", {
      p_key: "test:k1",
      p_limit: 2,
      p_window_seconds: 60,
    });
    const r3 = await db.rpc("hx_rate_limit_consume", {
      p_key: "test:k1",
      p_limit: 2,
      p_window_seconds: 60,
    });
    expect((r1.data as { allowed: boolean }[])[0].allowed).toBe(true);
    expect((r2.data as { allowed: boolean }[])[0].allowed).toBe(true);
    expect((r3.data as { allowed: boolean }[])[0].allowed).toBe(false);
  });
});
