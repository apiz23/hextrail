"use client";

import dynamic from "next/dynamic";
import { useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";

import { BudgetGuardCard } from "@/components/overview/budget-guard-card";
import { FirstRunCard } from "@/components/overview/first-run-card";
import { MetricCards } from "@/components/overview/metric-cards";
import { RecentTraces } from "@/components/overview/recent-traces";
import { SyncLocalButton } from "@/components/overview/sync-local-button";
import { LiveTailToggle } from "@/components/states/live-tail-toggle";
import { RefreshButton } from "@/components/states/refresh-button";
import { StatePanel } from "@/components/states/state-panel";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";

const ChartSkeleton = () => <Skeleton className="h-64 w-full rounded-lg" />;

const ActivityChart = dynamic(
  () =>
    import("@/components/overview/activity-chart").then((m) => m.ActivityChart),
  { ssr: false, loading: ChartSkeleton },
);
const StatusDonutChart = dynamic(
  () =>
    import("@/components/overview/status-donut-chart").then(
      (m) => m.StatusDonutChart,
    ),
  { ssr: false, loading: ChartSkeleton },
);
const ProviderUsageChart = dynamic(
  () =>
    import("@/components/overview/provider-usage-chart").then(
      (m) => m.ProviderUsageChart,
    ),
  { ssr: false, loading: ChartSkeleton },
);
const ModelUsageChart = dynamic(
  () =>
    import("@/components/overview/model-usage-chart").then(
      (m) => m.ModelUsageChart,
    ),
  { ssr: false, loading: ChartSkeleton },
);
const ToolLeaderboardChart = dynamic(
  () =>
    import("@/components/overview/tool-leaderboard-chart").then(
      (m) => m.ToolLeaderboardChart,
    ),
  { ssr: false, loading: ChartSkeleton },
);
const LatencyBarChart = dynamic(
  () =>
    import("@/components/overview/latency-bar-chart").then(
      (m) => m.LatencyBarChart,
    ),
  { ssr: false, loading: ChartSkeleton },
);
const SpanKindChart = dynamic(
  () =>
    import("@/components/overview/span-kind-chart").then(
      (m) => m.SpanKindChart,
    ),
  { ssr: false, loading: ChartSkeleton },
);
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
  const [activeTab, setActiveTab] = useState("traffic");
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
          {!isFirstRun ? <SyncLocalButton variant="default" /> : null}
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

          <Tabs
            value={activeTab}
            onValueChange={setActiveTab}
            className="space-y-4"
          >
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
              {activeTab === "traffic" ? (
                <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
                  <div className="lg:col-span-2">
                    <ActivityChart points={activity} range={rangeLabel} />
                  </div>
                  <StatusDonutChart data={analytics.statusBreakdown} />
                </div>
              ) : null}
            </TabsContent>

            <TabsContent value="spend" className="mt-0 space-y-4">
              {activeTab === "spend" ? (
                <>
                  <ProviderUsageChart data={analytics.providerUsage} />
                  <ModelUsageChart
                    data={analytics.modelUsage}
                    totalCostUsd={analytics.totalCostUsd}
                  />
                </>
              ) : null}
            </TabsContent>

            <TabsContent value="tools" className="mt-0 space-y-4">
              {activeTab === "tools" ? (
                <>
                  <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                    <ToolLeaderboardChart data={analytics.toolLeaderboard} />
                    <LatencyBarChart data={analytics.agentLatency} />
                  </div>
                  <SpanKindChart data={analytics.spanKinds} />
                </>
              ) : null}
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
