"use client";

import { useState } from "react";
import { Layers } from "lucide-react";

import {
  PROVIDER_META,
  ProviderLogo,
  type ProviderKey,
} from "@/components/landing/provider-logo";
import { Badge } from "@/components/ui/badge";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import {
  formatTokenCount,
  formatUsd,
} from "@/components/usage/provider-charts";
import type {
  OpenCodeUsage,
  PlanWindow,
  ProviderQuota,
} from "@/lib/queries/provider-quota";
import type { ProviderUsagePoint } from "@/lib/queries/types";
import { cn } from "@/lib/utils";
import { totalTokens } from "@/lib/tokens";
import { providerChartColor } from "@/components/usage/provider-colors";

const PROVIDER_KEYS: readonly { key: ProviderKey; matches: string[] }[] = [
  { key: "claude", matches: ["claude"] },
  { key: "codex", matches: ["codex", "openai"] },
  { key: "antigravity", matches: ["antigravity", "agy"] },
  { key: "gemini", matches: ["gemini"] },
  { key: "opencode", matches: ["opencode"] },
  { key: "cursor", matches: ["cursor"] },
];

function toProviderKey(raw: string): ProviderKey | null {
  const value = raw.trim().toLowerCase();
  for (const entry of PROVIDER_KEYS) {
    if (entry.matches.some((match) => value.includes(match))) return entry.key;
  }
  return null;
}

function canonicalProviderId(raw: string): string {
  const mapped = toProviderKey(raw);
  if (mapped) return mapped;
  return raw.trim().toLowerCase() || "unknown";
}

function providerLabel(raw: string): string {
  const key = toProviderKey(raw);
  if (key) return PROVIDER_META[key].label;
  return raw.trim() || "Unknown provider";
}

interface WindowMetrics {
  costUsd: number;
  tokens: number;
  calls: number;
  sessions: number;
}

function emptyMetrics(): WindowMetrics {
  return { costUsd: 0, tokens: 0, calls: 0, sessions: 0 };
}

function addPointMetrics(target: WindowMetrics, point: ProviderUsagePoint): void {
  target.costUsd += point.costUsd;
  target.tokens += totalTokens(point);
  target.calls += point.calls;
  target.sessions += point.traces;
}

interface MergedProvider {
  id: string;
  rawName: string;
  logoKey: ProviderKey | null;
  fiveHourUsage: WindowMetrics;
  weeklyUsage: WindowMetrics;
  quota: ProviderQuota | null;
}

function mergeProviders(
  windowUsage5h: readonly ProviderUsagePoint[],
  windowUsage7d: readonly ProviderUsagePoint[],
  quotas: Record<string, ProviderQuota>,
  openCodeUsage: OpenCodeUsage | null,
  openCodeCapUsd: number | null,
): MergedProvider[] {
  const map = new Map<string, MergedProvider>();

  const ensure = (rawId: string): MergedProvider => {
    const id = canonicalProviderId(rawId);
    const existing = map.get(id);
    if (existing) return existing;
    const entry: MergedProvider = {
      id,
      rawName: rawId,
      logoKey: toProviderKey(rawId),
      fiveHourUsage: emptyMetrics(),
      weeklyUsage: emptyMetrics(),
      quota: null,
    };
    map.set(id, entry);
    return entry;
  };

  for (const point of windowUsage5h) {
    addPointMetrics(ensure(point.provider).fiveHourUsage, point);
  }

  for (const point of windowUsage7d) {
    addPointMetrics(ensure(point.provider).weeklyUsage, point);
  }

  for (const [providerId, quota] of Object.entries(quotas)) {
    ensure(providerId).quota = quota;
  }

  if (openCodeUsage !== null || openCodeCapUsd !== null) {
    const oc = ensure("opencode");
    if (openCodeUsage !== null) {
      oc.fiveHourUsage = { ...openCodeUsage.fiveHour };
      oc.weeklyUsage = { ...openCodeUsage.weekly };
    }
  }

  const hasReportedQuota = (entry: MergedProvider): boolean =>
    Boolean(
      entry.quota &&
        (entry.quota.fiveHour.usedPercent !== null ||
          entry.quota.weekly.usedPercent !== null),
    );

  return [...map.values()].sort((a, b) => {
    const costDiff = b.weeklyUsage.costUsd - a.weeklyUsage.costUsd;
    if (Math.abs(costDiff) > 1e-9) return costDiff;
    const tokenDiff = b.weeklyUsage.tokens - a.weeklyUsage.tokens;
    if (tokenDiff !== 0) return tokenDiff;
    const quotaDiff = Number(hasReportedQuota(b)) - Number(hasReportedQuota(a));
    if (quotaDiff !== 0) return quotaDiff;
    return providerLabel(a.rawName).localeCompare(providerLabel(b.rawName));
  });
}

