"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  Check,
  Copy,
  CopyPlus,
  FileCode2,
  GitCompareArrows,
  Loader2,
  RefreshCw,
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
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { formatRelativeTime } from "@/lib/format";
import type {
  ProviderId,
  ProviderInfo,
  SkillDiffLine,
  SkillMatrixRow,
} from "@/lib/skills/discover";

export interface SkillUsageStat {
  count: number;
  lastUsedAt: string | null;
}

interface ContentResponse {
  skillId: string;
  provider: ProviderId;
  content: string;
  hash: string;
  sizeBytes: number;
  updatedAt: string;
  estimatedTokens: number;
  frontmatterIssues: string[];
  compareProvider?: ProviderId;
  compareContent?: string;
  compareHash?: string;
  compareUpdatedAt?: string;
  compareEstimatedTokens?: number;
  diff?: SkillDiffLine[];
}

export function formatUsageSummary(usage: SkillUsageStat | undefined | null): string {
  if (!usage || usage.count === 0) return "Unused";
  const rel = usage.lastUsedAt ? formatRelativeTime(usage.lastUsedAt) : "";
  return rel && rel !== "—" ? `Used ${usage.count}x · ${rel}` : `Used ${usage.count}x`;
}

function formatDisplayPath(targetPath: string): string {
  const macOrLinux = targetPath.match(/^\/(?:Users|home)\/[^/]+(\/.*)?$/);
  if (macOrLinux) {
    return `~${macOrLinux[1] ?? ""}`;
  }
  const win = targetPath.match(/^[A-Za-z]:\\Users\\[^\\]+(\\.*)?$/);
  if (win) {
    return `~${win[1] ?? ""}`;
  }
  return targetPath;
}

function buildSplitRows(diff: SkillDiffLine[]): Array<{
  left: SkillDiffLine | null;
  right: SkillDiffLine | null;
}> {
  const rows: Array<{ left: SkillDiffLine | null; right: SkillDiffLine | null }> = [];
  let i = 0;
  while (i < diff.length) {
    const line = diff[i];
    if (line.type === "same") {
      rows.push({ left: line, right: line });
      i++;
      continue;
    }

    const removes: SkillDiffLine[] = [];
    const adds: SkillDiffLine[] = [];
    while (i < diff.length && diff[i].type === "remove") {
      removes.push(diff[i++]);
    }
    while (i < diff.length && diff[i].type === "add") {
      adds.push(diff[i++]);
    }
    const maxLen = Math.max(removes.length, adds.length);
    for (let k = 0; k < maxLen; k++) {
      rows.push({
        left: removes[k] ?? null,
        right: adds[k] ?? null,
      });
    }
  }
  return rows;
}

