import { randomBytes } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";

import { getSession } from "@/lib/auth/session";
import { ingestTrace } from "@/lib/db";
import { createProject, listProjects } from "@/lib/queries/traces";

/**
 * One-click demo trace generator for local exploration.
 *
 * Ensures the signed-in user has at least one project (creating "Demo Agent"
 * if needed) and inserts 6 realistic multi-span AI-agent traces spread across
 * the recent window so every dashboard chart populates immediately.
 */
export async function POST(request: NextRequest) {
  const session = await getSession();
  if (!session) {
    return NextResponse.json(
      { error: { code: "unauthorized", message: "Sign in to seed demo traces." } },
      { status: 401 },
    );
  }

  let requestedProjectId: string | null = null;
  try {
    const body = (await request.json().catch(() => null)) as { projectId?: unknown } | null;
    if (typeof body?.projectId === "string" && body.projectId.trim()) {
      requestedProjectId = body.projectId.trim();
    }
  } catch {
    // Empty body is valid.
  }

  const projectsResult = await listProjects(session.user);
  if (!projectsResult.ok) {
    return NextResponse.json(
      { error: { code: "internal_error", message: "Could not load projects." } },
      { status: 500 },
    );
  }

  let project = requestedProjectId
    ? projectsResult.data.find((p) => p.id === requestedProjectId) ?? null
    : projectsResult.data[0] ?? null;

  if (!project) {
    const created = await createProject(session.user, {
      name: "Demo Agent",
      description: "Local starter project created for sample AI agent traces.",
    });
    if (!created.ok) {
      return NextResponse.json(
        { error: { code: "internal_error", message: "Could not create starter project." } },
        { status: 500 },
      );
    }
    project = created.data;
  }

  const suffix = randomBytes(4).toString("hex");
  const now = Date.now();
  const iso = (offsetMs: number) => new Date(now + offsetMs).toISOString();

  const samples = [
    {
      externalTraceId: `trc_support_${suffix}`,
      name: "support-assistant",
      status: "ok",
      startedAt: iso(-1_400_000),
      endedAt: iso(-1_397_850),
      environment: "local",
      provider: "openai",
      metadata: { channel: "web-chat", tier: "pro", provider: "openai" },
      spans: [
        {
          externalSpanId: "spn_root",
          parentExternalSpanId: null,
          name: "agent.handle_ticket",
          kind: "agent",
          status: "ok",
          startedAt: iso(-1_400_000),
          endedAt: iso(-1_397_850),
          attributes: { ticketId: "T-4821" },
        },
        {
          externalSpanId: "spn_kb",
          parentExternalSpanId: "spn_root",
          name: "retriever.knowledge_base",
          kind: "retriever",
          status: "ok",
          startedAt: iso(-1_399_920),
          endedAt: iso(-1_399_610),
          attributes: { topK: 4, hits: 3 },
        },
        {
          externalSpanId: "spn_llm",
          parentExternalSpanId: "spn_root",
          name: "llm.draft_reply",
          kind: "llm",
          status: "ok",
          startedAt: iso(-1_399_590),
          endedAt: iso(-1_398_120),
          attributes: { model: "gpt-4o-mini", inputTokens: 612, outputTokens: 184 },
        },
        {
          externalSpanId: "spn_tool",
          parentExternalSpanId: "spn_root",
          name: "tool.post_reply",
          kind: "tool",
          status: "ok",
          startedAt: iso(-1_398_100),
          endedAt: iso(-1_397_880),
          attributes: { httpStatus: 200 },
        },
      ],
    },
    {
      externalTraceId: `trc_checkout_${suffix}`,
      name: "checkout-agent",
      status: "error",
      startedAt: iso(-980_000),
      endedAt: iso(-976_400),
      environment: "local",
      provider: "claude",
      metadata: { cartItems: 2, currency: "USD", provider: "claude" },
      spans: [
        {
          externalSpanId: "spn_root",
          parentExternalSpanId: null,
          name: "agent.process_checkout",
          kind: "agent",
          status: "error",
          startedAt: iso(-980_000),
          endedAt: iso(-976_400),
          attributes: { attempt: 1 },
        },
        {
          externalSpanId: "spn_plan",
          parentExternalSpanId: "spn_root",
          name: "llm.select_shipping",
          kind: "llm",
          status: "ok",
          startedAt: iso(-979_900),
          endedAt: iso(-978_800),
          attributes: { model: "claude-3-5-sonnet", inputTokens: 420, outputTokens: 96 },
        },
        {
          externalSpanId: "spn_pay",
          parentExternalSpanId: "spn_root",
          name: "tool.charge_card",
          kind: "tool",
          status: "error",
          startedAt: iso(-978_750),
          endedAt: iso(-976_420),
          attributes: { provider: "stripe-sandbox", timeoutMs: 2300 },
          error: {
            name: "TimeoutError",
            message: "Upstream payment gateway timed out after 2300ms",
          },
        },
      ],
    },
    {
      externalTraceId: `trc_review_${suffix}`,
      name: "pr-code-reviewer",
      status: "ok",
      startedAt: iso(-640_000),
      endedAt: iso(-637_900),
      environment: "local",
      provider: "antigravity",
      metadata: { repo: "hextrail", prNumber: 42, provider: "antigravity" },
      spans: [
        {
          externalSpanId: "spn_diff",
          parentExternalSpanId: null,
          name: "tool.fetch_git_diff",
          kind: "tool",
          status: "ok",
          startedAt: iso(-640_000),
          endedAt: iso(-639_700),
          attributes: { filesChanged: 5, linesAdded: 128 },
        },
        {
          externalSpanId: "spn_llm",
          parentExternalSpanId: null,
          name: "llm.review_changes",
          kind: "llm",
          status: "ok",
          startedAt: iso(-639_680),
          endedAt: iso(-637_920),
          attributes: { model: "gemini-2.5-flash", inputTokens: 1840, outputTokens: 310 },
        },
      ],
    },
    {
      externalTraceId: `trc_sql_${suffix}`,
      name: "sql-analyst",
      status: "ok",
      startedAt: iso(-360_000),
      endedAt: iso(-358_720),
      environment: "local",
      provider: "codex",
      metadata: { dialect: "sqlite", provider: "codex" },
      spans: [
        {
          externalSpanId: "spn_chain",
          parentExternalSpanId: null,
          name: "chain.nl_to_sql",
          kind: "chain",
          status: "ok",
          startedAt: iso(-360_000),
          endedAt: iso(-358_720),
          attributes: { tablesInspected: 4 },
        },
        {
          externalSpanId: "spn_llm",
          parentExternalSpanId: "spn_chain",
          name: "llm.generate_query",
          kind: "llm",
          status: "ok",
          startedAt: iso(-359_950),
          endedAt: iso(-359_020),
          attributes: { model: "gpt-4o", inputTokens: 510, outputTokens: 88 },
        },
        {
          externalSpanId: "spn_exec",
          parentExternalSpanId: "spn_chain",
          name: "tool.execute_readonly_sql",
          kind: "tool",
          status: "ok",
          startedAt: iso(-359_000),
          endedAt: iso(-358_740),
          attributes: { rowsReturned: 18 },
        },
      ],
    },
    {
      externalTraceId: `trc_rag_${suffix}`,
      name: "rag-summarizer",
      status: "error",
      startedAt: iso(-140_000),
      endedAt: iso(-138_200),
      environment: "local",
      provider: "openai",
      metadata: { corpus: "engineering-rfc", provider: "openai" },
      spans: [
        {
          externalSpanId: "spn_vec",
          parentExternalSpanId: null,
          name: "retriever.vector_search",
          kind: "retriever",
          status: "ok",
          startedAt: iso(-140_000),
          endedAt: iso(-139_540),
          attributes: { topK: 8, matches: 8 },
        },
        {
          externalSpanId: "spn_llm",
          parentExternalSpanId: null,
          name: "llm.summarize_chunks",
          kind: "llm",
          status: "error",
          startedAt: iso(-139_510),
          endedAt: iso(-138_210),
          attributes: { model: "gpt-4o-mini", maxTokens: 512 },
          error: {
            name: "ContextLengthExceededError",
            message: "Prompt exceeded context window (132,410 > 128,000 tokens)",
          },
        },
      ],
    },
    {
      externalTraceId: `trc_research_${suffix}`,
      name: "research-planner",
      status: "running",
      startedAt: iso(-12_000),
      endedAt: null,
      environment: "local",
      provider: "openai",
      metadata: { topic: "local-first-observability", provider: "openai" },
      spans: [
        {
          externalSpanId: "spn_search",
          parentExternalSpanId: null,
          name: "retriever.web_search",
          kind: "retriever",
          status: "ok",
          startedAt: iso(-11_900),
          endedAt: iso(-9_600),
          attributes: { results: 8 },
        },
        {
          externalSpanId: "spn_synth",
          parentExternalSpanId: null,
          name: "llm.synthesize_report",
          kind: "llm",
          status: "running",
          startedAt: iso(-9_550),
          endedAt: null,
          attributes: { model: "gpt-4o" },
        },
      ],
    },
  ];

  let createdCount = 0;

  for (const s of samples) {
    try {
      const res = ingestTrace({
        projectId: project.id,
        externalTraceId: s.externalTraceId,
        name: s.name,
        status: s.status,
        startedAt: s.startedAt,
        endedAt: s.endedAt,
        environment: s.environment,
        provider: s.provider,
        metadata: s.metadata,
        spans: s.spans,
      });
      if (res.inserted) createdCount += 1;
    } catch {
      // Skip any failed sample row.
    }
  }

  return NextResponse.json(
    { created: createdCount, projectId: project.id, projectName: project.name },
    { status: 201 },
  );
}
