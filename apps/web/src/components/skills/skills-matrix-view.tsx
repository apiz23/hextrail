"use client";

import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";
import {
  AlertTriangle,
  ArrowRight,
  ArrowUpDown,
  CheckCircle2,
  CopyPlus,
  Cpu,
  FileCode2,
  GitCompareArrows,
  Loader2,
  Minus,
  Plus,
  Puzzle,
  Search,
  Sparkles,
} from "lucide-react";
import { Bar, BarChart, CartesianGrid, Cell, XAxis, YAxis } from "recharts";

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
  ChartContainer,
  ChartTooltip,
  ChartTooltipContent,
  type ChartConfig,
} from "@/components/ui/chart";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { RefreshButton } from "@/components/states/refresh-button";
import { StatePanel } from "@/components/states/state-panel";
import { SyncLocalButton } from "@/components/overview/sync-local-button";
import {
  AddSkillSheet,
  type AddSkillCreatedResult,
} from "@/components/skills/add-skill-sheet";
import {
  SkillInspectorSheet,
  formatUsageSummary,
  type SkillUsageStat,
} from "@/components/skills/skill-inspector-sheet";
import { providerChartColor } from "@/components/usage/provider-colors";
import type {
  ProviderId,
  SkillsDiscoveryResult,
} from "@/lib/skills/discover";

const PROVIDER_COLORS: Record<ProviderId, string> = {
  claude: providerChartColor("claude"),
  codex: providerChartColor("codex"),
  antigravity: providerChartColor("antigravity"),
  agents: providerChartColor("gemini"),
  cursor: providerChartColor("cursor"),
  opencode: providerChartColor("opencode"),
  workspace: "var(--muted-foreground)",
};

const chartConfig = {
  skillCount: {
    label: "Installed skills",
    color: "var(--chart-1)",
  },
} satisfies ChartConfig;

type SortKey = "default" | "name" | "drift" | "missing" | "tokens" | "usage";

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

const SORT_OPTIONS: readonly { value: SortKey; label: string }[] = [
  { value: "default", label: "Default" },
  { value: "name", label: "Name (A–Z)" },
  { value: "drift", label: "Drift first" },
  { value: "missing", label: "Most missing" },
  { value: "tokens", label: "Largest footprint" },
  { value: "usage", label: "Most used" },
];