export function SkillInspectorSheet({
  skill,
  providers,
  providerColors,
  usage,
  hasUsageData,
  open,
  onOpenChange,
  onRefresh,
}: {
  skill: SkillMatrixRow | null;
  providers: ProviderInfo[];
  providerColors: Record<ProviderId, string>;
  usage?: SkillUsageStat | null;
  hasUsageData: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onRefresh: () => void;
}) {
  const installedProviders = useMemo(() => {
    if (!skill) return [];
    return providers.filter((p) => skill.providers[p.id]?.installed);
  }, [providers, skill]);

  const [sourceProvider, setSourceProvider] = useState<ProviderId | null>(null);
  const [compareProvider, setCompareProvider] = useState<ProviderId | null>(null);
  const [diffMode, setDiffMode] = useState<"unified" | "split">("unified");
  const [contentData, setContentData] = useState<ContentResponse | null>(null);
  const [loadingContent, setLoadingContent] = useState(false);
  const [contentError, setContentError] = useState<string | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);

  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [actionNotice, setActionNotice] = useState<{
    tone: "success" | "error";
    text: string;
  } | null>(null);
  const [copied, setCopied] = useState(false);

  const [confirmOverwrite, setConfirmOverwrite] = useState<{
    source: ProviderId;
    target: ProviderId;
  } | null>(null);
  const [confirmRemove, setConfirmRemove] = useState<{
    provider: ProviderId;
    label: string;
  } | null>(null);

  const providerLabel = useCallback(
    (pid: ProviderId) => providers.find((p) => p.id === pid)?.label ?? pid,
    [providers],
  );

  const skillId = skill?.id ?? null;

  function handleSourceChange(next: ProviderId) {
    setSourceProvider(next);
    if (compareProvider === next) {
      const alt = installedProviders.find((p) => p.id !== next)?.id ?? null;
      setCompareProvider(alt);
    }
  }

  // Initialize selected source & compare providers when the inspected skill changes.
  useEffect(() => {
    if (!skill) {
      setSourceProvider(null);
      setCompareProvider(null);
      setContentData(null);
      setActionNotice(null);
      return;
    }

    const installedIds = installedProviders.map((p) => p.id);
    if (installedIds.length === 0) {
      setSourceProvider(null);
      setCompareProvider(null);
      return;
    }

    const nextSource = installedIds[0];
    let nextCompare: ProviderId | null = null;

    if (installedIds.length > 1) {
      const sourceHash = skill.providers[nextSource]?.contentHash;
      const driftedPeer = installedIds.find(
        (pid) =>
          pid !== nextSource &&
          skill.providers[pid]?.contentHash !== sourceHash,
      );
      nextCompare =
        driftedPeer ?? installedIds.find((pid) => pid !== nextSource) ?? null;
    }

    setSourceProvider(nextSource);
    setCompareProvider(nextCompare);
    setActionNotice(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [skillId]);

  // Fetch SKILL.md content (and optional comparison diff) from server.
  useEffect(() => {
    if (!open || !skillId || !sourceProvider) return;
    const controller = new AbortController();

    async function load() {
      if (!skillId || !sourceProvider) return;
      setLoadingContent(true);
      setContentError(null);
      try {
        const params = new URLSearchParams({
          skillId,
          provider: sourceProvider,
        });
        if (compareProvider && compareProvider !== sourceProvider) {
          params.set("compareProvider", compareProvider);
        }
        const res = await fetch(`/api/skills/content?${params.toString()}`, {
          cache: "no-store",
          signal: controller.signal,
        });
        const body = await res.json().catch(() => null);
        if (controller.signal.aborted) return;
        if (!res.ok) {
          setContentError(body?.error?.message ?? "Could not read SKILL.md.");
          setContentData(null);
          return;
        }
        setContentData(body as ContentResponse);
      } catch (err) {
        if (controller.signal.aborted) return;
        if (err instanceof DOMException && err.name === "AbortError") return;
        setContentError("Could not reach server to read SKILL.md.");
      } finally {
        if (!controller.signal.aborted) setLoadingContent(false);
      }
    }

    void load();
    return () => {
      controller.abort();
    };
  }, [open, skillId, sourceProvider, compareProvider, reloadNonce]);

  async function handleCopyContent() {
    if (!contentData?.content) return;
    try {
      await navigator.clipboard.writeText(contentData.content);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      setActionNotice({
        tone: "error",
        text: "Clipboard access was blocked by the browser.",
      });
    }
  }

  async function handleSync(
    src: ProviderId,
    target: ProviderId,
    overwrite = false,
  ) {
    if (!skill) return;
    const key = `${overwrite ? "overwrite" : "copy"}:${src}:${target}`;
    setBusyAction(key);
    setActionNotice(null);
    try {
      const res = await fetch("/api/skills/sync", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          skillId: skill.id,
          sourceProvider: src,
          targetProvider: target,
          overwrite,
        }),
      });
      const body = await res.json().catch(() => null);
      if (!res.ok) {
        setActionNotice({
          tone: "error",
          text: body?.error?.message ?? "Skill sync failed.",
        });
        return;
      }
      const displayPath =
        typeof body?.targetPath === "string" && body.targetPath.length > 0
          ? ` (${formatDisplayPath(body.targetPath)})`
          : "";
      setActionNotice({
        tone: "success",
        text: overwrite
          ? `Overwrote "${skill.name}" on ${providerLabel(target)}${displayPath} from ${providerLabel(src)}. Start a new chat or reload the agent to load newly copied skills.`
          : `Copied "${skill.name}" to ${providerLabel(target)}${displayPath}. Start a new chat or reload the agent to load newly copied skills.`,
      });
      setReloadNonce((n) => n + 1);
      onRefresh();
    } catch {
      setActionNotice({ tone: "error", text: "Could not reach server." });
    } finally {
      setBusyAction(null);
      setConfirmOverwrite(null);
    }
  }

  async function handleRemove(provider: ProviderId) {
    if (!skill) return;
    setBusyAction(`remove:${provider}`);
    setActionNotice(null);
    try {
      const res = await fetch("/api/skills/remove", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ skillId: skill.id, provider }),
      });
      const body = await res.json().catch(() => null);
      if (!res.ok) {
        setActionNotice({
          tone: "error",
          text: body?.error?.message ?? "Could not remove skill.",
        });
        return;
      }
      setActionNotice({
        tone: "success",
        text: `Removed "${skill.name}" from ${providerLabel(provider)}.`,
      });
      if (installedProviders.length <= 1) {
        onOpenChange(false);
      } else {
        setReloadNonce((n) => n + 1);
      }
      onRefresh();
    } catch {
      setActionNotice({ tone: "error", text: "Could not reach server." });
    } finally {
      setBusyAction(null);
      setConfirmRemove(null);
    }
  }

  const visibleProviders = useMemo(() => {
    if (!skill) return [];
    return providers.filter((p) => p.detected || skill.providers[p.id]?.installed);
  }, [providers, skill]);

  const splitRows = useMemo(
    () => (contentData?.diff ? buildSplitRows(contentData.diff) : []),
    [contentData?.diff],
  );

  const hashesDiffer =
    Boolean(contentData?.compareHash) &&
    contentData?.hash !== contentData?.compareHash;

  return (
    <>
      <Sheet open={open} onOpenChange={onOpenChange}>
        <SheetContent
          side="right"
          className="flex w-full flex-col gap-0 overflow-hidden rounded-lg border-l bg-background p-0 sm:max-w-3xl"
        >
          {skill ? (
            <>
              <SheetHeader className="border-b bg-card px-5 py-4 pr-12">
                <div className="flex flex-wrap items-center gap-2">
                  <SheetTitle className="font-mono text-base font-semibold">
                    {skill.name}
                  </SheetTitle>
                  <Badge
                    variant="secondary"
                    className="rounded-lg font-mono text-[11px] tabular-nums"
                  >
                    ~{skill.estimatedTokens.toLocaleString()} tok
                  </Badge>
                  {skill.hasDrift ? (
                    <Badge className="rounded-lg border border-warning/40 bg-warning/15 text-[11px] text-warning">
                      <GitCompareArrows className="size-3" />
                      Drift detected
                    </Badge>
                  ) : null}
                  {skill.frontmatterIssues.length > 0 ? (
                    <Badge className="rounded-lg border border-warning/40 bg-warning/10 text-[11px] text-warning">
                      <AlertTriangle className="size-3" />
                      {skill.frontmatterIssues.length} lint{" "}
                      {skill.frontmatterIssues.length === 1 ? "issue" : "issues"}
                    </Badge>
                  ) : null}
                  {hasUsageData ? (
                    <Badge
                      variant="outline"
                      className="rounded-lg text-[11px] font-normal tabular-nums"
                    >
                      {formatUsageSummary(usage)}
                    </Badge>
                  ) : null}
                </div>
                <SheetDescription className="mt-1 text-xs">
                  {skill.description ?? "No description provided in frontmatter."}
                </SheetDescription>
              </SheetHeader>

              <div className="flex-1 space-y-5 overflow-y-auto px-5 py-4">
                {actionNotice ? (
                  <div
                    role="status"
                    className={`rounded-lg border px-3 py-2 text-xs font-medium ${
                      actionNotice.tone === "error"
                        ? "border-destructive/40 bg-destructive/10 text-destructive"
                        : "border-success/40 bg-success/10 text-success"
                    }`}
                  >
                    {actionNotice.text}
                  </div>
                ) : null}

                {/* Frontmatter Lint Warnings */}
                {skill.frontmatterIssues.length > 0 ? (
                  <div className="rounded-lg border border-warning/40 bg-warning/10 p-3">
                    <div className="flex items-center gap-2 text-xs font-semibold text-warning">
                      <AlertTriangle className="size-3.5" />
                      Frontmatter &amp; Prompt Audit
                    </div>
                    <ul className="mt-1.5 list-disc space-y-1 pl-4 text-xs text-foreground/90">
                      {skill.frontmatterIssues.map((issue) => (
                        <li key={issue}>{issue}</li>
                      ))}
                    </ul>
                  </div>
                ) : null}

                {/* Provider Status & Actions */}
                <section className="space-y-2">
                  <h3 className="text-xs font-bold uppercase tracking-wider text-muted-foreground">
                    Provider Installations ({skill.installedCount})
                  </h3>
                  <div className="divide-y overflow-hidden rounded-lg border">
                    {visibleProviders.map((p) => {
                      const st = skill.providers[p.id];
                      const isInstalled = st?.installed;
                      const copySource =
                        sourceProvider ?? installedProviders[0]?.id ?? null;
                      const canCopyHere =
                        !isInstalled && p.id !== "workspace" && copySource !== null;
                      const canRemove = isInstalled && p.id !== "workspace";
                      const canOverwriteHere =
                        isInstalled &&
                        p.id !== "workspace" &&
                        skill.hasDrift &&
                        sourceProvider !== null &&
                        sourceProvider !== p.id &&
                        skill.providers[sourceProvider]?.contentHash !==
                          st?.contentHash;

                      return (
                        <div
                          key={p.id}
                          className="flex flex-wrap items-center justify-between gap-2 bg-card px-3 py-2.5 text-xs"
                        >
                          <div className="min-w-0 space-y-0.5">
                            <div className="flex items-center gap-2">
                              <span
                                aria-hidden="true"
                                className="inline-block size-2 shrink-0 rounded-full"
                                style={{
                                  backgroundColor: isInstalled
                                    ? providerColors[p.id]
                                    : "var(--muted-foreground)",
                                  opacity: isInstalled ? 1 : 0.35,
                                }}
                              />
                              <span className="font-medium text-foreground">
                                {p.label}
                              </span>
                              {isInstalled ? (
                                <>
                                  <Badge
                                    variant="secondary"
                                    className="h-4 rounded-lg px-1.5 text-[10px]"
                                  >
                                    Installed
                                  </Badge>
                                  {st.isSymlink ? (
                                    <Badge
                                      variant="outline"
                                      title={
                                        st.sourcePath
                                          ? `Symlinked skill (${formatDisplayPath(st.sourcePath)})`
                                          : "Symlinked skill"
                                      }
                                      className="h-4 rounded-lg px-1.5 text-[10px] font-normal text-muted-foreground"
                                    >
                                      Symlink
                                    </Badge>
                                  ) : null}
                                </>
                              ) : (
                                <span className="text-[11px] text-muted-foreground">
                                  Missing
                                </span>
                              )}
                            </div>
                            {isInstalled ? (
                              <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 pl-4 font-mono text-[11px] text-muted-foreground tabular-nums">
                                {st.estimatedTokens != null ? (
                                  <span>~{st.estimatedTokens} tok</span>
                                ) : null}
                                {st.sizeBytes != null ? (
                                  <span>{st.sizeBytes.toLocaleString()} B</span>
                                ) : null}
                                {st.contentHash ? (
                                  <span title={st.contentHash}>
                                    sha256:{st.contentHash.slice(0, 8)}
                                  </span>
                                ) : null}
                                {st.updatedAt ? (
                                  <span title={st.updatedAt}>
                                    {formatRelativeTime(st.updatedAt)}
                                  </span>
                                ) : null}
                                {st.isSymlink && st.sourcePath ? (
                                  <span
                                    title={st.sourcePath}
                                    className="max-w-[280px] truncate"
                                  >
                                    {formatDisplayPath(st.sourcePath)}
                                  </span>
                                ) : null}
                              </div>
                            ) : null}
                          </div>

                          <div className="flex items-center gap-1.5">
                            {canCopyHere ? (
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                className="rounded-lg text-xs"
                                disabled={busyAction !== null}
                                onClick={() => handleSync(copySource, p.id, false)}
                              >
                                {busyAction === `copy:${copySource}:${p.id}` ? (
                                  <Loader2 className="size-3 animate-spin" />
                                ) : (
                                  <CopyPlus className="size-3" />
                                )}
                                Copy here
                              </Button>
                            ) : null}

                            {canOverwriteHere && sourceProvider ? (
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                className="rounded-lg border-warning/50 text-xs text-warning hover:bg-warning/10"
                                disabled={busyAction !== null}
                                onClick={() =>
                                  setConfirmOverwrite({
                                    source: sourceProvider,
                                    target: p.id,
                                  })
                                }
                              >
                                <RefreshCw className="size-3" />
                                Overwrite
                              </Button>
                            ) : null}

                            {canRemove ? (
                              <Button
                                type="button"
                                size="sm"
                                variant="ghost"
                                className="rounded-lg text-xs text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                                disabled={busyAction !== null}
                                title={`Remove "${skill.name}" from ${p.label}`}
                                onClick={() =>
                                  setConfirmRemove({
                                    provider: p.id,
                                    label: p.label,
                                  })
                                }
                              >
                                <Trash2 className="size-3" />
                                Remove
                              </Button>
                            ) : null}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </section>

                {/* Drift Diff Viewer */}
                {skill.hasDrift && installedProviders.length >= 2 ? (
                  <section className="space-y-2.5 rounded-lg border bg-card p-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <GitCompareArrows className="size-4 text-warning" />
                        <h3 className="text-xs font-bold uppercase tracking-wider text-foreground">
                          Drift Comparison
                        </h3>
                      </div>
                      <div className="flex items-center gap-1.5">
                        <Button
                          type="button"
                          size="sm"
                          variant={diffMode === "unified" ? "default" : "outline"}
                          className="rounded-lg text-xs"
                          onClick={() => setDiffMode("unified")}
                        >
                          Unified
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant={diffMode === "split" ? "default" : "outline"}
                          className="rounded-lg text-xs"
                          onClick={() => setDiffMode("split")}
                        >
                          Side-by-side
                        </Button>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      <span className="text-muted-foreground">Source (-):</span>
                      <Select
                        value={sourceProvider ?? ""}
                        onValueChange={(v) => handleSourceChange(v as ProviderId)}
                      >
                        <SelectTrigger
                          size="sm"
                          className="rounded-lg text-xs"
                          aria-label="Select left provider for diff"
                        >
                          <SelectValue placeholder="Source" />
                        </SelectTrigger>
                        <SelectContent className="rounded-lg">
                          {installedProviders.map((p) => (
                            <SelectItem
                              key={p.id}
                              value={p.id}
                              className="rounded-lg text-xs"
                            >
                              {p.label}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>

                      <span className="text-muted-foreground">Target (+):</span>
                      <Select
                        value={compareProvider ?? ""}
                        onValueChange={(v) => setCompareProvider(v as ProviderId)}
                      >
                        <SelectTrigger
                          size="sm"
                          className="rounded-lg text-xs"
                          aria-label="Select right provider for diff"
                        >
                          <SelectValue placeholder="Target" />
                        </SelectTrigger>
                        <SelectContent className="rounded-lg">
                          {installedProviders
                            .filter((p) => p.id !== sourceProvider)
                            .map((p) => (
                              <SelectItem
                                key={p.id}
                                value={p.id}
                                className="rounded-lg text-xs"
                              >
                                {p.label}
                              </SelectItem>
                            ))}
                        </SelectContent>
                      </Select>

                      {sourceProvider &&
                      compareProvider &&
                      compareProvider !== "workspace" &&
                      hashesDiffer ? (
                        <Button
                          type="button"
                          size="xs"
                          className="ml-auto rounded-lg"
                          disabled={busyAction !== null}
                          onClick={() =>
                            setConfirmOverwrite({
                              source: sourceProvider,
                              target: compareProvider,
                            })
                          }
                        >
                          <RefreshCw className="size-3" />
                          Overwrite {providerLabel(compareProvider)} with{" "}
                          {providerLabel(sourceProvider)}
                        </Button>
                      ) : null}
                    </div>

                    {loadingContent ? (
                      <div className="flex items-center gap-2 py-6 text-xs text-muted-foreground">
                        <Loader2 className="size-3.5 animate-spin" />
                        Computing line diff…
                      </div>
                    ) : !hashesDiffer ? (
                      <p className="rounded-md border bg-muted/30 px-3 py-2 text-xs text-muted-foreground">
                        The selected provider pair has identical normalized
                        content. Pick another provider above to view differences.
                      </p>
                    ) : contentData?.diff ? (
                      diffMode === "unified" ? (
                        <div className="max-h-72 overflow-auto rounded-md border bg-muted/20 font-mono text-[11px] leading-5">
                          {contentData.diff.map((d, idx) => (
                            <div
                              key={idx}
                              className={
                                d.type === "add"
                                  ? "bg-success/15 text-foreground"
                                  : d.type === "remove"
                                    ? "bg-destructive/15 text-foreground"
                                    : "text-muted-foreground"
                              }
                            >
                              <span className="inline-block w-6 select-none border-r px-1.5 text-center opacity-75">
                                {d.type === "add"
                                  ? "+"
                                  : d.type === "remove"
                                    ? "-"
                                    : " "}
                              </span>
                              <span className="whitespace-pre-wrap break-all px-2">
                                {d.line || " "}
                              </span>
                            </div>
                          ))}
                        </div>
                      ) : (
                        <div className="max-h-72 overflow-auto rounded-md border bg-muted/20 font-mono text-[11px] leading-5">
                          <div className="sticky top-0 grid grid-cols-1 border-b bg-card text-[10px] font-semibold uppercase tracking-wider text-muted-foreground md:grid-cols-2">
                            <div className="border-b px-2 py-1 md:border-b-0 md:border-r">
                              {sourceProvider ? providerLabel(sourceProvider) : "Left"}
                            </div>
                            <div className="px-2 py-1">
                              {compareProvider
                                ? providerLabel(compareProvider)
                                : "Right"}
                            </div>
                          </div>
                          {splitRows.map((row, idx) => (
                            <div key={idx} className="grid grid-cols-1 border-b border-border/40 md:grid-cols-2">
                              <div
                                className={`border-b px-2 whitespace-pre-wrap break-all md:border-b-0 md:border-r ${
                                  row.left?.type === "remove"
                                    ? "bg-destructive/15 text-foreground"
                                    : row.left
                                      ? "text-muted-foreground"
                                      : "bg-muted/30"
                                }`}
                              >
                                {row.left ? row.left.line || " " : ""}
                              </div>
                              <div
                                className={`px-2 whitespace-pre-wrap break-all ${
                                  row.right?.type === "add"
                                    ? "bg-success/15 text-foreground"
                                    : row.right
                                      ? "text-muted-foreground"
                                      : "bg-muted/30"
                                }`}
                              >
                                {row.right ? row.right.line || " " : ""}
                              </div>
                            </div>
                          ))}
                        </div>
                      )
                    ) : null}
                  </section>
                ) : null}

                {/* Full SKILL.md Preview */}
                <section className="space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <FileCode2 className="size-4 text-primary" />
                      <h3 className="text-xs font-bold uppercase tracking-wider text-muted-foreground">
                        SKILL.md Preview
                      </h3>
                    </div>
                    <div className="flex items-center gap-2">
                      {installedProviders.length > 1 ? (
                        <Select
                          value={sourceProvider ?? ""}
                          onValueChange={(v) => handleSourceChange(v as ProviderId)}
                        >
                          <SelectTrigger
                            size="sm"
                            className="rounded-lg text-xs"
                            aria-label="Select provider for SKILL.md preview"
                          >
                            <SelectValue placeholder="Provider" />
                          </SelectTrigger>
                          <SelectContent className="rounded-lg">
                            {installedProviders.map((p) => (
                              <SelectItem
                                key={p.id}
                                value={p.id}
                                className="rounded-lg text-xs"
                              >
                                {p.label}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      ) : null}
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        className="rounded-lg text-xs"
                        disabled={!contentData?.content}
                        onClick={handleCopyContent}
                      >
                        {copied ? (
                          <Check className="size-3 text-success" />
                        ) : (
                          <Copy className="size-3" />
                        )}
                        {copied ? "Copied" : "Copy"}
                      </Button>
                    </div>
                  </div>

                  {loadingContent && !contentData ? (
                    <div className="flex items-center gap-2 rounded-lg border p-4 text-xs text-muted-foreground">
                      <Loader2 className="size-3.5 animate-spin" />
                      Loading SKILL.md…
                    </div>
                  ) : contentError ? (
                    <div className="rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-xs text-destructive">
                      {contentError}
                    </div>
                  ) : contentData ? (
                    <div className="overflow-hidden rounded-lg border bg-card">
                      <div className="flex flex-wrap items-center justify-between gap-2 border-b bg-muted/40 px-3 py-1.5 font-mono text-[11px] text-muted-foreground">
                        <span>
                          {providerLabel(contentData.provider)} · ~
                          {contentData.estimatedTokens.toLocaleString()} tok ·{" "}
                          {contentData.sizeBytes.toLocaleString()} B
                        </span>
                        <span>sha256:{contentData.hash.slice(0, 12)}</span>
                      </div>
                      <pre className="max-h-96 overflow-auto p-3 font-mono text-xs leading-relaxed whitespace-pre-wrap break-words text-foreground">
                        {contentData.content}
                      </pre>
                    </div>
                  ) : null}
                </section>
              </div>
            </>
          ) : null}
        </SheetContent>
      </Sheet>

      {/* Overwrite Confirmation Dialog */}
      <AlertDialog
        open={confirmOverwrite !== null}
        onOpenChange={(next) => {
          if (!next) setConfirmOverwrite(null);
        }}
      >
        <AlertDialogContent className="rounded-lg">
          <AlertDialogHeader>
            <AlertDialogTitle>Overwrite local skill?</AlertDialogTitle>
            <AlertDialogDescription>
              {confirmOverwrite && skill
                ? `Replace "${skill.name}" in ${providerLabel(confirmOverwrite.target)} with the version from ${providerLabel(confirmOverwrite.source)}? Local edits in ${providerLabel(confirmOverwrite.target)} will be replaced.`
                : null}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter className="rounded-lg">
            <AlertDialogCancel className="rounded-lg">Cancel</AlertDialogCancel>
            <AlertDialogAction
              className="rounded-lg"
              disabled={busyAction !== null}
              onClick={() => {
                if (confirmOverwrite) {
                  void handleSync(
                    confirmOverwrite.source,
                    confirmOverwrite.target,
                    true,
                  );
                }
              }}
            >
              Overwrite target
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Safe Removal Confirmation Dialog */}
      <AlertDialog
        open={confirmRemove !== null}
        onOpenChange={(next) => {
          if (!next) setConfirmRemove(null);
        }}
      >
        <AlertDialogContent className="rounded-lg">
          <AlertDialogHeader>
            <AlertDialogTitle>Remove skill from provider?</AlertDialogTitle>
            <AlertDialogDescription>
              {confirmRemove && skill
                ? `Delete "${skill.name}" from ${confirmRemove.label}? Other installed copies on other providers will not be affected.`
                : null}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter className="rounded-lg">
            <AlertDialogCancel className="rounded-lg">Cancel</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              className="rounded-lg"
              disabled={busyAction !== null}
              onClick={() => {
                if (confirmRemove) {
                  void handleRemove(confirmRemove.provider);
                }
              }}
            >
              Remove skill
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
