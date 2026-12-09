#!/usr/bin/env node
/**
 * Optional local session sync poller (`pnpm sync:watch`).
 *
 * Note: Hextrail now runs automatic background sync on startup. Use this
 * script only when you want an explicit external polling loop against a
 * running Hextrail instance (for example, `POST /api/sync/local`).
 *
 * USAGE:
 *   pnpm sync:watch
 *   HEXTRAIL_BASE_URL=http://127.0.0.1:3737 pnpm sync:watch
 */

const baseUrl = (
  process.env.HEXTRAIL_BASE_URL || "http://127.0.0.1:3000"
).replace(/\/+$/, "");
const rawInterval = Number(process.env.HEXTRAIL_SYNC_INTERVAL_MS || "30000");
const intervalMs =
  Number.isFinite(rawInterval) && rawInterval >= 5000 ? rawInterval : 30000;

let wasUnreachable = false;

async function syncOnce() {
  const endpoint = `${baseUrl}/api/sync/local`;
  try {
    const res = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });

    if (!res.ok) {
      if (res.status === 401) {
        console.error(
          `[${new Date().toLocaleTimeString()}] Sync skipped: ${endpoint} requires authentication.`,
        );
      } else {
        console.error(
          `[${new Date().toLocaleTimeString()}] Sync failed (${res.status}) at ${endpoint}.`,
        );
      }
      return;
    }

    wasUnreachable = false;
    const data = await res.json();
    const imported = Number(data?.imported ?? 0);
    const updated = Number(data?.updated ?? 0);
    const scanned = Number(data?.scanned ?? 0);

    if (imported > 0 || updated > 0) {
      console.log(
        `[${new Date().toLocaleTimeString()}] Synced local sessions: +${imported} imported, ~${updated} updated (${scanned} scanned)`,
      );
    }
  } catch (err) {
    if (!wasUnreachable) {
      wasUnreachable = true;
      const msg = err instanceof Error ? err.message : String(err);
      console.warn(
        `[${new Date().toLocaleTimeString()}] Waiting for Hextrail at ${baseUrl} (${msg})`,
      );
    }
  }
}

console.log(
  `Polling ${baseUrl}/api/sync/local every ${Math.round(intervalMs / 1000)}s (note: Hextrail also runs built-in background sync on startup).`,
);

await syncOnce();
const timer = setInterval(() => {
  void syncOnce();
}, intervalMs);

function shutdown() {
  clearInterval(timer);
  process.exit(0);
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