function formatPercent(value: number): string {
  const clamped = Math.min(100, Math.max(0, value));
  const rounded = Math.round(clamped * 10) / 10;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
}

function formatResetText(window: PlanWindow, nowMs: number): string {
  if (!window.resetsAt) {
    return window.usedPercent === 0 ? "Window reset" : "Reset time unknown";
  }

  const resetMs = Date.parse(window.resetsAt);
  if (!Number.isFinite(resetMs)) {
    return window.usedPercent === 0 ? "Window reset" : "Reset time unknown";
  }

  const diffMs = resetMs - nowMs;
  if (diffMs <= 0) return "Window reset";

  const totalMinutes = Math.floor(diffMs / 60_000);
  if (totalMinutes < 1) return "Resets in <1m";

  const days = Math.floor(totalMinutes / (60 * 24));
  const hours = Math.floor((totalMinutes % (60 * 24)) / 60);
  const minutes = totalMinutes % 60;

  if (days > 0) {
    return hours > 0 ? `Resets in ${days}d ${hours}h` : `Resets in ${days}d`;
  }
  if (hours > 0) {
    return minutes > 0
      ? `Resets in ${hours}h ${minutes}m`
      : `Resets in ${hours}h`;
  }
  return `Resets in ${minutes}m`;
}

function PlanWindowRow({
  label,
  quotaWindow,
  usage,
  nowMs,
  color,
}: {
  label: string;
  quotaWindow: PlanWindow | null;
  usage: WindowMetrics;
  nowMs: number;
  color: string;
}) {
  const hasQuota = quotaWindow !== null && quotaWindow.usedPercent !== null;

  if (!hasQuota) {
    return (
      <div className="flex flex-col gap-1">
        <div className="flex items-baseline justify-between gap-2">
          <span className="text-xs font-medium text-foreground">{label}</span>
          <span className="text-xs text-muted-foreground">
            No quota reported
          </span>
        </div>
        <p className="text-xs text-muted-foreground tabular-nums">
          {formatUsd(usage.costUsd)} · {formatTokenCount(usage.tokens)} tokens
        </p>
      </div>
    );
  }

  const used = Math.min(100, Math.max(0, quotaWindow.usedPercent ?? 0));
  const remaining = Math.max(0, 100 - used);
  const highUsage = used >= 90;
  const resetText = formatResetText(quotaWindow, nowMs);

  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-xs font-medium text-foreground">{label}</span>
        <span className="font-mono text-xs text-foreground tabular-nums">
          {formatPercent(used)}% used · {formatPercent(remaining)}% left
        </span>
      </div>

      <div
        className="h-1.5 w-full overflow-hidden rounded-full bg-muted"
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(used)}
        aria-label={`${label} plan quota usage`}
      >
        <div
          className={cn(
            "h-full rounded-full transition-[width]",
            highUsage && "bg-destructive",
          )}
          style={{
            width: `${used}%`,
            backgroundColor: highUsage ? undefined : color,
          }}
        />
      </div>

      <div className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5 text-xs text-muted-foreground tabular-nums">
        <span>{resetText}</span>
        <span>
          {formatUsd(usage.costUsd)} · {formatTokenCount(usage.tokens)} tokens
        </span>
      </div>
    </div>
  );
}

