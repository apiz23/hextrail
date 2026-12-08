import { NextResponse, type NextRequest } from "next/server";

import { getSession } from "@/lib/auth/session";
import { redactRecord } from "@/lib/ingestion/redact";
import { createProject, listProjects } from "@/lib/queries/traces";
import { getServiceClient } from "@/lib/supabase/service";
import {
  scanLocalAgentSessions,
  type SyncProvider,
} from "@/lib/sync/local-sessions";

interface IngestRow {
  trace_id: string;
  inserted: boolean;
}

/**
 * Imports recent local Claude Code, Codex, and Antigravity sessions into the
 * signed-in user's workspace. Idempotent — re-running only adds new sessions.
 */
export async function POST(request: NextRequest) {
  const session = await getSession();
  if (!session) {
    return NextResponse.json(
      { error: { code: "unauthorized", message: "Sign in to sync local sessions." } },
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
    : projectsResult.data.find((p) => p.name === "Local AI Agents") ??
      projectsResult.data[0] ??
      null;

  if (!project) {
    const created = await createProject(session.user, {
      name: "Local AI Agents",
      description: "Synced local sessions from Claude Code, Codex, and Antigravity.",
    });
    if (!created.ok) {
      return NextResponse.json(
        { error: { code: "internal_error", message: "Could not create project." } },
        { status: 500 },
      );
    }
    project = created.data;
  }

  const discovered = scanLocalAgentSessions();
  const supabase = getServiceClient();

  let imported = 0;
  let skipped = 0;
  const byProvider: Record<SyncProvider, { imported: number; skipped: number }> = {
    claude: { imported: 0, skipped: 0 },
    codex: { imported: 0, skipped: 0 },
    antigravity: { imported: 0, skipped: 0 },
  };

  for (const { provider, envelope } of discovered) {
    const { trace, spans } = envelope;
    const { data, error } = await supabase.rpc("hx_ingest_trace", {
      p_project_id: project.id,
      p_external_trace_id: trace.traceId,
      p_name: trace.name,
      p_status: trace.status,
      p_started_at: trace.startedAt,
      p_ended_at: trace.endedAt ?? null,
      p_environment: trace.environment ?? "local",
      p_metadata: redactRecord(trace.metadata ?? {}),
      p_spans: spans.map((span) => ({
        externalSpanId: span.spanId,
        parentExternalSpanId: span.parentSpanId ?? null,
        name: span.name,
        kind: span.kind,
        status: span.status,
        startedAt: span.startedAt,
        endedAt: span.endedAt ?? null,
        attributes: redactRecord(span.attributes ?? {}),
        ...(span.error ? { error: redactRecord(span.error) } : {}),
      })),
    });

    if (error) continue;
    const row = (data as IngestRow[] | null)?.[0];
    if (row?.inserted) {
      imported += 1;
      byProvider[provider].imported += 1;
    } else {
      skipped += 1;
      byProvider[provider].skipped += 1;
    }
  }

  return NextResponse.json({
    imported,
    skipped,
    scanned: discovered.length,
    byProvider,
    projectId: project.id,
    projectName: project.name,
  });
}
