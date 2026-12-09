import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";

import { getSession } from "@/lib/auth/session";
import { deleteProject, isUuid, renameProject } from "@/lib/queries/traces";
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

const updateProjectSchema = z.object({
  name: z.string().trim().min(1, "Project name is required.").max(120),
  description: z.string().trim().max(500).nullable().optional(),
});

export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ projectId: string }> },
) {
  const session = await getSession();
  if (!session) {
    return NextResponse.json(
      { error: { code: "unauthorized", message: "Sign in to update projects." } },
      { status: 401 },
    );
  }

  const { projectId } = await params;
  if (!isUuid(projectId)) {
    return NextResponse.json(
      { error: { code: "not_found", message: "Project not found." } },
      { status: 404 },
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

  const parsed = updateProjectSchema.safeParse(raw);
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

  const result = await renameProject(session.user, projectId, parsed.data);
  if (!result.ok) return errorResponse(result.error);

  return NextResponse.json(
    { project: result.data },
    { headers: { "Cache-Control": "no-store" } },
  );
}

export async function DELETE(
  _request: NextRequest,
  { params }: { params: Promise<{ projectId: string }> },
) {
  const session = await getSession();
  if (!session) {
    return NextResponse.json(
      { error: { code: "unauthorized", message: "Sign in to delete projects." } },
      { status: 401 },
    );
  }

  const { projectId } = await params;
  if (!isUuid(projectId)) {
    return NextResponse.json(
      { error: { code: "not_found", message: "Project not found." } },
      { status: 404 },
    );
  }

  const result = await deleteProject(session.user, projectId);
  if (!result.ok) return errorResponse(result.error);

  return NextResponse.json(
    { deleted: true, id: result.data.id },
    { headers: { "Cache-Control": "no-store" } },
  );
}