function OpenCodeDailyCap({
  todaySpendUsd,
  initialCapUsd,
}: {
  todaySpendUsd: number;
  initialCapUsd: number | null;
}) {
  const [savedCap, setSavedCap] = useState<number | null>(initialCapUsd);
  const [draft, setDraft] = useState<string>(
    initialCapUsd !== null ? String(initialCapUsd) : "",
  );
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function commit(rawValue: string) {
    const trimmed = rawValue.trim();
    let nextCap: number | null = null;

    if (trimmed !== "") {
      const parsed = Number(trimmed);
      if (!Number.isFinite(parsed) || parsed <= 0) {
        setError("Enter a positive dollar amount.");
        return;
      }
      nextCap = Math.round(parsed * 100) / 100;
    }

    if (nextCap === savedCap) {
      setError(null);
      return;
    }

    setSaving(true);
    setError(null);
    try {
      let mergedLimits: Record<string, number> = {};
      try {
        const currentRes = await fetch("/api/settings", { cache: "no-store" });
        if (currentRes.ok) {
          const currentPayload = (await currentRes.json()) as {
            settings?: { providerLimitsUsd?: Record<string, number> };
          };
          if (currentPayload.settings?.providerLimitsUsd) {
            mergedLimits = { ...currentPayload.settings.providerLimitsUsd };
          }
        }
      } catch {
        // Proceed with the OpenCode key only if fetching existing limits fails.
      }

      if (nextCap === null) {
        delete mergedLimits.opencode;
      } else {
        mergedLimits.opencode = nextCap;
      }

      const res = await fetch("/api/settings", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ providerLimitsUsd: mergedLimits }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);

      const payload = (await res.json()) as {
        settings?: { providerLimitsUsd?: Record<string, number> };
      };
      const persisted = payload.settings?.providerLimitsUsd?.opencode ?? null;
      setSavedCap(persisted);
      setDraft(persisted !== null ? String(persisted) : "");
      setSaved(true);
      window.setTimeout(() => {
        setSaved(false);
      }, 1600);
    } catch {
      setError("Could not save");
    } finally {
      setSaving(false);
    }
  }

  const hasCap = savedCap !== null && savedCap > 0;
  const remainingUsd = hasCap ? Math.max(0, savedCap - todaySpendUsd) : 0;
  const overCap = hasCap && todaySpendUsd > savedCap;
  const capPct = hasCap
    ? Math.min(100, Math.max(0, (todaySpendUsd / savedCap) * 100))
    : 0;

  return (
    <div className="flex flex-col gap-2 border-t border-border pt-3">
      <div className="flex items-center gap-2">
        <label
          htmlFor="opencode-daily-cap"
          className="shrink-0 text-xs text-muted-foreground"
        >
          Daily cost cap
        </label>
        <div className="relative ml-auto w-24 shrink-0">
          <span
            aria-hidden="true"
            className="pointer-events-none absolute inset-y-0 left-2.5 flex items-center text-xs text-muted-foreground"
          >
            $
          </span>
          <Input
            id="opencode-daily-cap"
            type="number"
            inputMode="decimal"
            min={0}
            step={1}
            aria-label="Daily cost cap for OpenCode"
            placeholder="No cap"
            value={draft}
            disabled={saving}
            onChange={(event) => setDraft(event.target.value)}
            onBlur={(event) => void commit(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.currentTarget.blur();
              }
              if (event.key === "Escape") {
                setDraft(savedCap !== null ? String(savedCap) : "");
                setError(null);
                event.currentTarget.blur();
              }
            }}
            className="h-8 w-24 pl-5 text-right font-mono text-xs tabular-nums"
          />
        </div>
        <span className="w-12 shrink-0 text-right text-xs text-muted-foreground">
          {saving ? "Saving…" : saved ? "Saved" : "/ day"}
        </span>
      </div>

      {hasCap ? (
        <div className="flex flex-col gap-1.5">
          <div
            className="h-1.5 w-full overflow-hidden rounded-full bg-muted"
            role="progressbar"
            aria-valuemin={0}
            aria-valuemax={Math.round(savedCap)}
            aria-valuenow={Math.round(Math.min(todaySpendUsd, savedCap))}
            aria-label="OpenCode daily spend against cost cap"
          >
            <div
              className={cn(
                "h-full rounded-full transition-[width]",
                overCap || capPct >= 90 ? "bg-destructive" : "bg-primary",
              )}
              style={{ width: `${capPct}%` }}
            />
          </div>
          <div className="flex items-baseline justify-between gap-2 text-xs tabular-nums">
            <span
              className={cn(
                overCap ? "text-destructive" : "text-muted-foreground",
              )}
            >
              {overCap
                ? `${formatUsd(todaySpendUsd - savedCap)} over cap`
                : `${formatUsd(remainingUsd)} left today`}
            </span>
            <span className="text-muted-foreground">
              {formatUsd(todaySpendUsd)} / {formatUsd(savedCap)}
            </span>
          </div>
        </div>
      ) : null}

      {error ? (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  );
}

