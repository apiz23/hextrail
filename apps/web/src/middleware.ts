import { NextResponse, type NextRequest } from "next/server";

// Import from the dependency-free module on purpose: middleware runs on the
// Edge runtime and must not pull in Node built-ins (`node:crypto`, `node:sqlite`).
import { SESSION_COOKIE, isAuthRequired } from "@/lib/auth/cookie";

/**
 * Route protection.
 *
 * LOCAL MODE (default, `!isAuthRequired()`):
 *   Allows every route, including `/` (the marketing landing page) and the
 *   dashboard routes, without forcing a login redirect. `/login` and `/signup`
 *   remain accessible if visited directly.
 *
 * SELF-HOSTED LOCK MODE (`HEXTRAIL_AUTH_MODE=required` or `HEXTRAIL_PASSWORD`):
 *   Performs a fast Edge cookie-presence check. The landing page (`/`) and
 *   `/landing` stay public; every other page redirects unauthenticated visitors
 *   to `/login?next=...`. Real session validation always happens server-side in
 *   `getSession()`.
 */

const PUBLIC_PATHS = ["/login", "/signup", "/landing"];

export function middleware(request: NextRequest) {
  if (!isAuthRequired()) {
    return NextResponse.next();
  }

  const { pathname, search } = request.nextUrl;

  if (
    pathname === "/" ||
    PUBLIC_PATHS.some(
      (path) => pathname === path || pathname.startsWith(`${path}/`),
    )
  ) {
    return NextResponse.next();
  }

  const hasCookie = Boolean(request.cookies.get(SESSION_COOKIE)?.value);
  if (hasCookie) return NextResponse.next();

  const loginUrl = new URL("/login", request.url);
  loginUrl.searchParams.set("next", `${pathname}${search}`);
  return NextResponse.redirect(loginUrl);
}

export const config = {
  matcher: [
    /*
     * Everything except:
     *   - /api/*        (routes do their own auth and must return JSON, not HTML)
     *   - /_next/*      (build assets)
     *   - /login, /signup, /landing (public pages)
     *   - static files with an extension
     */
    "/((?!api|_next/static|_next/image|login|signup|landing|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico)$).*)",
  ],
};
