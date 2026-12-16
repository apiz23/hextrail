"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import {
  Check,
  Copy,
  Database,
  Loader2,
  RefreshCw,
  ShieldCheck,
  Trash2,
} from "lucide-react";

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import { formatRelativeTime } from "@/lib/format";

const KEEP_ALL_DAYS = 3650;

const RETENTION_PRESETS: { value: number; label: string }[] = [
  { value: KEEP_ALL_DAYS, label: "Keep all" },
  { value: 30, label: "30 days" },
  { value: 90, label: "90 days" },
  { value: 180, label: "180 days" },
];

export interface LocalStorageCardProps {
  userEmail: string;
  userDisplayName: string | null;
  authRequired: boolean;
  initialDbStats: {
    path: string;
    sizeBytes: number;
    traceCount: number;
    spanCount: number;
  };
  initialRetentionDays: number;
  dailyBudgetUsd: number;
  autoSync: {
    enabled: boolean;
    running: boolean;
    intervalMs: number;
    lastSyncedAt: string | null;
    trackedFiles: number;
  };
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(1).replace(/\.0$/, "")} KB`;
  const mb = kb / 1024;
  if (mb < 1024) return `${mb.toFixed(2).replace(/\.00$/, "")} MB`;
  return `${(mb / 1024).toFixed(2)} GB`;
}

export function LocalStorageCard({
  userEmail,
  userDisplayName,
  authRequired,
  initialDbStats,
  initialRetentionDays,
  dailyBudgetUsd,
  autoSync,
}: LocalStorageCardProps) {
  const router = useRouter();
  const [dbStats, setDbStats] = useState(initialDbStats);
  const [retentionDays, setRetentionDays] = useState(initialRetentionDays);
  const [savingRetention, setSavingRetention] = useState(false);
  const [pruneOpen, setPruneOpen] = useState(false);
  const [pruning, setPruning] = useState(false);
  const [copiedPath, setCopiedPath] = useState(false);
  const [notice, setNotice] = useState<{
    tone: "success" | "error";
    text: string;
  } | null>(null);

  const retentionOptions = RETENTION_PRESETS.some(
    (p) => p.value === retentionDays,
  )
    ? RETENTION_PRESETS
    : [
        ...RETENTION_PRESETS,
        { value: retentionDays, label: `${retentionDays} days` },
      ];

  const isKeepAll = retentionDays >= KEEP_ALL_DAYS;
  const intervalSec = Math.round(autoSync.intervalMs / 1000);

  async function handleCopyPath() {
    try {
      await navigator.clipboard.writeText(dbStats.path);
      setCopiedPath(true);
      setTimeout(() => setCopiedPath(false), 1800);
    } catch {
      setNotice({
        tone: "error",
        text: "Could not access the clipboard. Copy the database path manually.",
      });
    }
  }

  async function handleRetentionChange(raw: string) {
    const nextDays = Number(raw);
    if (!Number.isFinite(nextDays) || nextDays < 1 || nextDays > KEEP_ALL_DAYS) {
      return;
    }

    const previous = retentionDays;
    setRetentionDays(nextDays);
    setSavingRetention(true);
    setNotice(null);

    try {
      const res = await fetch("/api/settings", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ retentionDays: nextDays }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as {
          error?: { message?: string };
        } | null;
        setRetentionDays(previous);
        setNotice({
          tone: "error",
          text: body?.error?.message ?? "Could not update retention policy.",
        });
        return;
      }
      setNotice({
        tone: "success",
        text:
          nextDays >= KEEP_ALL_DAYS
            ? "Retention policy saved: keeping all local traces."
            : `Retention policy saved: keep last ${nextDays} days.`,
      });
      router.refresh();
    } catch {
      setRetentionDays(previous);
      setNotice({
        tone: "error",
        text: "Could not reach server to save retention policy.",
      });
    } finally {
      setSavingRetention(false);
    }
  }

  async function handlePruneNow() {
    if (isKeepAll) return;
    setPruning(true);
    setNotice(null);

    try {
      const res = await fetch("/api/settings/prune", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ retentionDays }),
      });
      const body = (await res.json().catch(() => null)) as {
        deletedTraces?: number;
        retentionDays?: number;
        dbStats?: LocalStorageCardProps["initialDbStats"];
        error?: { message?: string };
      } | null;

      if (!res.ok) {
        setNotice({
          tone: "error",
          text: body?.error?.message ?? "Could not prune old traces.",
        });
        return;
      }

      if (body?.dbStats) {
        setDbStats(body.dbStats);
      }

      const deleted = body?.deletedTraces ?? 0;
      setPruneOpen(false);
      setNotice({
        tone: "success",
        text:
          deleted > 0
            ? `Pruned ${deleted} trace${deleted === 1 ? "" : "s"} older than ${retentionDays} days.`
            : `No traces older than ${retentionDays} days found.`,
      });
      router.refresh();
    } catch {
      setNotice({
        tone: "error",
        text: "Could not reach server to prune traces.",
      });
    } finally {
      setPruning(false);
    }
  }

  return (
    <Card className="rounded-lg">
      <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-3 space-y-0">
        <div className="space-y-1">
          <CardTitle className="flex items-center gap-2 text-base">
            <Database
              aria-hidden="true"
              className="size-4 text-muted-foreground"
            />
            Local Storage, Sync &amp; Retention
          </CardTitle>
          <CardDescription>
            Stored directly on Node SQLite. Traces, spans, skills, and settings
            never leave your machine.
          </CardDescription>
        </div>
        <Badge
          variant="outline"
          className="gap-1.5 rounded-lg border-success/40 bg-success/10 px-2.5 py-1 text-[11px] font-medium text-success"
        >
          <ShieldCheck aria-hidden="true" className="size-3.5" />
          100% Local · Zero Cloud Telemetry
        </Badge>
      </CardHeader>

      <CardContent className="space-y-4">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <div className="rounded-lg border bg-muted/20 p-3">
            <p className="text-[11px] uppercase tracking-wider text-muted-foreground">
              Database size
            </p>
            <p className="mt-1 font-mono text-lg font-semibold tabular-nums">
              {formatBytes(dbStats.sizeBytes)}
            </p>
          </div>
          <div className="rounded-lg border bg-muted/20 p-3">
            <p className="text-[11px] uppercase tracking-wider text-muted-foreground">
              Stored traces
            </p>
            <p className="mt-1 font-mono text-lg font-semibold tabular-nums">
              {dbStats.traceCount.toLocaleString("en-US")}
            </p>
          </div>
          <div className="rounded-lg border bg-muted/20 p-3">
            <p className="text-[11px] uppercase tracking-wider text-muted-foreground">
              Stored spans
            </p>
            <p className="mt-1 font-mono text-lg font-semibold tabular-nums">
              {dbStats.spanCount.toLocaleString("en-US")}
            </p>
          </div>
        </div>

        <div className="space-y-2 text-sm">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-muted-foreground">SQLite database path</span>
            <div className="flex min-w-0 items-center gap-1.5">
              <span
                className="max-w-md truncate font-mono text-xs"
                title={dbStats.path}
              >
                {dbStats.path}
              </span>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="size-8 rounded-lg"
                aria-label="Copy SQLite database path"
                onClick={handleCopyPath}
              >
                {copiedPath ? (
                  <Check aria-hidden="true" className="size-3.5 text-success" />
                ) : (
                  <Copy aria-hidden="true" className="size-3.5 text-muted-foreground" />
                )}
                <span className="sr-only" aria-live="polite">
                  {copiedPath ? "Copied database path" : ""}
                </span>
              </Button>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-muted-foreground">Background auto-sync</span>
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <Badge
                variant={autoSync.enabled ? "secondary" : "outline"}
                className="gap-1 rounded-lg font-mono text-[11px]"
              >
                <RefreshCw aria-hidden="true" className="size-3" />
                {autoSync.enabled
                  ? `Active · every ${intervalSec}s`
                  : "Disabled (HEXTRAIL_AUTO_SYNC=false)"}
              </Badge>
              {autoSync.trackedFiles > 0 ? (
                <span className="font-mono text-[11px] text-muted-foreground tabular-nums">
                  {autoSync.trackedFiles} tracked
                  {autoSync.lastSyncedAt
                    ? ` · last ${formatRelativeTime(autoSync.lastSyncedAt)}`
                    : ""}
                </span>
              ) : null}
            </div>
          </div>

          {authRequired ? (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-muted-foreground">Account</span>
              <span className="truncate font-mono text-xs">
                {userDisplayName ? `${userDisplayName} · ` : ""}
                {userEmail}
              </span>
            </div>
          ) : null}

          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-muted-foreground">
              Auth mode / Daily cap
            </span>
            <span className="font-mono text-xs tabular-nums">
              {authRequired ? "Password / Session Lock" : "Local Zero-Login"} ·
              ${dailyBudgetUsd.toFixed(2)}/day
            </span>
          </div>
        </div>

        <Separator />

        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="space-y-0.5">
            <p className="text-sm font-medium">Retention policy</p>
            <p className="text-xs text-muted-foreground">
              {isKeepAll
                ? "Automatic startup pruning is off. Select a finite window to prune old traces."
                : `Automatically prunes traces older than ${retentionDays} days on server start.`}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Select
              value={String(retentionDays)}
              onValueChange={(value) => void handleRetentionChange(value)}
              disabled={savingRetention || pruning}
            >
              <SelectTrigger
                className="h-8 w-36 rounded-lg text-xs"
                aria-label="Retention policy"
              >
                <SelectValue placeholder="Retention" />
              </SelectTrigger>
              <SelectContent className="rounded-lg">
                {retentionOptions.map((option) => (
                  <SelectItem
                    key={option.value}
                    value={String(option.value)}
                    className="rounded-lg text-xs"
                  >
                    {option.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>

            <AlertDialog
              open={pruneOpen}
              onOpenChange={(open) => {
                if (!pruning) setPruneOpen(open);
              }}
            >
              <AlertDialogTrigger asChild>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="h-8 gap-1.5 rounded-lg text-xs"
                  disabled={pruning || savingRetention || isKeepAll}
                >
                  {pruning ? (
                    <Loader2 aria-hidden="true" className="size-3.5 animate-spin" />
                  ) : (
                    <Trash2 aria-hidden="true" className="size-3.5" />
                  )}
                  Prune old traces now
                </Button>
              </AlertDialogTrigger>
              <AlertDialogContent className="rounded-lg">
                <AlertDialogHeader>
                  <AlertDialogTitle>Prune old traces now?</AlertDialogTitle>
                  <AlertDialogDescription>
                    This permanently deletes all local traces and spans older
                    than {retentionDays} days from your SQLite database. This
                    cannot be undone.
                  </AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter>
                  <AlertDialogCancel disabled={pruning}>Cancel</AlertDialogCancel>
                  <AlertDialogAction
                    variant="destructive"
                    disabled={pruning}
                    onClick={(event) => {
                      event.preventDefault();
                      void handlePruneNow();
                    }}
                  >
                    {pruning ? (
                      <>
                        <Loader2
                          aria-hidden="true"
                          className="size-3.5 animate-spin"
                        />
                        Pruning…
                      </>
                    ) : (
                      "Prune traces"
                    )}
                  </AlertDialogAction>
                </AlertDialogFooter>
              </AlertDialogContent>
            </AlertDialog>
          </div>
        </div>

        {notice ? (
          <p
            role="status"
            className={`rounded-lg border px-3 py-2 text-xs font-medium ${
              notice.tone === "error"
                ? "border-destructive/40 bg-destructive/10 text-destructive"
                : "border-success/40 bg-success/10 text-success"
            }`}
          >
            {notice.text}
          </p>
        ) : null}
      </CardContent>
    </Card>
  );
}
