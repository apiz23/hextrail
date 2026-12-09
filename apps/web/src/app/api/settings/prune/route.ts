import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";

import { getSession } from "@/lib/auth/session";
import { getAllSettings, getDbStats, pruneOldTraces } from "@/lib/db";

const pruneSchema = z.object({
  retentionDays: z.number().int().min(1).max(3650).optional(),
});

export async function POST(request: NextRequest) {
  const session = await getSession();
  if (!session) {
    return NextResponse.json(
      { error: { code: "unauthorized", message: "Sign in to prune traces." } },
      { status: 401 },
    );
  }

  let retentionDays = getAllSettings().retentionDays;

  try {
    const raw = await request.json().catch(() => null);
    if (raw !== null) {
      const parsed = pruneSchema.safeParse(raw);
      if (!parsed.success) {
        return NextResponse.json(
          {
            error: {
              code: "invalid_payload",
              message: "retentionDays must be an integer between 1 and 3650.",
            },
          },
          { status: 400 },
        );
      }
      if (parsed.data.retentionDays !== undefined) {
        retentionDays = parsed.data.retentionDays;
      }
    }
  } catch {
    // Empty body uses saved retentionDays.
  }

  const deletedTraces = pruneOldTraces(retentionDays, {
    userId: session.user.id,
  });
  const dbStats = getDbStats();

  return NextResponse.json(
    {
      deletedTraces,
      retentionDays,
      dbStats,
    },
    { headers: { "Cache-Control": "no-store" } },
  );
}
