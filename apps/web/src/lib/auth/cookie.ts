/**
 * Dependency-free auth cookie & mode helpers.
 *
 * Kept free of Node built-ins (`node:crypto`, `node:sqlite`) because
 * `middleware.ts` runs on the Edge runtime and imports from this file.
 */
export const SESSION_COOKIE = "hx_session";

/**
 * Returns `true` ONLY when authentication is explicitly required (self-hosted
 * lock mode). In default local mode (`HEXTRAIL_AUTH_MODE` unset and
 * `HEXTRAIL_PASSWORD` unset), localhost opens directly without a login screen.
 */
export function isAuthRequired(): boolean {
  return (
    process.env.HEXTRAIL_AUTH_MODE === "required" ||
    Boolean(process.env.HEXTRAIL_PASSWORD?.trim())
  );
}

/**
 * Returns `false` when password lock (`HEXTRAIL_PASSWORD`) is active, or when
 * `HEXTRAIL_AUTH_MODE=required` is set unless `HEXTRAIL_ALLOW_SIGNUP=true`.
 */
export function isSignupAllowed(): boolean {
  if (Boolean(process.env.HEXTRAIL_PASSWORD?.trim())) {
    return false;
  }
  if (process.env.HEXTRAIL_AUTH_MODE === "required") {
    return process.env.HEXTRAIL_ALLOW_SIGNUP === "true";
  }
  return true;
}

/**
 * Determines whether the session cookie should carry the `Secure` attribute.
 *
 * Avoids breaking `pnpm start` on `http://localhost:3000` (where `NODE_ENV` is
 * `"production"` but the transport is plain HTTP).
 */
export function shouldUseSecureCookie(request: {
  url: string;
  headers?: { get(name: string): string | null };
}): boolean {
  if (process.env.HEXTRAIL_COOKIE_SECURE === "true") return true;
  if (process.env.HEXTRAIL_COOKIE_SECURE === "false") return false;

  const forwardedProto = request.headers
    ?.get("x-forwarded-proto")
    ?.split(",")[0]
    ?.trim()
    .toLowerCase();
  if (forwardedProto) return forwardedProto === "https";

  try {
    return new URL(request.url).protocol === "https:";
  } catch {
    return false;
  }
}
