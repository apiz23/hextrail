import type { Metadata } from "next";
import { redirect } from "next/navigation";

import { StatePanel } from "@/components/states/state-panel";
import { OverviewView } from "@/components/overview/overview-view";
import { getAllSettings } from "@/lib/db";
import {
  loadActivity,
  loadDashboardContext,
  loadOverviewSummary,
  loadTraceList,
  type DashboardSearchParams,
} from "@/lib/queries/dashboard";
import { discoverLocalSkills } from "@/lib/skills/discover";

/**
 * Agent overview.
 *
 * Aggregates the same authorized trace list the explorer shows, so the two
 * pages can never disagree about what the user is allowed to see. The metrics
 * are computed from persisted rows — no fixture numbers remain.
 */

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Overview",
};

export default async function OverviewPage({
  searchParams,
}: {
  searchParams: Promise<DashboardSearchParams>;
}) {
  const params = await searchParams;
  const loaded = await loadDashboardContext(params);

  if (!loaded.ok) {
    if (loaded.reason === "unauthorized") redirect("/login?next=/overview");
    return (
      <StatePanel
        tone="error"
        title="Could not load the dashboard"
        description={loaded.message}
      />
    );
  }

  const [list, activity, summary] = await Promise.all([
    loadTraceList(loaded.context, params),
    loadActivity(loaded.context),
    loadOverviewSummary(loaded.context),
  ]);

  const settings = getAllSettings();

  const localEnv =
    loaded.context.projects.length === 0 || list.traces.length === 0
      ? discoverLocalSkills().summary
      : null;

  return (
    <OverviewView
      traces={list.traces}
      totalCount={list.total ?? list.traces.length}
      stats={summary.stats}
      activity={activity.points}
      analytics={summary.analytics}
      rangeLabel={loaded.context.range}
      scopedToProject={loaded.context.projectId !== null}
      loadError={list.error ? "The trace query failed." : null}
      noProjects={loaded.context.projects.length === 0}
      detectedProviders={localEnv?.detectedProviders ?? 0}
      totalLocalSkills={localEnv?.totalUniqueSkills ?? 0}
      initialDailyCapUsd={settings.dailyBudgetUsd}
    />
  );
}
