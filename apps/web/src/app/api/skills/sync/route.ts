import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";

import { getSession } from "@/lib/auth/session";
import { ALL_PROVIDER_IDS } from "@/lib/skills/discover";
import {
  SYNC_TARGET_PROVIDERS,
  bulkSyncMissingSkills,
  syncSkillToProvider,
  type SyncTargetProvider,
} from "@/lib/skills/sync";

const providerEnum = z.enum(ALL_PROVIDER_IDS);
const targetProviderEnum = z.enum(
  SYNC_TARGET_PROVIDERS as unknown as [SyncTargetProvider, ...SyncTargetProvider[]],
);

const singleSyncSchema = z.object({
  mode: z.literal("single").optional(),
  skillId: z.string().trim().min(1).max(120),
  sourceProvider: providerEnum,
  targetProvider: targetProviderEnum,
  overwrite: z.boolean().optional(),
});

const bulkSyncSchema = z.object({
  mode: z.literal("bulk"),
  targetProvider: targetProviderEnum,
  sourcePriority: z.array(providerEnum).optional(),
});

const syncPayloadSchema = z.union([bulkSyncSchema, singleSyncSchema]);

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

  const parsed = syncPayloadSchema.safeParse(raw);
  if (!parsed.success) {
    return NextResponse.json(
      { error: { code: "invalid_payload", message: "Invalid skill sync request." } },
      { status: 400 },
    );
  }

  if (parsed.data.mode === "bulk") {
    const bulkResult = bulkSyncMissingSkills({
      targetProvider: parsed.data.targetProvider,
      sourcePriority: parsed.data.sourcePriority,
    });
    return NextResponse.json(
      {
        mode: "bulk",
        targetProvider: parsed.data.targetProvider,
        ...bulkResult,
      },
      { status: 200 },
    );
  }

  const result = syncSkillToProvider({
    skillId: parsed.data.skillId,
    sourceProvider: parsed.data.sourceProvider,
    targetProvider: parsed.data.targetProvider,
    overwrite: parsed.data.overwrite ?? false,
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
