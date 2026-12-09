import { NextResponse, type NextRequest } from "next/server";

import { getSession } from "@/lib/auth/session";
import { syncLocalSessionsForUser } from "@/lib/sync/background-sync";

/**
 * Imports recent local Claude Code, Codex, Antigravity, and Gemini CLI
 * sessions into the workspace. Uses incremental file mtime watermarks unless
 * `{ force: true }` is passed, and atomic UPSERT (`allowUpdate: true`) so
 * active coding sessions always reflect up-to-date tokens, cache hits, skills,
 * and spans.
 */
export async function POST(request: NextRequest) {
  const session = await getSession();
  if (!session) {
    return NextResponse.json(
      {
        error: {
          code: "unauthorized",
          message: "Sign in to sync local sessions.",
        },
      },
      { status: 401 },
    );
  }

  let projectId: string | null = null;
  let force = false;
  try {
    const body = (await request.json().catch(() => null)) as {
      projectId?: unknown;
      force?: unknown;
    } | null;
    if (typeof body?.projectId === "string" && body.projectId.trim()) {
      projectId = body.projectId.trim();
    }
    if (body?.force === true) {
      force = true;
    }
  } catch {
    // Empty body is valid.
  }

  try {
    const result = await syncLocalSessionsForUser(session.user, {
      projectId,
      force,
    });
    return NextResponse.json(result, {
      headers: { "Cache-Control": "no-store" },
    });
  } catch {
    return NextResponse.json(
      {
        error: {
          code: "internal_error",
          message: "Could not sync local sessions.",
        },
      },
      { status: 500 },
    );
  }
}
