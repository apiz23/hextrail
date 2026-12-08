import type { Metadata } from "next";
import { redirect } from "next/navigation";

import { StatePanel } from "@/components/states/state-panel";
import { OverviewView } from "@/components/overview/overview-view";
import {
  loadActivity,
  loadDashboardContext,
  loadOverviewAnalytics,
  loadTraceList,
  type DashboardSearchParams,
} from "@/lib/queries/dashboard";
import { computeOverviewStats } from "@/lib/queries/mappers";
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
    if (loaded.reason === "unauthorized") redirect("/login?next=/");
    return (
      <StatePanel
        tone="error"
        title="Could not load the dashboard"
        description={loaded.message}
      />
    );
  }

  const [list, activity] = await Promise.all([
    loadTraceList(loaded.context, params),
    loadActivity(loaded.context),
  ]);

  const analytics = await loadOverviewAnalytics(list.traces);
  const localEnv =
    loaded.context.projects.length === 0 || list.traces.length === 0
      ? discoverLocalSkills().summary
      : null;

  return (
    <OverviewView
      traces={list.traces}
      stats={computeOverviewStats(list.traces)}
      activity={activity.points}
      analytics={analytics}
      rangeLabel={loaded.context.range}
      scopedToProject={loaded.context.projectId !== null}
      loadError={list.error ? "The trace query failed." : null}
      noProjects={loaded.context.projects.length === 0}
      detectedProviders={localEnv?.detectedProviders ?? 0}
      totalLocalSkills={localEnv?.totalUniqueSkills ?? 0}
    />
  );
}
