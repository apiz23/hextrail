import "server-only";

import { ensureLocalUser, type SessionUser } from "@/lib/auth/session";
import {
  getAllSettings,
  getSetting,
  ingestTrace,
  listSyncStates,
  pruneOldTraces,
  setSetting,
  upsertSyncState,
} from "@/lib/db";
import { redactRecord } from "@/lib/ingestion/redact";
import { createProject, listProjects } from "@/lib/queries/traces";
import {
  SYNC_PARSER_VERSION,
  scanLocalAgentSessions,
  type SyncProvider,
} from "@/lib/sync/local-sessions";

export interface ProviderSyncStats {
  imported: number;
  updated: number;
  skipped: number;
}

export interface SyncLocalSessionsOptions {
  projectId?: string | null;
  force?: boolean;
  home?: string;
  maxFilesPerProvider?: number;
}

export interface SyncLocalSessionsResult {
  imported: number;
  updated: number;
  skipped: number;
  scanned: number;
  byProvider: Record<SyncProvider, ProviderSyncStats>;
  projectId: string;
  projectName: string;
}

export interface BackgroundSyncStatus {
  enabled: boolean;
  running: boolean;
  intervalMs: number;
  lastSyncedAt: string | null;
  trackedFiles: number;
}

interface BackgroundSyncState {
  started: boolean;
  inFlight: boolean;
  lastSyncedAt: string | null;
  startupTimer: ReturnType<typeof setTimeout> | null;
  intervalHandle: ReturnType<typeof setInterval> | null;
}

const PARSER_VERSION_KEY = "syncParserVersion";
const GLOBAL_SYNC_KEY = "__hextrailBackgroundSyncState__" as const;
const DEFAULT_SYNC_INTERVAL_MS = 30_000;
const MIN_SYNC_INTERVAL_MS = 5_000;
const STARTUP_DELAY_MS = 2_000;
const KEEP_ALL_RETENTION_DAYS = 3650;

function getGlobalSyncState(): BackgroundSyncState {
  const g = globalThis as Record<string, unknown>;
  if (!g[GLOBAL_SYNC_KEY]) {
    g[GLOBAL_SYNC_KEY] = {
      started: false,
      inFlight: false,
      lastSyncedAt: null,
      startupTimer: null,
      intervalHandle: null,
    } satisfies BackgroundSyncState;
  }
  return g[GLOBAL_SYNC_KEY] as BackgroundSyncState;
}

function resolveSyncIntervalMs(): number {
  const raw = Number(process.env.HEXTRAIL_SYNC_INTERVAL_MS || DEFAULT_SYNC_INTERVAL_MS);
  if (!Number.isFinite(raw) || raw < MIN_SYNC_INTERVAL_MS) {
    return DEFAULT_SYNC_INTERVAL_MS;
  }
  return Math.floor(raw);
}

export function isAutoSyncEnabled(): boolean {
  if (process.env.NODE_ENV === "test") return false;
  if (
    process.env.HEXTRAIL_AUTO_SYNC === "false" ||
    process.env.HEXTRAIL_AUTO_SYNC === "0" ||
    process.env.HEXTRAIL_SYNC_DISABLED === "1"
  ) {
    return false;
  }
  return true;
}

export function getBackgroundSyncStatus(): BackgroundSyncStatus {
  const state = getGlobalSyncState();
  let trackedFiles = 0;
  let dbLastSyncedAt: string | null = null;
  try {
    const entries = listSyncStates();
    trackedFiles = entries.length;
    dbLastSyncedAt = entries[0]?.lastSyncedAt ?? null;
  } catch {
    // Ignore DB read issues when reporting status.
  }
  return {
    enabled: isAutoSyncEnabled(),
    running: state.started,
    intervalMs: resolveSyncIntervalMs(),
    lastSyncedAt: state.lastSyncedAt ?? dbLastSyncedAt,
    trackedFiles,
  };
}

/**
 * Incrementally scans local Claude Code, Codex, Antigravity, and Gemini CLI
 * session logs and upserts them into SQLite for the given user.
 */
