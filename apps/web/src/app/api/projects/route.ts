import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";

import { getSession } from "@/lib/auth/session";
import { createProject, listProjects } from "@/lib/queries/traces";
import type { QueryError } from "@/lib/queries/types";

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

const createProjectSchema = z.object({
  name: z.string().trim().min(1, "Project name is required.").max(120),
  description: z.string().trim().max(500).optional(),
});

export async function GET() {
  const session = await getSession();
  if (!session) {
    return NextResponse.json(
      { error: { code: "unauthorized", message: "Sign in to view projects." } },
      { status: 401 },
    );
  }

  const result = await listProjects(session.user);
  if (!result.ok) return errorResponse(result.error);

  return NextResponse.json(
    { projects: result.data },
    { headers: { "Cache-Control": "no-store" } },
  );
}

export async function POST(request: NextRequest) {
  const session = await getSession();
  if (!session) {
    return NextResponse.json(
      { error: { code: "unauthorized", message: "Sign in to create a project." } },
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

  const parsed = createProjectSchema.safeParse(raw);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: {
          code: "invalid_payload",
          message:
            parsed.error.issues[0]?.message ??
            "A project name (1-120 characters) is required.",
        },
      },
      { status: 400 },
    );
  }

  const result = await createProject(session.user, parsed.data);
  if (!result.ok) return errorResponse(result.error);

  return NextResponse.json(
    { project: result.data },
    { status: 201, headers: { "Cache-Control": "no-store" } },
  );
}
