import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";

import { getSession } from "@/lib/auth/session";
import { ALL_PROVIDER_IDS } from "@/lib/skills/discover";
import { removeSkillFromProvider } from "@/lib/skills/sync";

const removeSchema = z.object({
  skillId: z.string().trim().min(1).max(120),
  provider: z.enum(ALL_PROVIDER_IDS),
});

export async function DELETE(request: NextRequest) {
  const session = await getSession();
  if (!session) {
    return NextResponse.json(
      { error: { code: "unauthorized", message: "Sign in to remove skills." } },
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

  const parsed = removeSchema.safeParse(raw);
  if (!parsed.success) {
    return NextResponse.json(
      { error: { code: "invalid_payload", message: "Invalid skill removal request." } },
      { status: 400 },
    );
  }

  const result = removeSkillFromProvider({
    skillId: parsed.data.skillId,
    provider: parsed.data.provider,
  });

  if (!result.ok) {
    const status =
      result.code === "not_found"
        ? 404
        : result.code === "invalid_target"
          ? 400
          : 500;
    return NextResponse.json(
      { error: { code: result.code, message: result.message } },
      { status },
    );
  }

  return NextResponse.json(
    {
      removed: true,
      skillId: result.skillId,
      removedPath: result.removedPath,
    },
    { status: 200 },
  );
}
