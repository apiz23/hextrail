import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";

import { getSession } from "@/lib/auth/session";
import { createSkillInProviders } from "@/lib/skills/create";
import {
  MAX_EXTRA_FILES,
  MAX_SKILL_SLUG_LENGTH,
} from "@/lib/skills/format";
import {
  SYNC_TARGET_PROVIDERS,
  type SyncTargetProvider,
} from "@/lib/skills/sync";

const targetProviderEnum = z.enum(
  SYNC_TARGET_PROVIDERS as unknown as [
    SyncTargetProvider,
    ...SyncTargetProvider[],
  ],
);

const extraFileSchema = z.object({
  relativePath: z.string(),
  content: z.string(),
});

const createPayloadSchema = z.object({
  slug: z.string().min(1).max(MAX_SKILL_SLUG_LENGTH),
  content: z.string(),
  extraFiles: z.array(extraFileSchema).max(MAX_EXTRA_FILES).optional(),
  targetProviders: z.array(targetProviderEnum).min(1),
  overwrite: z.boolean().optional(),
});

export async function POST(request: NextRequest) {
  const session = await getSession();
  if (!session) {
    return NextResponse.json(
      { error: { code: "unauthorized", message: "Sign in to create skills." } },
      { status: 401 },
    );
  }

  const contentType = request.headers.get("content-type")?.toLowerCase() ?? "";
  if (!contentType.startsWith("application/json")) {
    return NextResponse.json(
      {
        error: {
          code: "unsupported_media_type",
          message: "Content-Type must be application/json.",
        },
      },
      { status: 415 },
    );
  }

  const fetchSite = request.headers.get("sec-fetch-site")?.toLowerCase();
  if (fetchSite && fetchSite !== "same-origin" && fetchSite !== "none") {
    return NextResponse.json(
      {
        error: {
          code: "forbidden_origin",
          message: "Cross-site skill creation requests are not allowed.",
        },
      },
      { status: 403 },
    );
  }

  const origin = request.headers.get("origin");
  if (origin && origin !== request.nextUrl.origin) {
    return NextResponse.json(
      {
        error: {
          code: "forbidden_origin",
          message: "Cross-origin skill creation requests are not allowed.",
        },
      },
      { status: 403 },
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

  const parsed = createPayloadSchema.safeParse(raw);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: {
          code: "invalid_payload",
          message:
            parsed.error.issues[0]?.message ?? "Invalid skill creation request.",
        },
      },
      { status: 400 },
    );
  }

  const result = createSkillInProviders({
    slug: parsed.data.slug,
    content: parsed.data.content,
    extraFiles: parsed.data.extraFiles,
    targetProviders: parsed.data.targetProviders,
    overwrite: parsed.data.overwrite ?? false,
  });

  if (!result.ok) {
    return NextResponse.json(
      { error: { code: result.code, message: result.message } },
      { status: 400 },
    );
  }

  if (
    result.created.length === 0 &&
    result.skipped.length > 0 &&
    result.errors.length === 0
  ) {
    return NextResponse.json(
      {
        error: {
          code: "already_exists",
          message:
            result.skipped[0]?.message ??
            `Skill "${result.slug}" already exists in all target providers.`,
        },
        skipped: result.skipped,
        errors: result.errors,
      },
      { status: 409 },
    );
  }

  if (result.created.length === 0 && result.errors.length > 0) {
    const allInvalidTarget = result.errors.every(
      (entry) => entry.code === "invalid_target",
    );
    const primaryError = result.errors[0];
    const message =
      result.errors.length === 1
        ? primaryError.message
        : result.errors
            .map((entry) => `${entry.provider}: ${entry.message}`)
            .join("; ");

    return NextResponse.json(
      {
        error: {
          code: allInvalidTarget ? "invalid_target" : primaryError.code,
          message,
        },
        skipped: result.skipped,
        errors: result.errors,
      },
      { status: allInvalidTarget ? 400 : 500 },
    );
  }

  return NextResponse.json(
    {
      ok: true,
      skillId: result.skillId,
      slug: result.slug,
      created: result.created,
      skipped: result.skipped,
      errors: result.errors,
      estimatedTokens: result.estimatedTokens,
      frontmatterIssues: result.frontmatterIssues,
    },
    { status: 201 },
  );
}