export async function syncLocalSessionsForUser(
  user: SessionUser,
  options: SyncLocalSessionsOptions = {},
): Promise<SyncLocalSessionsResult> {
  const projectsResult = await listProjects(user);
  if (!projectsResult.ok) {
    throw new Error(projectsResult.error.message);
  }

  const requestedProjectId = options.projectId?.trim() || null;
  let project = requestedProjectId
    ? projectsResult.data.find((p) => p.id === requestedProjectId) ?? null
    : projectsResult.data.find((p) => p.name === "Local AI Agents") ??
      projectsResult.data[0] ??
      null;

  if (!project) {
    const created = await createProject(user, {
      name: "Local AI Agents",
      description:
        "Synced local sessions from Claude Code, Codex, Antigravity, and Gemini CLI.",
    });
    if (!created.ok) {
      throw new Error(created.error.message);
    }
    project = created.data;
  }

  let sinceMtimeByPath: Map<string, number> | undefined;
  // Sessions imported by an older parser are all read again, once.
  const parserOutdated = getSetting(PARSER_VERSION_KEY) !== SYNC_PARSER_VERSION;
  if (!options.force && !parserOutdated) {
    const existingStates = listSyncStates();
    sinceMtimeByPath = new Map(
      existingStates.map((entry) => [entry.filePath, entry.mtimeMs]),
    );
  }

  const discovered = scanLocalAgentSessions({
    home: options.home,
    maxFilesPerProvider: parserOutdated
      ? Number.MAX_SAFE_INTEGER
      : options.maxFilesPerProvider,
    sinceMtimeByPath,
  });

  let imported = 0;
  let updated = 0;
  let skipped = 0;
  const byProvider: Record<SyncProvider, ProviderSyncStats> = {
    claude: { imported: 0, updated: 0, skipped: 0 },
    codex: { imported: 0, updated: 0, skipped: 0 },
    antigravity: { imported: 0, updated: 0, skipped: 0 },
    gemini: { imported: 0, updated: 0, skipped: 0 },
  };

  for (const item of discovered) {
    const provider: SyncProvider = item.provider;
    const { trace, spans } = item.envelope;

    try {
      const res = ingestTrace({
        projectId: project.id,
        externalTraceId: trace.traceId,
        name: trace.name,
        status: trace.status,
        startedAt: trace.startedAt,
        endedAt: trace.endedAt ?? null,
        environment: trace.environment ?? "local",
        provider,
        metadata: redactRecord({
          ...(trace.metadata ?? {}),
          provider,
          totalInputTokens: item.totalInputTokens,
          totalOutputTokens: item.totalOutputTokens,
          totalCacheReadTokens: item.totalCacheReadTokens,
          totalCacheWriteTokens: item.totalCacheWriteTokens,
          totalCostUsd: item.totalCostUsd,
          skillsUsed: item.skillsUsed,
          // Also expose as `skills` so SQLite's `extractTraceSummaries` persists `hx_traces.skills_used`.
          skills: item.skillsUsed,
        }),
        spans: spans.map((span) => ({
          externalSpanId: span.spanId,
          parentExternalSpanId: span.parentSpanId ?? null,
          name: span.name,
          kind: span.kind,
          status: span.status,
          startedAt: span.startedAt,
          endedAt: span.endedAt ?? null,
          attributes: redactRecord(span.attributes ?? {}),
          ...(span.error ? { error: redactRecord(span.error) } : {}),
        })),
        allowUpdate: true,
      });

      upsertSyncState({
        filePath: item.filePath,
        provider,
        mtimeMs: item.mtimeMs,
        fileSize: item.fileSize,
      });

      if (res.inserted) {
        imported += 1;
        byProvider[provider].imported += 1;
      } else if (res.updated) {
        updated += 1;
        byProvider[provider].updated += 1;
      } else {
        skipped += 1;
        byProvider[provider].skipped += 1;
      }
    } catch {
      skipped += 1;
      byProvider[provider].skipped += 1;
    }
  }

  if (parserOutdated) {
    setSetting(PARSER_VERSION_KEY, SYNC_PARSER_VERSION);
  }

  const state = getGlobalSyncState();
  state.lastSyncedAt = new Date().toISOString();

  return {
    imported,
    updated,
    skipped,
    scanned: discovered.length,
    byProvider,
    projectId: project.id,
    projectName: project.name,
  };
}

async function runBackgroundTick(): Promise<void> {
  const state = getGlobalSyncState();
  if (state.inFlight) return;
  state.inFlight = true;
  try {
    const user = ensureLocalUser();
    await syncLocalSessionsForUser(user);
  } catch (err) {
    console.warn(
      "[hextrail] Background session sync failed:",
      err instanceof Error ? err.message : String(err),
    );
  } finally {
    state.inFlight = false;
  }
}

/**
 * Starts the process-wide background session watcher & startup retention pruner.
 * Guarded via `globalThis` so Next.js HMR reloads never spawn duplicate intervals.
 */
export function startBackgroundSync(): void {
  if (!isAutoSyncEnabled()) return;

  const state = getGlobalSyncState();
  if (state.started) return;
  state.started = true;

  const intervalMs = resolveSyncIntervalMs();

  state.startupTimer = setTimeout(() => {
    try {
      const settings = getAllSettings();
      if (
        settings.retentionDays > 0 &&
        settings.retentionDays < KEEP_ALL_RETENTION_DAYS
      ) {
        pruneOldTraces(settings.retentionDays);
      }
    } catch (err) {
      console.warn(
        "[hextrail] Startup retention pruning failed:",
        err instanceof Error ? err.message : String(err),
      );
    }

    void runBackgroundTick();

    state.intervalHandle = setInterval(() => {
      void runBackgroundTick();
    }, intervalMs);

    if (typeof state.intervalHandle.unref === "function") {
      state.intervalHandle.unref();
    }
  }, STARTUP_DELAY_MS);

  if (typeof state.startupTimer.unref === "function") {
    state.startupTimer.unref();
  }
}
