import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";

import { getSession, isAuthRequired } from "@/lib/auth/session";
import { getAllSettings, getDbStats, updateSettings } from "@/lib/db";

const customPriceSchema = z.object({
  inputPer1M: z.number().min(0).max(10_000),
  outputPer1M: z.number().min(0).max(10_000),
  cacheReadPer1M: z.number().min(0).max(10_000).optional(),
  cacheWritePer1M: z.number().min(0).max(10_000).optional(),
});

const patchSettingsSchema = z.object({
  dailyBudgetUsd: z.number().positive().max(100_000).optional(),
  retentionDays: z.number().int().min(1).max(3650).optional(),
  customPricing: z.record(z.string().min(1).max(120), customPriceSchema).optional(),
  providerLimitsUsd: z
    .record(z.string().min(1).max(60), z.number().positive().max(100_000))
    .optional(),
});

export async function GET() {
  const session = await getSession();
  if (!session) {
    return NextResponse.json(
      { error: { code: "unauthorized", message: "Sign in to view settings." } },
      { status: 401 },
    );
  }

  return NextResponse.json(
    {
      settings: getAllSettings(),
      dbStats: getDbStats(),
      authRequired: isAuthRequired(),
    },
    { headers: { "Cache-Control": "no-store" } },
  );
}

export async function PATCH(request: NextRequest) {
  const session = await getSession();
  if (!session) {
    return NextResponse.json(
      { error: { code: "unauthorized", message: "Sign in to update settings." } },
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

  const parsed = patchSettingsSchema.safeParse(raw);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: {
          code: "invalid_payload",
          message:
            parsed.error.issues[0]?.message ?? "Invalid settings payload.",
        },
      },
      { status: 400 },
    );
  }

  const updated = updateSettings(parsed.data);
  return NextResponse.json(
    { settings: updated },
    { headers: { "Cache-Control": "no-store" } },
  );
}
