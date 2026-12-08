import { NextResponse, type NextRequest } from "next/server";

import { getSession } from "@/lib/auth/session";
import { clearProjectTraces } from "@/lib/queries/traces";

export async function POST(request: NextRequest) {
  const session = await getSession();
  if (!session) {
    return NextResponse.json(
      { error: { code: "unauthorized", message: "Sign in to clear traces." } },
      { status: 401 },
    );
  }

  let projectId: string | null = null;
  try {
    const body = (await request.json().catch(() => null)) as { projectId?: unknown } | null;
    if (typeof body?.projectId === "string" && body.projectId.trim()) {
      projectId = body.projectId.trim();
    }
  } catch {
    // Empty body clears all owned projects.
  }

  const result = await clearProjectTraces(session.user, projectId);
  if (!result.ok) {
    const status =
      result.error.kind === "not_found"
        ? 404
        : result.error.kind === "unauthorized"
          ? 401
          : 500;
    return NextResponse.json(
      { error: { code: result.error.kind, message: result.error.message } },
      { status },
    );
  }

  return NextResponse.json({ cleared: true });
}
