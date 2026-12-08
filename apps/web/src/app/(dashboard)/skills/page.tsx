import type { Metadata } from "next";
import { redirect } from "next/navigation";

import { SkillsMatrixView } from "@/components/skills/skills-matrix-view";
import { StatePanel } from "@/components/states/state-panel";
import {
  loadDashboardContext,
  type DashboardSearchParams,
} from "@/lib/queries/dashboard";
import { discoverLocalSkills } from "@/lib/skills/discover";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Skills",
};

export default async function SkillsPage({
  searchParams,
}: {
  searchParams: Promise<DashboardSearchParams>;
}) {
  const loaded = await loadDashboardContext(await searchParams);

  if (!loaded.ok) {
    if (loaded.reason === "unauthorized") redirect("/login?next=/skills");
    return (
      <StatePanel
        tone="error"
        title="Could not load skills"
        description={loaded.message}
      />
    );
  }

  const discovery = discoverLocalSkills();
  return <SkillsMatrixView discovery={discovery} />;
}
