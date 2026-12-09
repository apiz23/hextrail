import { basename, dirname } from "node:path";
import type { Metadata } from "next";
import { redirect } from "next/navigation";

import { SkillsMatrixView } from "@/components/skills/skills-matrix-view";
import type { SkillUsageStat } from "@/components/skills/skill-inspector-sheet";
import { StatePanel } from "@/components/states/state-panel";
import {
  loadDashboardContext,
  type DashboardSearchParams,
} from "@/lib/queries/dashboard";
import { getSkillUsageStats } from "@/lib/queries/traces";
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
  const usageResult = await getSkillUsageStats(loaded.context.session.user);

  let skillUsage: Record<string, SkillUsageStat> | undefined;
  if (usageResult.ok) {
    const usageBySlug = new Map<string, SkillUsageStat>();
    for (const item of usageResult.data) {
      const slug = item.skill.trim().toLowerCase();
      if (!slug) continue;
      const count = item.calls > 0 ? item.calls : item.traces;
      const existing = usageBySlug.get(slug);
      if (!existing) {
        usageBySlug.set(slug, {
          count,
          lastUsedAt: item.lastUsedAt,
        });
      } else {
        existing.count += count;
        if (
          item.lastUsedAt &&
          (!existing.lastUsedAt || item.lastUsedAt > existing.lastUsedAt)
        ) {
          existing.lastUsedAt = item.lastUsedAt;
        }
      }
    }

    skillUsage = {};
    for (const skill of discovery.skills) {
      const aliases = new Set<string>();
      const idSlug = skill.id.trim().toLowerCase();
      const nameSlug = skill.name.trim().toLowerCase();
      if (idSlug) aliases.add(idSlug);
      if (nameSlug) aliases.add(nameSlug);

      for (const status of Object.values(skill.providers)) {
        if (status.installed && status.sourcePath) {
          const folderSlug = basename(dirname(status.sourcePath))
            .trim()
            .toLowerCase();
          if (folderSlug) aliases.add(folderSlug);
        }
      }

      let combinedCount = 0;
      let latestUsedAt: string | null = null;
      for (const alias of aliases) {
        const match = usageBySlug.get(alias);
        if (!match) continue;
        combinedCount += match.count;
        if (
          match.lastUsedAt &&
          (!latestUsedAt || match.lastUsedAt > latestUsedAt)
        ) {
          latestUsedAt = match.lastUsedAt;
        }
      }

      if (combinedCount > 0) {
        skillUsage[skill.id] = {
          count: combinedCount,
          lastUsedAt: latestUsedAt,
        };
      }
    }
  }

  return <SkillsMatrixView discovery={discovery} skillUsage={skillUsage} />;
}
