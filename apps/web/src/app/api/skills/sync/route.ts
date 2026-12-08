import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";

import { getSession } from "@/lib/auth/session";
import {
  SYNC_TARGET_PROVIDERS,
  syncSkillToProvider,
} from "@/lib/skills/sync";

const syncSchema = z.object({
  skillId: z.string().trim().min(1).max(120),
  sourceProvider: z.enum([
    "claude",
    "codex",
    "antigravity",
    "agents",
    "cursor",
    "workspace",
  ]),
  targetProvider: z.enum(SYNC_TARGET_PROVIDERS as [string, ...string[]]),
});

export async function POST(request: NextRequest) {
  const session = await getSession();
  if (!session) {
    return NextResponse.json(
      { error: { code: "unauthorized", message: "Sign in to sync skills." } },
      { status: 401 },
    );
  }

  let raw: unknown;
  try {
    raw = await request.json();
  } catch {
    return NextResponse.json(
      { error: { code: "invalid_json", message: "Request body must be JSON." } },
      { status: 400 },
    );
  }

  const parsed = syncSchema.safeParse(raw);
  if (!parsed.success) {
    return NextResponse.json(
      { error: { code: "invalid_payload", message: "Invalid skill sync request." } },
      { status: 400 },
    );
  }

  const result = syncSkillToProvider({
    skillId: parsed.data.skillId,
    sourceProvider: parsed.data.sourceProvider,
    targetProvider: parsed.data.targetProvider as (typeof SYNC_TARGET_PROVIDERS)[number],
  });

  if (!result.ok) {
    const status =
      result.code === "not_found"
        ? 404
        : result.code === "already_exists"
          ? 409
          : result.code === "invalid_target"
            ? 400
            : 500;
    return NextResponse.json(
      { error: { code: result.code, message: result.message } },
      { status },
    );
  }

  return NextResponse.json(
    { synced: true, skillId: result.skillId, targetPath: result.targetPath },
    { status: 201 },
  );
}
