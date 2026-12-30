import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { FolderKanban } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { StatePanel } from "@/components/states/state-panel";
import { CreateProjectDialog } from "@/components/projects/create-project-dialog";
import { ProjectActions } from "@/components/projects/project-actions";
import { formatRelativeTime } from "@/lib/format";
import { loadDashboardContext } from "@/lib/queries/dashboard";
import type { DashboardSearchParams } from "@/lib/queries/dashboard";

/**
 * Projects owned by the signed-in user, with real trace counts.
 *
 * `loadDashboardContext` already scoped the list to `owner_id = session.user`,
 * so a project belonging to anyone else is not in this array and cannot be
 * rendered.
 */

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Projects",
};

export default async function ProjectsPage({
  searchParams,
}: {
  searchParams: Promise<DashboardSearchParams>;
}) {
  const loaded = await loadDashboardContext(await searchParams);

  if (!loaded.ok) {
    if (loaded.reason === "unauthorized") redirect("/login?next=/projects");
    return (
      <StatePanel
        tone="error"
        title="Could not load projects"
        description={loaded.message}
      />
    );
  }

  const { projects } = loaded.context;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-1">
          <h1 className="text-2xl font-extrabold tracking-tight">Projects</h1>
          <p className="text-sm text-muted-foreground">
            Optional. Use a second project to keep the usage of another app
            apart. Claude Code, Codex, Antigravity and Gemini sessions from this
            computer stay in one project.
          </p>
        </div>
        <CreateProjectDialog />
      </div>

      {projects.length === 0 ? (
        <StatePanel
          icon={<FolderKanban className="size-5" />}
          title="No projects yet"
          description={
            <>
              Create your first project above, then generate an API key in{" "}
              <Link href="/settings" className="font-medium text-foreground underline underline-offset-4">
                Settings
              </Link>{" "}
              to start sending traces.
            </>
          }
        />
      ) : (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
          {projects.map((project) => (
            <Card key={project.id} className="rounded-lg">
              <CardHeader className="pb-3">
                <div className="flex items-start justify-between gap-3">
                  <div className="flex min-w-0 items-center gap-2">
                    <span
                      aria-hidden="true"
                      className="grid size-8 shrink-0 place-items-center rounded-lg bg-muted"
                    >
                      <FolderKanban className="size-4 text-muted-foreground" />
                    </span>
                    <CardTitle className="truncate text-base">
                      {project.name}
                    </CardTitle>
                  </div>
                  <Badge
                    variant="secondary"
                    className="shrink-0 rounded-lg tabular-nums"
                  >
                    {project.traceCount} trace
                    {project.traceCount === 1 ? "" : "s"}
                  </Badge>
                </div>
                <CardDescription className="text-xs leading-relaxed">
                  {project.description ?? "No description."}
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-3">
                <p className="text-xs text-muted-foreground">
                  {project.lastTraceAt
                    ? `Last trace ${formatRelativeTime(project.lastTraceAt)}`
                    : "No traces recorded yet"}
                </p>
                <p className="break-all text-xs text-muted-foreground">
                  id <span className="font-mono">{project.id}</span>
                </p>
                <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <Button
                      variant="outline"
                      size="sm"
                      className="rounded-lg"
                      asChild
                    >
                      <Link href={`/traces?project=${project.id}`}>
                        View traces
                      </Link>
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      className="rounded-lg"
                      asChild
                    >
                      <Link href="/settings">API keys</Link>
                    </Button>
                  </div>
                  <ProjectActions project={project} />
                </div>
              </CardContent>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}
