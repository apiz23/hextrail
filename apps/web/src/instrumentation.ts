import { isAuthRequired, isLoopbackHost } from "@/lib/auth/cookie";

export async function register() {
  if (
    process.env.NEXT_RUNTIME === "nodejs" &&
    process.env.NODE_ENV !== "test"
  ) {
    warnIfExposedWithoutAuth();

    const { startBackgroundSync } = await import(
      "@/lib/sync/background-sync"
    );
    startBackgroundSync();
  }
}

/**
 * Loud startup warning when the server is reachable off-machine while running
 * in local mode (no password). This path covers deployments that bypass the
 * `hextrail` CLI guard — e.g. `node apps/web/server.js` or the Docker image,
 * which sets `HOSTNAME=0.0.0.0`.
 */
function warnIfExposedWithoutAuth(): void {
  const bindHost = process.env.HOSTNAME ?? process.env.HEXTRAIL_BIND_HOST;
  if (isLoopbackHost(bindHost) || isAuthRequired()) return;
  if (
    process.env.HEXTRAIL_ALLOW_INSECURE_BIND === "true" ||
    process.env.HEXTRAIL_ALLOW_INSECURE_BIND === "1"
  ) {
    return;
  }

  console.warn(
    "\n" +
      "  ┌─────────────────────────────────────────────────────────────────────┐\n" +
      "  │ WARNING: Hextrail is reachable off-machine without authentication.   │\n" +
      "  │ Local mode treats every request as the local user, so anyone who can │\n" +
      "  │ reach this port has full access to your traces and skill files.      │\n" +
      "  │ Set HEXTRAIL_PASSWORD (or HEXTRAIL_AUTH_MODE=required) to lock it,   │\n" +
      "  │ or bind to 127.0.0.1. Set HEXTRAIL_ALLOW_INSECURE_BIND=true to mute. │\n" +
      "  └─────────────────────────────────────────────────────────────────────┘\n",
  );
}
