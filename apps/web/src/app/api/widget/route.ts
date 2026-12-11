import { NextResponse, type NextRequest } from "next/server";

import { getSession } from "@/lib/auth/session";
import type { QueryError } from "@/lib/queries/types";
import {
  DEFAULT_WIDGET_WINDOW,
  buildWidgetSnapshot,
  isWidgetWindow,
} from "@/lib/queries/widget";

function errorResponse(error: QueryError) {
  switch (error.kind) {
    case "unauthorized":
      return NextResponse.json(
        { error: { code: "unauthorized", message: error.message } },
        { status: 401 },
      );
    case "not_found":
      return NextResponse.json(
        { error: { code: "not_found", message: error.message } },
        { status: 404 },
      );
    default:
      return NextResponse.json(
        { error: { code: "internal_error", message: "Something went wrong." } },
        { status: 500 },
      );
  }
}

export async function GET(request: NextRequest) {
  const session = await getSession();
  if (!session) {
    return NextResponse.json(
      { error: { code: "unauthorized", message: "Sign in to view usage." } },
      { status: 401 },
    );
  }

  const window =
    request.nextUrl.searchParams.get("window") ?? DEFAULT_WIDGET_WINDOW;
  if (!isWidgetWindow(window)) {
    return NextResponse.json(
      {
        error: {
          code: "invalid_query",
          message: "window must be one of 1h, 24h, 7d, 30d.",
        },
      },
      { status: 400 },
    );
  }

  const result = await buildWidgetSnapshot(session.user, { window });
  if (!result.ok) return errorResponse(result.error);

  return NextResponse.json(result.data, {
    headers: { "Cache-Control": "no-store" },
  });
}
