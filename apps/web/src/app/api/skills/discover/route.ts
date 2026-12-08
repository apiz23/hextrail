import { NextResponse } from "next/server";

import { getSession } from "@/lib/auth/session";
import { discoverLocalSkills } from "@/lib/skills/discover";

export async function GET() {
  const session = await getSession();
  if (!session) {
    return NextResponse.json(
      { error: { code: "unauthorized", message: "Sign in to view local skills." } },
      { status: 401 },
    );
  }

  const discovery = discoverLocalSkills();
  return NextResponse.json(discovery, {
    headers: { "Cache-Control": "no-store" },
  });
}
