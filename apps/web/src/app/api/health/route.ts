import { NextResponse } from "next/server";

import { isAuthRequired } from "@/lib/auth/cookie";
import { getSession } from "@/lib/auth/session";
import { getDbStats } from "@/lib/db";

/**
 * Local health check reporting SQLite availability and database footprint.
 * When auth lock is active and the caller is unauthenticated, omit DB path and
 * row counts so unauthenticated probes cannot inspect internal paths or volume.
 */
export async function GET() {
  try {
    const stats = getDbStats();
    if (isAuthRequired() && !(await getSession())) {
      return NextResponse.json(
        {
          status: "ok",
          storage: "sqlite",
        },
        { headers: { "Cache-Control": "no-store" } },
      );
    }
    return NextResponse.json(
      {
        status: "ok",
        storage: "sqlite",
        dbPath: stats.path,
        sizeBytes: stats.sizeBytes,
        traceCount: stats.traceCount,
        spanCount: stats.spanCount,
      },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch {
    return NextResponse.json(
      { status: "error", storage: "sqlite" },
      { status: 503, headers: { "Cache-Control": "no-store" } },
    );
  }
}
