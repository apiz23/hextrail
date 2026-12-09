import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";

import { getSession } from "@/lib/auth/session";
import {
  ALL_PROVIDER_IDS,
  diffSkillContents,
  readSkillContent,
} from "@/lib/skills/discover";

const providerEnum = z.enum(ALL_PROVIDER_IDS);

const contentQuerySchema = z.object({
  skillId: z.string().trim().min(1).max(120),
  provider: providerEnum,
  compareProvider: providerEnum.optional(),
});

export async function GET(request: NextRequest) {
  const session = await getSession();
  if (!session) {
    return NextResponse.json(
      { error: { code: "unauthorized", message: "Sign in to inspect local skills." } },
      { status: 401 },
    );
  }

  const { searchParams } = request.nextUrl;
  const parsed = contentQuerySchema.safeParse({
    skillId: searchParams.get("skillId") ?? "",
    provider: searchParams.get("provider") ?? "",
    compareProvider: searchParams.get("compareProvider") || undefined,
  });

  if (!parsed.success) {
    return NextResponse.json(
      { error: { code: "invalid_query", message: "Invalid skill content query parameters." } },
      { status: 400 },
    );
  }

  const { skillId, provider, compareProvider } = parsed.data;
  const primary = readSkillContent(skillId, provider);
  if (!primary.ok) {
    return NextResponse.json(
      { error: { code: primary.code, message: primary.message } },
      { status: primary.code === "not_found" ? 404 : 500 },
    );
  }

  let compareContent: string | undefined;
  let compareHash: string | undefined;
  let compareUpdatedAt: string | undefined;
  let compareEstimatedTokens: number | undefined;
  let diff: ReturnType<typeof diffSkillContents> | undefined;

  if (compareProvider && compareProvider !== provider) {
    const secondary = readSkillContent(skillId, compareProvider);
    if (!secondary.ok) {
      return NextResponse.json(
        { error: { code: secondary.code, message: secondary.message } },
        { status: secondary.code === "not_found" ? 404 : 500 },
      );
    }
    compareContent = secondary.content;
    compareHash = secondary.hash;
    compareUpdatedAt = secondary.updatedAt;
    compareEstimatedTokens = secondary.estimatedTokens;
    diff = diffSkillContents(primary.content, secondary.content);
  }

  return NextResponse.json(
    {
      skillId: primary.skillId,
      provider: primary.provider,
      content: primary.content,
      hash: primary.hash,
      sizeBytes: primary.sizeBytes,
      updatedAt: primary.updatedAt,
      estimatedTokens: primary.estimatedTokens,
      frontmatterIssues: primary.frontmatterIssues,
      ...(compareContent !== undefined
        ? {
            compareProvider,
            compareContent,
            compareHash,
            compareUpdatedAt,
            compareEstimatedTokens,
            diff,
          }
        : {}),
    },
    { headers: { "Cache-Control": "no-store" } },
  );
}
