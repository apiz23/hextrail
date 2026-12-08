"use client";

import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";
import {
  CheckCircle2,
  CopyPlus,
  Cpu,
  Layers,
  Loader2,
  Minus,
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
  Table,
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
import type {
  ProviderId,
  SkillsDiscoveryResult,
} from "@/lib/skills/discover";

const PROVIDER_COLORS: Record<ProviderId, string> = {
  claude: "var(--chart-3)",
  codex: "var(--chart-2)",
  antigravity: "var(--chart-1)",
  agents: "var(--chart-4)",
  cursor: "var(--chart-5)",
  workspace: "var(--muted-foreground)",
};

const chartConfig = {
  skillCount: {
    label: "Installed skills",
    color: "var(--chart-1)",
  },
} satisfies ChartConfig;

export function SkillsMatrixView({
  discovery,
}: {
  discovery: SkillsDiscoveryResult;
}) {
  const router = useRouter();
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<"all" | "missing" | "synced">("all");
  const [syncingKey, setSyncingKey] = useState<string | null>(null);
  const [syncNotice, setSyncNotice] = useState<string | null>(null);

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
        setSyncNotice(body?.error?.message ?? `Could not copy ${skillName}.`);
        return;
      }
      setSyncNotice(`Copied "${skillName}" to ${targetLabel}.`);
      router.refresh();
    } catch {
      setSyncNotice("Could not reach server.");
    } finally {
      setSyncingKey(null);
    }
  }

  const activeProviders = useMemo(
    () => discovery.providers.filter((p) => p.detected),
    [discovery.providers],
  );

  const filteredSkills = useMemo(() => {
    const q = query.trim().toLowerCase();
    return discovery.skills.filter((skill) => {
      if (filter === "missing" && skill.missingProviders.length === 0) {
        return false;
      }
      if (filter === "synced" && skill.missingProviders.length > 0) {
        return false;
      }
      if (!q) return true;
      return (
        skill.name.toLowerCase().includes(q) ||
        (skill.description?.toLowerCase().includes(q) ?? false)
      );
    });
  }, [discovery.skills, filter, query]);

  const kpis = [
    {
      label: "Detected providers",
      value: discovery.summary.detectedProviders,
      hint: activeProviders.map((p) => p.label).join(", ") || "None detected",
      icon: Cpu,
    },
    {
      label: "Unique skills",
      value: discovery.summary.totalUniqueSkills,
      hint: "Discovered from SKILL.md files on this machine",
      icon: Puzzle,
    },
    {
      label: "Synced across all",
      value: discovery.summary.syncedAcrossAll,
      hint: "Present on every detected provider",
      icon: Sparkles,
    },
    {
      label: "Provider-only",
      value: discovery.summary.providerOnly,
      hint: "Installed on only 1 provider (e.g. Codex-only)",
      icon: Layers,
    },
  ];

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-1">
          <h1 className="text-2xl font-semibold tracking-tight">
            Providers &amp; Skills
          </h1>
          <p className="text-sm text-muted-foreground">
            See which AI coding providers are installed on your machine and
            which skills each provider has.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <SyncLocalButton variant="default" label="Sync sessions to Traces" />
          <RefreshButton label="Rescan" />
        </div>
      </div>

      {/* KPI Cards */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {kpis.map((card) => {
          const Icon = card.icon;
          return (
            <Card key={card.label}>
              <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
                <CardTitle className="text-sm font-medium text-muted-foreground">
                  {card.label}
                </CardTitle>
                <Icon
                  aria-hidden="true"
                  className="size-4 text-muted-foreground"
                />
              </CardHeader>
              <CardContent>
                <div className="text-2xl font-semibold tracking-tight tabular-nums">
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
        <Card className="lg:col-span-2">
          <CardHeader className="pb-2">
            <CardTitle>Skills per provider</CardTitle>
            <CardDescription>
              Read-only local scan of standard skill folders (~/.claude,
              ~/.codex, ~/.agents, Antigravity, Cursor).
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
                  <Bar
                    dataKey="skillCount"
                    radius={0}
                    maxBarSize={48}
                  >
                    {activeProviders.map((p) => (
                      <Cell key={p.id} fill={PROVIDER_COLORS[p.id]} />
                    ))}
                  </Bar>
                </BarChart>
              </ChartContainer>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-2">
            <CardTitle>Detected providers</CardTitle>
            <CardDescription>
              Status of local agent configs on this PC.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-2.5 pt-2">
            {discovery.providers.map((p) => (
              <div
                key={p.id}
                className="flex items-center justify-between gap-2 rounded-md border px-3 py-2 text-xs"
              >
                <div className="flex items-center gap-2">
                  <span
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
                  <Badge variant="secondary" className="tabular-nums">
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

      {/* Provider x Skills Matrix */}
      <Card>
        <CardHeader className="flex flex-col gap-3 space-y-0 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <CardTitle>Skill matrix by provider</CardTitle>
            <CardDescription>
              Spot which skills are installed on Codex, Claude Code, or
              Antigravity — click Copy on any gap to sync it locally.
            </CardDescription>
            {syncNotice ? (
              <p className="mt-1 text-xs font-medium text-success" role="status">
                {syncNotice}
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
                className="h-8 pl-8 text-xs"
              />
            </div>
            <Tabs
              value={filter}
              onValueChange={(v) => setFilter(v as "all" | "missing" | "synced")}
            >
              <TabsList className="h-8">
                <TabsTrigger value="all" className="px-2.5 text-xs">
                  All ({discovery.skills.length})
                </TabsTrigger>
                <TabsTrigger value="missing" className="px-2.5 text-xs">
                  Gaps
                </TabsTrigger>
                <TabsTrigger value="synced" className="px-2.5 text-xs">
                  Synced
                </TabsTrigger>
              </TabsList>
            </Tabs>
          </div>
        </CardHeader>
        <CardContent>
          {filteredSkills.length === 0 ? (
            <StatePanel
              icon={<Puzzle className="size-5" />}
              title="No matching skills"
              description="Try clearing the search box or switching the filter tab."
            />
          ) : (
            <div className="overflow-x-auto rounded-md border">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="min-w-[220px]">Skill</TableHead>
                    {activeProviders.map((p) => (
                      <TableHead key={p.id} className="text-center">
                        {p.label}
                      </TableHead>
                    ))}
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {filteredSkills.map((skill) => (
                    <TableRow key={skill.id}>
                      <TableCell>
                        <div className="flex items-center gap-2">
                          <span className="font-mono text-xs font-medium text-foreground">
                            {skill.name}
                          </span>
                          {skill.installedCount === 1 ? (
                            <Badge
                              variant="outline"
                              className="text-[10px] font-normal"
                            >
                              1 provider only
                            </Badge>
                          ) : null}
                        </div>
                        {skill.description ? (
                          <p className="mt-0.5 line-clamp-1 max-w-md text-xs text-muted-foreground">
                            {skill.description}
                          </p>
                        ) : null}
                      </TableCell>
                      {activeProviders.map((p) => {
                        const has = skill.providers[p.id].installed;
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
                              <CheckCircle2
                                aria-label={`Installed on ${p.label}`}
                                className="mx-auto size-4 text-success"
                              />
                            ) : canCopy ? (
                              <Button
                                type="button"
                                variant="ghost"
                                size="sm"
                                className="h-7 gap-1 px-2 text-[11px] text-muted-foreground hover:text-foreground"
                                disabled={syncingKey !== null}
                                title={`Copy "${skill.name}" from ${sourceProvider} to ${p.label}`}
                                onClick={() =>
                                  onSyncSkill(
                                    skill.id,
                                    skill.name,
                                    sourceProvider,
                                    p.id,
                                    p.label,
                                  )
                                }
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
                              <Minus
                                aria-label={`Not installed on ${p.label}`}
                                className="mx-auto size-4 text-muted-foreground/35"
                              />
                            )}
                          </TableCell>
                        );
                      })}
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
