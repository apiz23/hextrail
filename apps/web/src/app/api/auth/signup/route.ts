import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";

import { isSignupAllowed, shouldUseSecureCookie } from "@/lib/auth/cookie";
import { SESSION_COOKIE, signUp } from "@/lib/auth/session";
import { resolveRateLimitStore } from "@/lib/ingestion/rate-limit-store";

const SIGNUP_RATE_LIMIT = 10;
const SIGNUP_RATE_WINDOW_SECONDS = 60;
const rateLimitStore = resolveRateLimitStore();

function clientIp(request: NextRequest): string {
  const forwarded = request.headers.get("x-forwarded-for");
  if (forwarded) return forwarded.split(",")[0].trim().slice(0, 64) || "unknown";
  return request.headers.get("x-real-ip")?.trim().slice(0, 64) || "unknown";
}

const signupSchema = z.object({
  email: z.string().trim().email().max(254),
  password: z.string().min(8, "Password must be at least 8 characters.").max(200),
  displayName: z.string().trim().max(80).optional(),
});

export async function POST(request: NextRequest) {
  if (!isSignupAllowed()) {
    return NextResponse.json(
      {
        error: {
          code: "signup_disabled",
          message: "Sign-up is disabled on this self-hosted instance.",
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

  const parsed = signupSchema.safeParse(raw);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: {
          code: "invalid_payload",
          message:
            parsed.error.issues[0]?.message ??
            "A valid email and password (at least 8 characters) are required.",
        },
      },
      { status: 400 },
    );
  }

  try {
    const decision = await rateLimitStore.consume(
      `signup:${clientIp(request)}`,
      SIGNUP_RATE_LIMIT,
      SIGNUP_RATE_WINDOW_SECONDS,
    );
    if (!decision.allowed) {
      return NextResponse.json(
        {
          error: {
            code: "rate_limited",
            message: "Too many sign-up attempts. Please wait a minute and try again.",
          },
        },
        {
          status: 429,
          headers: { "Retry-After": String(decision.retryAfterSeconds) },
        },
      );
    }
  } catch {
    return NextResponse.json(
      { error: { code: "internal_error", message: "Sign-up is temporarily unavailable." } },
      { status: 503 },
    );
  }

  let result: Awaited<ReturnType<typeof signUp>>;
  try {
    result = await signUp(
      parsed.data.email,
      parsed.data.password,
      parsed.data.displayName,
    );
  } catch {
    return NextResponse.json(
      { error: { code: "internal_error", message: "Sign-up is temporarily unavailable." } },
      { status: 500 },
    );
  }

  if (!result.ok) {
    return NextResponse.json(
      {
        error: {
          code: "email_taken",
          message: "An account with that email already exists.",
        },
      },
      { status: 409 },
    );
  }

  const response = NextResponse.json(
    {
      user: {
        id: result.user.id,
        email: result.user.email,
        displayName: result.user.displayName,
      },
    },
    { status: 201 },
  );

  response.cookies.set(SESSION_COOKIE, result.token, {
    httpOnly: true,
    sameSite: "lax",
    secure: shouldUseSecureCookie(request),
    path: "/",
    expires: result.expiresAt,
  });

  return response;
}
