"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";

import { ActivityChart } from "@/components/overview/activity-chart";
import { BudgetGuardCard } from "@/components/overview/budget-guard-card";
import { FirstRunCard } from "@/components/overview/first-run-card";
import { LatencyBarChart } from "@/components/overview/latency-bar-chart";
import { MetricCards } from "@/components/overview/metric-cards";
import { ModelUsageChart } from "@/components/overview/model-usage-chart";
import { ProviderUsageChart } from "@/components/overview/provider-usage-chart";
import { RecentTraces } from "@/components/overview/recent-traces";
import { SeedDemoButton } from "@/components/overview/seed-demo-button";
import { SpanKindChart } from "@/components/overview/span-kind-chart";
import { StatusDonutChart } from "@/components/overview/status-donut-chart";
import { SyncLocalButton } from "@/components/overview/sync-local-button";
import { ToolLeaderboardChart } from "@/components/overview/tool-leaderboard-chart";
import { LiveTailToggle } from "@/components/states/live-tail-toggle";
import { RefreshButton } from "@/components/states/refresh-button";
import { StatePanel } from "@/components/states/state-panel";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import type { TimeRangeKey } from "@/lib/data/time-ranges";
import type {
  ActivityPoint,
  OverviewAnalytics,
  OverviewStats,
  TraceListItem,
} from "@/lib/queries/types";

export interface OverviewViewProps {
  traces: readonly TraceListItem[];
  totalCount?: number;
  stats: OverviewStats;
  activity: readonly ActivityPoint[];
  analytics: OverviewAnalytics;
  rangeLabel: TimeRangeKey;
  scopedToProject: boolean;
  loadError: string | null;
  noProjects: boolean;
  detectedProviders?: number;
  totalLocalSkills?: number;
  initialDailyCapUsd?: number;
}

/**
 * Overview built entirely from persisted rows.
 *
 * The metric cards describe the whole range, while the table links directly
 * into the trace explorer for filtering and span inspection.
 */
export function OverviewView({
  traces,
  totalCount,
  stats,
  activity,
  analytics,
  rangeLabel,
  scopedToProject,
  loadError,
  noProjects,
  detectedProviders = 0,
  totalLocalSkills = 0,
  initialDailyCapUsd,
}: OverviewViewProps) {
  const isFirstRun = noProjects || traces.length === 0;

  if (loadError) {
    return (
      <div className="space-y-6">
        <Header scopedToProject={scopedToProject} />
        <StatePanel
          tone="error"
          title="Could not load the overview"
          description={loadError}
          action={<RefreshButton label="Try again" />}
        />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <Header scopedToProject={scopedToProject} />
        <div className="flex flex-wrap items-center gap-2">
          <LiveTailToggle />
          {!isFirstRun ? (
            <>
              <SyncLocalButton variant="default" />
              <SeedDemoButton variant="outline" />
            </>
          ) : null}
          <RefreshButton />
        </div>
      </div>

      {isFirstRun ? (
        <FirstRunCard
          detectedProviders={detectedProviders}
          totalSkills={totalLocalSkills}
        />
      ) : (
        <>
          <MetricCards
            stats={stats}
            p95LatencyMs={analytics.p95LatencyMs}
            totalSpans={analytics.totalSpans}
            totalTokens={analytics.totalInputTokens + analytics.totalOutputTokens}
            totalInputTokens={analytics.totalInputTokens}
            totalOutputTokens={analytics.totalOutputTokens}
            totalCacheReadTokens={analytics.totalCacheReadTokens}
            totalCacheWriteTokens={analytics.totalCacheWriteTokens}
            totalCostUsd={analytics.totalCostUsd}
            todayCostUsd={analytics.todayCostUsd}
          />

          <BudgetGuardCard
            todayCostUsd={analytics.todayCostUsd}
            loopingTraceCount={analytics.loopingTraceCount}
            initialDailyCapUsd={initialDailyCapUsd}
          />

          <Tabs defaultValue="traffic" className="space-y-4">
            <div className="overflow-x-auto">
              <TabsList className="h-9 rounded-lg">
                <TabsTrigger value="traffic" className="rounded-lg px-3 text-xs">
                  Traffic &amp; Health
                </TabsTrigger>
                <TabsTrigger value="spend" className="rounded-lg px-3 text-xs">
                  Spend &amp; Models
                </TabsTrigger>
                <TabsTrigger value="tools" className="rounded-lg px-3 text-xs">
                  Tools &amp; Latency
                </TabsTrigger>
              </TabsList>
            </div>

            <TabsContent value="traffic" className="mt-0">
              <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
                <div className="lg:col-span-2">
                  <ActivityChart points={activity} range={rangeLabel} />
                </div>
                <StatusDonutChart data={analytics.statusBreakdown} />
              </div>
            </TabsContent>

            <TabsContent value="spend" className="mt-0 space-y-4">
              <ProviderUsageChart data={analytics.providerUsage} />
              <ModelUsageChart
                data={analytics.modelUsage}
                totalCostUsd={analytics.totalCostUsd}
              />
            </TabsContent>

            <TabsContent value="tools" className="mt-0 space-y-4">
              <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                <ToolLeaderboardChart data={analytics.toolLeaderboard} />
                <LatencyBarChart data={analytics.agentLatency} />
              </div>
              <SpanKindChart data={analytics.spanKinds} />
            </TabsContent>
          </Tabs>

          <RecentTraces
            traces={traces}
            totalCount={totalCount ?? traces.length}
            scopedToProject={scopedToProject}
          />
        </>
      )}
    </div>
  );
}

function Header({ scopedToProject }: { scopedToProject: boolean }) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();

  return (
    <div className="space-y-1">
      <h1 className="text-2xl font-extrabold tracking-tight">Agent overview</h1>
      <p className="text-sm text-muted-foreground">
        {scopedToProject ? (
          <>
            Persisted traces for the selected project.{" "}
            <button
              type="button"
              className="underline underline-offset-2 hover:text-foreground"
              onClick={() => {
                const params = new URLSearchParams(searchParams.toString());
                params.delete("project");
                const q = params.toString();
                router.push(q ? `${pathname}?${q}` : pathname);
              }}
            >
              Show all projects
            </button>
          </>
        ) : (
          "Persisted traces across every project you own."
        )}
      </p>
    </div>
  );
}
