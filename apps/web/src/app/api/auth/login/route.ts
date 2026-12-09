import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";

import { shouldUseSecureCookie } from "@/lib/auth/cookie";
import { SESSION_COOKIE, signIn } from "@/lib/auth/session";
import { resolveRateLimitStore } from "@/lib/ingestion/rate-limit-store";

const LOGIN_RATE_LIMIT = 15;
const LOGIN_RATE_WINDOW_SECONDS = 60;
const rateLimitStore = resolveRateLimitStore();

function clientIp(request: NextRequest): string {
  const forwarded = request.headers.get("x-forwarded-for");
  if (forwarded) return forwarded.split(",")[0].trim().slice(0, 64) || "unknown";
  return request.headers.get("x-real-ip")?.trim().slice(0, 64) || "unknown";
}

/**
 * Sign-in endpoint.
 *
 * Sets the session token as an httpOnly cookie. The raw token is never
 * returned in the body, so it cannot be read by client JavaScript even if a
 * caller logs the response.
 */

const loginSchema = z.object({
  email: z.string().email().max(254),
  password: z.string().min(1).max(200),
});

export async function POST(request: NextRequest) {
  let raw: unknown;
  try {
    raw = await request.json();
  } catch {
    return NextResponse.json(
      { error: { code: "invalid_json", message: "Request body must be JSON." } },
      { status: 400 },
    );
  }

  const parsed = loginSchema.safeParse(raw);
  if (!parsed.success) {
    return NextResponse.json(
      { error: { code: "invalid_payload", message: "Email and password are required." } },
      { status: 400 },
    );
  }

  // Rate-limit sign-in attempts per IP + email to prevent brute-force & bcrypt DoS.
  try {
    const decision = await rateLimitStore.consume(
      `login:${clientIp(request)}:${parsed.data.email.trim().toLowerCase()}`,
      LOGIN_RATE_LIMIT,
      LOGIN_RATE_WINDOW_SECONDS,
    );
    if (!decision.allowed) {
      return NextResponse.json(
        {
          error: {
            code: "rate_limited",
            message: "Too many sign-in attempts. Please wait a minute and try again.",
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
      { error: { code: "internal_error", message: "Sign-in is temporarily unavailable." } },
      { status: 503 },
    );
  }

  let result: Awaited<ReturnType<typeof signIn>>;
  try {
    result = await signIn(parsed.data.email, parsed.data.password);
  } catch {
    return NextResponse.json(
      { error: { code: "internal_error", message: "Sign-in is temporarily unavailable." } },
      { status: 500 },
    );
  }

  if (!result.ok || !result.token || !result.expiresAt) {
    // One message for every failure mode — never reveal whether the email
    // exists.
    return NextResponse.json(
      {
        error: {
          code: "invalid_credentials",
          message: "Email or password is incorrect.",
        },
      },
      { status: 401 },
    );
  }

  const response = NextResponse.json({
    user: {
      id: result.user!.id,
      email: result.user!.email,
      displayName: result.user!.displayName,
    },
  });

  response.cookies.set(SESSION_COOKIE, result.token, {
    httpOnly: true,
    sameSite: "lax",
    secure: shouldUseSecureCookie(request),
    path: "/",
    expires: result.expiresAt,
  });

  return response;
}