export interface ProviderPlansGridProps {
  windowUsage5h: readonly ProviderUsagePoint[];
  windowUsage7d: readonly ProviderUsagePoint[];
  quotas: Record<string, ProviderQuota>;
  openCodeUsage: OpenCodeUsage | null;
  openCodeCapUsd: number | null;
  nowIso: string;
}

export function ProviderPlansGrid({
  windowUsage5h,
  windowUsage7d,
  quotas,
  openCodeUsage,
  openCodeCapUsd,
  nowIso,
}: ProviderPlansGridProps) {
  const providers = mergeProviders(
    windowUsage5h,
    windowUsage7d,
    quotas,
    openCodeUsage,
    openCodeCapUsd,
  );

  if (providers.length === 0) return null;

  const parsedNow = Date.parse(nowIso);
  const nowMs = Number.isFinite(parsedNow) ? parsedNow : 0;

  return (
    <section className="flex flex-col gap-3">
      <div className="flex flex-wrap items-baseline justify-between gap-1">
        <h2 className="font-bold">Plan usage</h2>
        <p className="text-xs text-muted-foreground">
          Rolling 5-hour and weekly plan quotas alongside local usage.
        </p>
      </div>

      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        {providers.map((entry) => {
          const hasQuota = Boolean(
            entry.quota &&
              (entry.quota.fiveHour.usedPercent !== null ||
                entry.quota.weekly.usedPercent !== null),
          );
          const isOpenCode = entry.id === "opencode";

          return (
            <Card key={entry.id} className="flex flex-col">
              <CardHeader className="flex flex-row items-start justify-between gap-2 pb-2">
                <div className="flex min-w-0 items-center gap-2.5">
                  <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-muted">
                    {entry.logoKey ? (
                      <ProviderLogo provider={entry.logoKey} size="size-6" />
                    ) : (
                      <Layers
                        aria-hidden="true"
                        className="size-4 text-muted-foreground"
                      />
                    )}
                  </span>
                  <div className="flex min-w-0 flex-col gap-0.5">
                    <CardTitle className="truncate font-sans text-sm font-medium text-foreground">
                      {providerLabel(entry.rawName)}
                    </CardTitle>
                    <p className="text-xs text-muted-foreground tabular-nums">
                      {entry.weeklyUsage.calls.toLocaleString("en-US")} calls ·{" "}
                      {entry.weeklyUsage.sessions.toLocaleString("en-US")}{" "}
                      sessions (7d)
                    </p>
                  </div>
                </div>
                {hasQuota ? (
                  <Badge variant="secondary">Quota</Badge>
                ) : (
                  <Badge variant="outline">Usage only</Badge>
                )}
              </CardHeader>

              <CardContent className="flex flex-col gap-4 pt-1">
                <PlanWindowRow
                  label="5-hour"
                  quotaWindow={entry.quota?.fiveHour ?? null}
                  usage={entry.fiveHourUsage}
                  nowMs={nowMs}
                  color={providerChartColor(entry.rawName)}
                />
                <PlanWindowRow
                  label="Weekly"
                  quotaWindow={entry.quota?.weekly ?? null}
                  usage={entry.weeklyUsage}
                  nowMs={nowMs}
                  color={providerChartColor(entry.rawName)}
                />
                {isOpenCode ? (
                  <OpenCodeDailyCap
                    todaySpendUsd={openCodeUsage?.today.costUsd ?? 0}
                    initialCapUsd={openCodeCapUsd}
                  />
                ) : null}
              </CardContent>
            </Card>
          );
        })}
      </div>
    </section>
  );
}
