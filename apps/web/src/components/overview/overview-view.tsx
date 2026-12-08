"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Waypoints } from "lucide-react";

import { ActivityChart } from "@/components/overview/activity-chart";
import { BudgetGuardCard } from "@/components/overview/budget-guard-card";
import { FirstRunCard } from "@/components/overview/first-run-card";
import { LatencyBarChart } from "@/components/overview/latency-bar-chart";
import { MetricCards } from "@/components/overview/metric-cards";
import { ModelUsageChart } from "@/components/overview/model-usage-chart";
import { RecentTraces } from "@/components/overview/recent-traces";
import { SeedDemoButton } from "@/components/overview/seed-demo-button";
import { SpanKindChart } from "@/components/overview/span-kind-chart";
import { StatusDonutChart } from "@/components/overview/status-donut-chart";
import { SyncLocalButton } from "@/components/overview/sync-local-button";
import { ToolLeaderboardChart } from "@/components/overview/tool-leaderboard-chart";
import { LiveTailToggle } from "@/components/states/live-tail-toggle";
import { RefreshButton } from "@/components/states/refresh-button";
import { StatePanel } from "@/components/states/state-panel";
import { useProject } from "@/components/project-context";
import type { TimeRangeKey } from "@/lib/data/time-ranges";
import type {
  ActivityPoint,
  OverviewAnalytics,
  OverviewStats,
  TraceListItem,
} from "@/lib/queries/types";

export interface OverviewViewProps {
  traces: readonly TraceListItem[];
  stats: OverviewStats;
  activity: readonly ActivityPoint[];
  analytics: OverviewAnalytics;
  rangeLabel: TimeRangeKey;
  scopedToProject: boolean;
  loadError: string | null;
  noProjects: boolean;
  detectedProviders?: number;
  totalLocalSkills?: number;
}

/**
 * Overview built entirely from persisted rows.
 *
 * The metric cards describe the whole range, while the table's search and
 * status filters narrow only the table — the same separation the previous
 * fixture version had, minus the fixtures.
 */
export function OverviewView({
  traces,
  stats,
  activity,
  analytics,
  rangeLabel,
  scopedToProject,
  loadError,
  noProjects,
  detectedProviders = 0,
  totalLocalSkills = 0,
}: OverviewViewProps) {
  const { projectId } = useProject();

  if (loadError) {
    return (
      <div className="space-y-6">
        <Header scopedToProject={scopedToProject} projectId={projectId} />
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
        <Header scopedToProject={scopedToProject} projectId={projectId} />
        <div className="flex flex-wrap items-center gap-2">
          <LiveTailToggle />
          <SyncLocalButton variant="default" />
          <SeedDemoButton variant="outline" />
          <RefreshButton />
        </div>
      </div>

      {noProjects || traces.length === 0 ? (
        <FirstRunCard
          detectedProviders={detectedProviders}
          totalSkills={totalLocalSkills}
        />
      ) : null}

      {noProjects ? (
        <StatePanel
          icon={<Waypoints className="size-5" />}
          title="No projects yet"
          description={
            <>
              Click below to create a starter project and populate sample AI
              agent traces, or send your own to{" "}
              <code className="font-mono">POST /api/v1/traces</code>.
            </>
          }
          action={<SeedDemoButton variant="default" label="Load sample traces" />}
        />
      ) : (
        <>
          <MetricCards
            stats={stats}
            p95LatencyMs={analytics.p95LatencyMs}
            totalSpans={analytics.totalSpans}
            totalTokens={analytics.totalInputTokens + analytics.totalOutputTokens}
            totalCostUsd={analytics.totalCostUsd}
          />

          <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
            <div className="lg:col-span-2">
              <ActivityChart points={activity} range={rangeLabel} />
            </div>
            <StatusDonutChart data={analytics.statusBreakdown} />
          </div>

          <BudgetGuardCard
            todayCostUsd={analytics.todayCostUsd}
            loopingTraceCount={analytics.loopingTraceCount}
          />

          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            <ModelUsageChart
              data={analytics.modelUsage}
              totalCostUsd={analytics.totalCostUsd}
            />
            <ToolLeaderboardChart data={analytics.toolLeaderboard} />
          </div>

          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            <LatencyBarChart data={analytics.agentLatency} />
            <SpanKindChart data={analytics.spanKinds} />
          </div>

          <RecentTraces
            traces={traces}
            totalCount={traces.length}
            scopedToProject={scopedToProject}
          />
        </>
      )}
    </div>
  );
}

function Header({
  scopedToProject,
  projectId,
}: {
  scopedToProject: boolean;
  projectId: string | null;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();

  return (
    <div className="space-y-1">
      <h1 className="text-2xl font-semibold tracking-tight">Agent overview</h1>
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
      {projectId ? <span className="sr-only">{projectId}</span> : null}
    </div>
  );
}