export function SkillsMatrixView({
  discovery,
  skillUsage,
}: {
  discovery: SkillsDiscoveryResult;
  skillUsage?: Record<string, SkillUsageStat>;
}) {
  const router = useRouter();
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<"all" | "missing" | "drifted" | "synced">(
    "all",
  );
  const [sort, setSort] = useState<SortKey>("default");
  const [syncingKey, setSyncingKey] = useState<string | null>(null);
  const [bulkSyncing, setBulkSyncing] = useState(false);
  const [syncNotice, setSyncNotice] = useState<{
    tone: "success" | "error";
    text: string;
  } | null>(null);
  const [selectedSkillId, setSelectedSkillId] = useState<string | null>(null);
  const [addSkillOpen, setAddSkillOpen] = useState(false);

  const activeProviders = useMemo(
    () => discovery.providers.filter((p) => p.detected),
    [discovery.providers],
  );

  const syncableProviders = useMemo(
    () => activeProviders.filter((p) => p.id !== "workspace"),
    [activeProviders],
  );

  const [bulkTarget, setBulkTarget] = useState<ProviderId | "">(() => {
    const withGaps = syncableProviders.find((p) =>
      discovery.skills.some(
        (s) => !s.providers[p.id]?.installed && s.installedCount > 0,
      ),
    );
    return withGaps?.id ?? syncableProviders[0]?.id ?? "";
  });

  const resolvedBulkTarget = useMemo(() => {
    if (
      bulkTarget &&
      syncableProviders.some((p) => p.id === bulkTarget)
    ) {
      return bulkTarget;
    }
    return syncableProviders[0]?.id ?? "";
  }, [bulkTarget, syncableProviders]);

  const missingOnBulkTarget = useMemo(() => {
    if (!resolvedBulkTarget) return 0;
    return discovery.skills.filter(
      (s) =>
        !s.providers[resolvedBulkTarget]?.installed && s.installedCount > 0,
    ).length;
  }, [discovery.skills, resolvedBulkTarget]);

  async function onSyncSkill(
    skillId: string,
    skillName: string,
    sourceProvider: ProviderId,
    targetProvider: ProviderId,
    targetLabel: string,
  ) {
    const key = `${skillId}:${targetProvider}`;
    setSyncingKey(key);
    setSyncNotice(null);
    try {
      const res = await fetch("/api/skills/sync", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ skillId, sourceProvider, targetProvider }),
      });
      const body = await res.json().catch(() => null);
      if (!res.ok) {
        setSyncNotice({
          tone: "error",
          text: body?.error?.message ?? `Could not copy ${skillName}.`,
        });
        return;
      }
      const displayPath =
        typeof body?.targetPath === "string" && body.targetPath.length > 0
          ? ` (${formatDisplayPath(body.targetPath)})`
          : "";
      setSyncNotice({
        tone: "success",
        text: `Copied "${skillName}" to ${targetLabel}${displayPath}. Start a new chat or reload the agent to load newly copied skills.`,
      });
      router.refresh();
    } catch {
      setSyncNotice({ tone: "error", text: "Could not reach server." });
    } finally {
      setSyncingKey(null);
    }
  }

  function handleSkillCreated(result: AddSkillCreatedResult) {
    const details: string[] = [];
    if (result.skippedCount > 0) {
      details.push(`${result.skippedCount} skipped`);
    }
    if (result.errorCount > 0) {
      details.push(
        `${result.errorCount} error${result.errorCount === 1 ? "" : "s"}`,
      );
    }
    const detailPart = details.length > 0 ? ` (${details.join(", ")})` : "";
    const errorSuffix =
      result.errorMessages && result.errorMessages.length > 0
        ? ` Issues: ${result.errorMessages.join("; ")}.`
        : "";
    setSyncNotice({
      tone: "success",
      text: `Created "${result.skillName}" in ${result.createdCount} provider${
        result.createdCount === 1 ? "" : "s"
      }${detailPart}.${errorSuffix} Start a new chat or reload the agent to load newly created skills.`,
    });
    router.refresh();
  }

  async function onBulkSync() {
    if (!resolvedBulkTarget) return;
    const targetLabel =
      syncableProviders.find((p) => p.id === resolvedBulkTarget)?.label ??
      resolvedBulkTarget;
    setBulkSyncing(true);
    setSyncNotice(null);
    try {
      const res = await fetch("/api/skills/sync", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mode: "bulk",
          targetProvider: resolvedBulkTarget,
        }),
      });
      const body = await res.json().catch(() => null);
      if (!res.ok) {
        setSyncNotice({
          tone: "error",
          text: body?.error?.message ?? `Bulk sync to ${targetLabel} failed.`,
        });
        return;
      }
      const syncedCount = Array.isArray(body?.synced) ? body.synced.length : 0;
      const skippedCount = Array.isArray(body?.skipped) ? body.skipped.length : 0;
      const errorCount = Array.isArray(body?.errors) ? body.errors.length : 0;
      const reloadHint =
        syncedCount > 0
          ? " Start a new chat or reload the agent to load newly copied skills."
          : "";
      setSyncNotice({
        tone: errorCount > 0 && syncedCount === 0 ? "error" : "success",
        text: `Bulk sync to ${targetLabel}: ${syncedCount} synced, ${skippedCount} skipped${
          errorCount > 0 ? `, ${errorCount} errors` : ""
        }.${reloadHint}`,
      });
      router.refresh();
    } catch {
      setSyncNotice({ tone: "error", text: "Could not reach server." });
    } finally {
      setBulkSyncing(false);
    }
  }

  const missingCount = useMemo(
    () =>
      discovery.skills.filter((s) => s.missingProviders.length > 0).length,
    [discovery.skills],
  );
  const driftedCount = useMemo(
    () => discovery.skills.filter((s) => s.hasDrift).length,
    [discovery.skills],
  );
  const syncedCount = useMemo(
    () =>
      discovery.skills.filter((s) => s.missingProviders.length === 0).length,
    [discovery.skills],
  );

  const filteredSkills = useMemo(() => {
    const q = query.trim().toLowerCase();
    return discovery.skills.filter((skill) => {
      if (filter === "missing" && skill.missingProviders.length === 0) {
        return false;
      }
      if (filter === "drifted" && !skill.hasDrift) {
        return false;
      }
      if (filter === "synced" && skill.missingProviders.length > 0) {
        return false;
      }
      if (!q) return true;
      return (
        skill.name.toLowerCase().includes(q) ||
        skill.id.toLowerCase().includes(q) ||
        (skill.description?.toLowerCase().includes(q) ?? false)
      );
    });
  }, [discovery.skills, filter, query]);

  const usageFor = (skill: { id: string; name: string }) =>
    skillUsage?.[skill.id] ?? skillUsage?.[skill.name];

  const visibleSkills = useMemo(() => {
    const list = [...filteredSkills];
    switch (sort) {
      case "name":
        return list.sort((a, b) => a.name.localeCompare(b.name));
      case "drift":
        return list.sort(
          (a, b) =>
            Number(b.hasDrift) - Number(a.hasDrift) ||
            b.missingProviders.length - a.missingProviders.length ||
            a.name.localeCompare(b.name),
        );
      case "missing":
        return list.sort(
          (a, b) =>
            b.missingProviders.length - a.missingProviders.length ||
            a.name.localeCompare(b.name),
        );
      case "tokens":
        return list.sort((a, b) => b.estimatedTokens - a.estimatedTokens);
      case "usage":
        return list.sort(
          (a, b) =>
            (skillUsage?.[b.id]?.count ?? skillUsage?.[b.name]?.count ?? 0) -
            (skillUsage?.[a.id]?.count ?? skillUsage?.[a.name]?.count ?? 0),
        );
      default:
        return list;
    }
  }, [filteredSkills, sort, skillUsage]);

  const selectedSkill = useMemo(
    () =>
      selectedSkillId
        ? discovery.skills.find((s) => s.id === selectedSkillId) ?? null
        : null,
    [discovery.skills, selectedSkillId],
  );

  const hasUsageData = skillUsage !== undefined;

  const kpis = [
    {
      label: "Detected providers",
      value: discovery.summary.detectedProviders,
      hint: activeProviders.map((p) => p.label).join(", ") || "None detected",
      icon: Cpu,
      highlight: false,
    },
    {
      label: "Unique skills",
      value: discovery.summary.totalUniqueSkills,
      hint: `${discovery.summary.providerOnly} single-provider only`,
      icon: Puzzle,
      highlight: false,
    },
    {
      label: "Synced across all",
      value: discovery.summary.syncedAcrossAll,
      hint: "Present on every detected provider",
      icon: Sparkles,
      highlight: false,
    },
    {
      label: "Drifted skills",
      value: discovery.summary.driftedSkills,
      hint:
        discovery.summary.driftedSkills > 0
          ? "Content hash differs across providers"
          : "All shared copies match",
      icon: GitCompareArrows,
      highlight: discovery.summary.driftedSkills > 0,
    },
    {
      label: "Prompt footprint",
      value: `~${discovery.summary.totalPromptTokens.toLocaleString()}`,
      hint: "Estimated SKILL.md tokens across library",
      icon: FileCode2,
      highlight: false,
    },
  ];

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-1">
          <h1 className="text-2xl font-extrabold tracking-tight">
            Providers &amp; Skills Hub
          </h1>
          <p className="text-sm text-muted-foreground">
            Inspect SKILL.md definitions, audit frontmatter &amp; token
            footprint, detect drift across providers, and sync skills locally.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="default"
            size="sm"
            className="h-9 gap-1.5 rounded-lg text-xs"
            onClick={() => setAddSkillOpen(true)}
          >
            <Plus aria-hidden="true" className="size-3.5" />
            Add skill
          </Button>
          <SyncLocalButton variant="outline" label="Sync sessions to Traces" />
          <RefreshButton label="Rescan" />
        </div>
      </div>

      {/* KPI Cards */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5">
        {kpis.map((card) => {
          const Icon = card.icon;
          return (
            <Card key={card.label} className="rounded-lg">
              <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
                <CardTitle className="font-sans text-sm font-medium text-muted-foreground">
                  {card.label}
                </CardTitle>
                <Icon
                  aria-hidden="true"
                  className={`size-4 ${
                    card.highlight ? "text-warning" : "text-muted-foreground"
                  }`}
                />
              </CardHeader>
              <CardContent>
                <div
                  className={`text-2xl font-semibold tracking-tight tabular-nums ${
                    card.highlight ? "text-warning" : ""
                  }`}
                >
                  {card.value}
                </div>
                <p className="mt-1 truncate text-xs text-muted-foreground">
                  {card.hint}
                </p>
              </CardContent>
            </Card>
          );
        })}
      </div>

      {/* Chart + Provider badges */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        <Card className="rounded-lg lg:col-span-2">
          <CardHeader className="pb-2">
            <CardTitle>Skills per provider</CardTitle>
            <CardDescription>
              Read-only local scan of standard skill folders (~/.claude,
              ~/.codex, ~/.agents, ~/.gemini/config/skills, Cursor, OpenCode).
            </CardDescription>
          </CardHeader>
          <CardContent className="pt-2">
            {activeProviders.length === 0 ? (
              <div className="flex h-48 items-center justify-center text-xs text-muted-foreground">
                No local AI provider folders detected
              </div>
            ) : (
              <ChartContainer config={chartConfig} className="h-52 w-full">
                <BarChart
                  data={activeProviders}
                  margin={{ top: 8, right: 8, left: 0, bottom: 0 }}
                >
                  <CartesianGrid vertical={false} strokeDasharray="3 3" />
                  <XAxis
                    dataKey="label"
                    tickLine={false}
                    axisLine={false}
                    tickMargin={8}
                    fontSize={11}
                  />
                  <YAxis
                    tickLine={false}
                    axisLine={false}
                    width={32}
                    allowDecimals={false}
                    fontSize={11}
                  />
                  <ChartTooltip
                    cursor={{ fill: "var(--muted)", opacity: 0.35 }}
                    content={<ChartTooltipContent />}
                  />
                  <Bar dataKey="skillCount" radius={[4, 4, 0, 0]} maxBarSize={48}>
                    {activeProviders.map((p) => (
                      <Cell key={p.id} fill={PROVIDER_COLORS[p.id]} />
                    ))}
                  </Bar>
                </BarChart>
              </ChartContainer>
            )}
          </CardContent>
        </Card>

        <Card className="rounded-lg">
          <CardHeader className="pb-2">
            <CardTitle>Detected providers</CardTitle>
            <CardDescription>
              Status of local agent configs on this PC.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-2 pt-2">
            {discovery.providers.map((p) => (
              <div
                key={p.id}
                className="flex items-center justify-between gap-2 rounded-lg border px-3 py-2 text-xs"
              >
                <div className="flex items-center gap-2">
                  <span
                    aria-hidden="true"
                    className="inline-block size-2 rounded-full"
                    style={{
                      backgroundColor: p.detected
                        ? PROVIDER_COLORS[p.id]
                        : "var(--muted-foreground)",
                      opacity: p.detected ? 1 : 0.35,
                    }}
                  />
                  <span className="font-medium text-foreground">{p.label}</span>
                </div>
                {p.detected ? (
                  <Badge variant="secondary" className="rounded-lg tabular-nums">
                    {p.skillCount} skill{p.skillCount === 1 ? "" : "s"}
                  </Badge>
                ) : (
                  <span className="text-muted-foreground">Not found</span>
                )}
              </div>
            ))}
          </CardContent>
        </Card>
      </div>

      {/* Bulk Sync Bar */}
      {syncableProviders.length > 0 && discovery.skills.length > 0 ? (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border bg-card px-4 py-3">
          <div className="space-y-0.5">
            <p className="text-xs font-semibold uppercase tracking-wider text-foreground">
              Bulk Sync
            </p>
            <p className="text-xs text-muted-foreground">
              Non-destructively copy all missing skills into a detected provider
              (existing copies are never overwritten).
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Select
              value={resolvedBulkTarget}
              onValueChange={(v) => setBulkTarget(v as ProviderId)}
            >
              <SelectTrigger
                size="sm"
                className="h-8 rounded-lg text-xs"
                aria-label="Select target provider for bulk sync"
              >
                <SelectValue placeholder="Target provider" />
              </SelectTrigger>
              <SelectContent className="rounded-lg">
                {syncableProviders.map((p) => (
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
            <Button
              type="button"
              size="sm"
              className="h-8 rounded-lg text-xs"
              disabled={
                bulkSyncing ||
                !resolvedBulkTarget ||
                missingOnBulkTarget === 0
              }
              onClick={onBulkSync}
            >
              {bulkSyncing ? (
                <Loader2 className="size-3.5 animate-spin" />
              ) : (
                <CopyPlus className="size-3.5" />
              )}
              Sync all missing to{" "}
              {syncableProviders.find((p) => p.id === resolvedBulkTarget)
                ?.label ?? resolvedBulkTarget}{" "}
              ({missingOnBulkTarget})
            </Button>
          </div>
        </div>
      ) : null}

      {/* Provider x Skills Matrix */}
      <Card className="rounded-lg">
        <CardHeader className="flex flex-col gap-3 space-y-0 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <CardTitle>Skill matrix by provider</CardTitle>
            <CardDescription>
              Select any skill to inspect SKILL.md, review frontmatter lints,
              compare drifted versions, or remove a copy.
            </CardDescription>
            {syncNotice ? (
              <p
                className={`mt-1.5 text-xs font-medium ${
                  syncNotice.tone === "error"
                    ? "text-destructive"
                    : "text-success"
                }`}
                role="status"
              >
                {syncNotice.text}
              </p>
            ) : null}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative w-52">
              <Search
                aria-hidden="true"
                className="pointer-events-none absolute left-2.5 top-2.5 size-3.5 text-muted-foreground"
              />
              <Input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search skills…"
                aria-label="Search skills"
                className="h-8 rounded-lg pl-8 text-xs"
              />
            </div>
            <div className="max-w-full overflow-x-auto overflow-y-hidden">
              <Tabs
                value={filter}
                onValueChange={(v) =>
                  setFilter(v as "all" | "missing" | "drifted" | "synced")
                }
              >
                <TabsList className="h-8 rounded-lg">
                  <TabsTrigger value="all" className="rounded-lg px-2.5 text-xs">
                    All ({discovery.skills.length})
                  </TabsTrigger>
                  <TabsTrigger
                    value="missing"
                    className="rounded-lg px-2.5 text-xs"
                  >
                    Missing ({missingCount})
                  </TabsTrigger>
                  <TabsTrigger
                    value="drifted"
                    className="rounded-lg px-2.5 text-xs"
                  >
                    Drifted ({driftedCount})
                  </TabsTrigger>
                  <TabsTrigger
                    value="synced"
                    className="rounded-lg px-2.5 text-xs"
                  >
                    Synced ({syncedCount})
                  </TabsTrigger>
                </TabsList>
              </Tabs>
            </div>
            <Select
              value={sort}
              onValueChange={(value) => setSort(value as SortKey)}
            >
              <SelectTrigger
                size="sm"
                className="h-8 w-44 rounded-lg text-xs"
                aria-label="Sort skills"
              >
                <ArrowUpDown aria-hidden="true" className="size-3.5" />
                <SelectValue placeholder="Sort" />
              </SelectTrigger>
              <SelectContent className="rounded-lg">
                {SORT_OPTIONS.map((option) => (
                  <SelectItem
                    key={option.value}
                    value={option.value}
                    className="text-xs"
                  >
                    {option.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </CardHeader>
        <CardContent>
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-[11px] text-muted-foreground">
            <span>
              Showing{" "}
              <span className="font-medium text-foreground">
                {visibleSkills.length}
              </span>{" "}
              of {discovery.skills.length} skills
            </span>
            <span>{activeProviders.length} providers</span>
          </div>
          {discovery.skills.length === 0 ? (
            <StatePanel
              icon={<Puzzle className="size-5" />}
              title="No skills discovered yet"
              description="Add a new SKILL.md skill or upload a local skill folder to install it across your AI providers."
              action={
                <Button
                  type="button"
                  size="sm"
                  className="gap-1.5 rounded-lg text-xs"
                  onClick={() => setAddSkillOpen(true)}
                >
                  <Plus aria-hidden="true" className="size-3.5" />
                  Add skill
                </Button>
              }
            />
          ) : filteredSkills.length === 0 ? (
            <StatePanel
              icon={<Puzzle className="size-5" />}
              title="No matching skills"
              description="Try clearing the search box or switching the filter tab."
            />
          ) : (
            // `relative` keeps the absolutely positioned `sr-only` labels inside this
            // scroll area. Without it they stretch the whole page.
            <div className="relative max-h-[70vh] overflow-auto rounded-md border">
              <table className="w-full caption-bottom text-sm">
                <TableHeader className="sticky top-0 z-20 bg-card">
                  <TableRow>
                    <TableHead className="min-w-[180px] bg-card md:sticky md:left-0 md:z-30 md:min-w-[260px]">
                      Skill
                    </TableHead>
                    {activeProviders.map((p) => (
                      <TableHead key={p.id} className="bg-card text-center">
                        <span className="inline-flex items-center gap-1.5">
                          <span
                            aria-hidden="true"
                            className="size-2 rounded-full"
                            style={{ backgroundColor: PROVIDER_COLORS[p.id] }}
                          />
                          {p.label}
                        </span>
                      </TableHead>
                    ))}
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {visibleSkills.map((skill) => {
                    const usage = usageFor(skill);

                    return (
                      <TableRow
                        key={skill.id}
                        onClick={() => setSelectedSkillId(skill.id)}
                        className="cursor-pointer transition-colors hover:bg-muted/40 focus-within:bg-muted/40"
                      >
                        <TableCell className="bg-card align-top md:sticky md:left-0 md:z-10">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                setSelectedSkillId(skill.id);
                              }}
                              className="cursor-pointer rounded-lg text-left font-mono text-xs font-medium text-foreground underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                            >
                              {skill.name}
                            </button>
                            {skill.hasDrift ? (
                              <Badge className="h-4 rounded-lg border border-warning/40 bg-warning/15 px-1.5 text-[10px] font-medium text-warning">
                                <GitCompareArrows aria-hidden="true" className="size-2.5" />
                                Drifted
                              </Badge>
                            ) : null}
                            {skill.frontmatterIssues.length > 0 ? (
                              <Badge
                                variant="outline"
                                title={skill.frontmatterIssues.join("; ")}
                                className="h-4 rounded-lg border-warning/40 bg-warning/10 px-1.5 text-[10px] font-normal text-warning"
                              >
                                <AlertTriangle aria-hidden="true" className="size-2.5" />
                                {skill.frontmatterIssues.length}
                              </Badge>
                            ) : null}
                          </div>
                          <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 font-mono text-[11px] text-muted-foreground tabular-nums">
                            <span>~{skill.estimatedTokens.toLocaleString()} tok</span>
                            {skill.installedCount === 1 ? (
                              <span>· 1 provider</span>
                            ) : null}
                            {hasUsageData ? (
                              <span
                                className={
                                  usage && usage.count > 0
                                    ? "font-medium text-foreground"
                                    : undefined
                                }
                              >
                                · {formatUsageSummary(usage)}
                              </span>
                            ) : null}
                          </div>
                          {skill.description ? (
                            <p className="mt-0.5 line-clamp-1 max-w-md text-xs text-muted-foreground">
                              {skill.description}
                            </p>
                          ) : null}
                        </TableCell>
                        {activeProviders.map((p) => {
                          const status = skill.providers[p.id];
                          const has = status.installed;
                          const sourceProvider = (
                            Object.keys(skill.providers) as ProviderId[]
                          ).find((pid) => skill.providers[pid].installed);
                          const canCopy =
                            !has &&
                            p.id !== "workspace" &&
                            sourceProvider !== undefined;
                          const cellKey = `${skill.id}:${p.id}`;
                          const busy = syncingKey === cellKey;

                          return (
                            <TableCell key={p.id} className="text-center">
                              {has ? (
                                <span
                                  className="inline-flex items-center justify-center gap-1"
                                  title={
                                    skill.hasDrift && status.contentHash
                                      ? `Drifted on ${p.label} · sha256:${status.contentHash.slice(0, 8)}`
                                      : `Installed on ${p.label}`
                                  }
                                >
                                  {skill.hasDrift ? (
                                    <AlertTriangle
                                      aria-hidden="true"
                                      className="size-4 text-warning"
                                    />
                                  ) : (
                                    <CheckCircle2
                                      aria-hidden="true"
                                      className="size-4 text-success"
                                    />
                                  )}
                                  <span className="sr-only">
                                    {skill.hasDrift
                                      ? `Drifted on ${p.label}`
                                      : `Installed on ${p.label}`}
                                  </span>
                                </span>
                              ) : canCopy ? (
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="sm"
                                  className="h-8 gap-1 rounded-lg px-2.5 text-xs text-muted-foreground hover:text-foreground"
                                  disabled={syncingKey !== null || bulkSyncing}
                                  title={`Copy "${skill.name}" from ${sourceProvider} to ${p.label}`}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    void onSyncSkill(
                                      skill.id,
                                      skill.name,
                                      sourceProvider,
                                      p.id,
                                      p.label,
                                    );
                                  }}
                                >
                                  {busy ? (
                                    <Loader2
                                      aria-hidden="true"
                                      className="size-3 animate-spin"
                                    />
                                  ) : (
                                    <CopyPlus
                                      aria-hidden="true"
                                      className="size-3"
                                    />
                                  )}
                                  Copy
                                </Button>
                              ) : (
                                <span className="inline-flex items-center justify-center">
                                  <Minus
                                    aria-hidden="true"
                                    className="mx-auto size-4 text-muted-foreground/35"
                                  />
                                  <span className="sr-only">
                                    Not installed on {p.label}
                                  </span>
                                </span>
                              )}
                            </TableCell>
                          );
                        })}
                      </TableRow>
                    );
                  })}
                </TableBody>
              </table>
            </div>
          )}
          <p className="mt-2 flex items-center gap-1 text-[11px] text-muted-foreground">
            <ArrowRight className="size-3" />
            Tip: Click any row to open the Skill Inspector, diff drifted
            providers, or remove a local copy.
          </p>
        </CardContent>
      </Card>

      <SkillInspectorSheet
        skill={selectedSkill}
        providers={discovery.providers}
        providerColors={PROVIDER_COLORS}
        usage={
          selectedSkill
            ? skillUsage?.[selectedSkill.id] ?? skillUsage?.[selectedSkill.name]
            : undefined
        }
        hasUsageData={hasUsageData}
        open={selectedSkill !== null}
        onOpenChange={(open) => {
          if (!open) setSelectedSkillId(null);
        }}
        onRefresh={() => router.refresh()}
      />

      <AddSkillSheet
        providers={discovery.providers}
        providerColors={PROVIDER_COLORS}
        open={addSkillOpen}
        onOpenChange={setAddSkillOpen}
        onCreated={handleSkillCreated}
      />
    </div>
  );
}
