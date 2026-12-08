import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const getSessionMock = vi.hoisted(() => vi.fn());
const listProjectsMock = vi.hoisted(() => vi.fn());
const createProjectMock = vi.hoisted(() => vi.fn());

vi.mock("@/lib/auth/session", () => ({
  getSession: getSessionMock,
}));

vi.mock("@/lib/queries/traces", () => ({
  listProjects: listProjectsMock,
  createProject: createProjectMock,
}));

const { GET, POST } = await import("./route");

const SESSION = {
  sessionId: "sess-1",
  user: {
    id: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
    email: "dev@example.test",
    displayName: "Dev",
  },
};

beforeEach(() => {
  vi.clearAllMocks();
});

describe("/api/projects", () => {
  it("rejects unauthenticated GET with 401", async () => {
    getSessionMock.mockResolvedValue(null);
    const res = await GET();
    expect(res.status).toBe(401);
    expect(listProjectsMock).not.toHaveBeenCalled();
  });

  it("rejects unauthenticated POST with 401", async () => {
    getSessionMock.mockResolvedValue(null);
    const req = new NextRequest("http://localhost:3000/api/projects", {
      method: "POST",
      body: JSON.stringify({ name: "My Agent" }),
    });
    const res = await POST(req);
    expect(res.status).toBe(401);
    expect(createProjectMock).not.toHaveBeenCalled();
  });

  it("rejects blank project name with 400", async () => {
    getSessionMock.mockResolvedValue(SESSION);
    const req = new NextRequest("http://localhost:3000/api/projects", {
      method: "POST",
      body: JSON.stringify({ name: "   " }),
    });
    const res = await POST(req);
    expect(res.status).toBe(400);
    expect(createProjectMock).not.toHaveBeenCalled();
  });

  it("creates a project for the authenticated user and returns 201", async () => {
    getSessionMock.mockResolvedValue(SESSION);
    createProjectMock.mockResolvedValue({
      ok: true,
      data: {
        id: "11111111-1111-1111-1111-111111111111",
        name: "Support Agent",
        description: "Handles tickets",
        createdAt: "2026-12-06T00:00:00.000Z",
        traceCount: 0,
        lastTraceAt: null,
      },
    });

    const req = new NextRequest("http://localhost:3000/api/projects", {
      method: "POST",
      body: JSON.stringify({ name: "Support Agent", description: "Handles tickets" }),
    });
    const res = await POST(req);
    expect(res.status).toBe(201);
    expect(createProjectMock).toHaveBeenCalledWith(SESSION.user, {
      name: "Support Agent",
      description: "Handles tickets",
    });
  });
});
