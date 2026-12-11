"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useState, type ReactNode } from "react";
import {
  ChartColumn,
  Clock,
  FolderKanban,
  Gauge,
  Hexagon,
  LogOut,
  Puzzle,
  Settings,
  Waypoints,
} from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { ProjectProvider, useProject } from "@/components/project-context";
import { ThemeSwitcher } from "@/components/theme-switcher";
import { TimeRangeProvider, useTimeRange } from "@/components/time-range-context";
import { TIME_RANGES, type TimeRangeKey } from "@/lib/data/time-ranges";
import { cn } from "@/lib/utils";

export interface ShellUser {
  email: string;
  displayName: string | null;
}

const NAV_ITEMS = [
  { href: "/overview", label: "Overview", icon: Gauge },
  { href: "/usage", label: "Usage", icon: ChartColumn },
  { href: "/traces", label: "Traces", icon: Waypoints },
  { href: "/projects", label: "Projects", icon: FolderKanban },
  { href: "/skills", label: "Skills", icon: Puzzle },
  { href: "/settings", label: "Settings", icon: Settings },
] as const;

function isActivePath(pathname: string, href: string): boolean {
  return pathname === href || pathname.startsWith(`${href}/`);
}

function DockDivider() {
  return (
    <div
      aria-hidden="true"
      className="mx-0.5 h-8 w-px shrink-0 bg-border md:mx-0 md:my-1 md:h-px md:w-8"
    />
  );
}

/**
 * Floating macOS-style dock on the left edge. On narrow screens it becomes a
 * bottom dock so it does not eat horizontal space from the dashboard.
 */
function FloatingDock({
  user,
  authRequired,
}: {
  user: ShellUser;
  authRequired: boolean;
}) {
  const pathname = usePathname();

  return (
    <aside
      aria-label="Primary"
      className="fixed inset-x-0 bottom-3 z-40 flex justify-center px-2 md:inset-x-auto md:bottom-auto md:left-5 md:top-1/2 md:-translate-y-1/2 md:px-0"
    >
      <div className="flex max-w-full items-center gap-1 overflow-x-auto rounded-2xl border border-border/70 bg-background/80 p-1.5 shadow-xl backdrop-blur-xl [scrollbar-width:none] md:flex-col md:gap-1 md:overflow-visible md:p-2 [&::-webkit-scrollbar]:hidden">
        <Tooltip>
          <TooltipTrigger asChild>
            <Link
              href="/overview"
              aria-label="Hextrail overview"
              className="grid size-10 shrink-0 place-items-center rounded-xl bg-primary text-primary-foreground shadow-sm transition-transform hover:scale-105 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring md:size-11"
            >
              <Hexagon aria-hidden="true" className="size-5" />
            </Link>
          </TooltipTrigger>
          <TooltipContent side="right" sideOffset={10} className="hidden md:block">
            Hextrail
          </TooltipContent>
        </Tooltip>

        <DockDivider />

        <nav
          aria-label="Main navigation"
          className="flex shrink-0 items-center gap-1 md:flex-col"
        >
          {NAV_ITEMS.map((item) => {
            const active = isActivePath(pathname, item.href);
            const Icon = item.icon;
            return (
              <Tooltip key={item.href}>
                <TooltipTrigger asChild>
                  <Link
                    href={item.href}
                    aria-current={active ? "page" : undefined}
                    aria-label={item.label}
                    className={cn(
                      "grid size-10 shrink-0 place-items-center rounded-xl text-muted-foreground transition-transform hover:scale-110 hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring md:size-11",
                      active &&
                        "bg-accent text-accent-foreground shadow-sm hover:bg-accent",
                    )}
                  >
                    <Icon aria-hidden="true" className="size-5" />
                  </Link>
                </TooltipTrigger>
                <TooltipContent
                  side="right"
                  sideOffset={10}
                  className="hidden md:block"
                >
                  {item.label}
                </TooltipContent>
              </Tooltip>
            );
          })}
        </nav>

        <DockDivider />

        <ThemeSwitcher />
        {authRequired ? <AccountMenu user={user} authRequired={authRequired} /> : null}
      </div>
    </aside>
  );
}

function TimeRangeSelect() {
  const { range, setRange } = useTimeRange();

  return (
    <Select
      value={range}
      onValueChange={(value) => setRange(value as TimeRangeKey)}
    >
      <SelectTrigger
        className="min-h-10 w-full gap-1.5 text-xs md:h-9 md:min-h-0 md:w-[140px] xl:w-[156px]"
        aria-label="Time range"
      >
        <Clock aria-hidden="true" className="size-3.5 opacity-60" />
        <SelectValue placeholder="Time range" />
      </SelectTrigger>
      <SelectContent>
        {TIME_RANGES.map((timeRange) => (
          <SelectItem key={timeRange.key} value={timeRange.key}>
            {timeRange.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

function ProjectSelect() {
  const { projectId, projects, setProjectId } = useProject();

  // A single project needs no selector — the choice is not real.
  if (projects.length <= 1) return null;

  return (
    <Select
      value={projectId ?? "all"}
      onValueChange={(value) => setProjectId(value === "all" ? null : value)}
    >
      <SelectTrigger
        className="min-h-10 w-full gap-1.5 text-xs md:h-9 md:min-h-0 md:w-[140px] xl:w-[156px]"
        aria-label="Select project"
      >
        <FolderKanban aria-hidden="true" className="size-3.5 opacity-60" />
        <SelectValue placeholder="All projects" />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value="all">All projects</SelectItem>
        {projects.map((project) => (
          <SelectItem key={project.id} value={project.id}>
            {project.name}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

function SignedInBadge({ dbPath }: { dbPath?: string }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Badge
          variant="outline"
          className="hidden border-success/30 bg-success/10 text-success xl:inline-flex"
        >
          Local SQLite
        </Badge>
      </TooltipTrigger>
      <TooltipContent>
        {dbPath
          ? `Running locally on SQLite (${dbPath}). Data stays on your machine.`
          : "Running locally on SQLite. Data stays on your machine."}
      </TooltipContent>
    </Tooltip>
  );
}

function AccountMenu({
  user,
  authRequired,
}: {
  user: ShellUser;
  authRequired: boolean;
}) {
  const router = useRouter();
  const [signingOut, setSigningOut] = useState(false);

  const label = user.displayName ?? user.email;
  const initial = label.slice(0, 1).toUpperCase();

  async function onSignOut() {
    setSigningOut(true);
    try {
      await fetch("/api/auth/logout", { method: "POST" });
    } finally {
      router.replace("/login");
      router.refresh();
    }
  }

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          aria-label="Account menu"
          title="Account menu"
          className="size-10 shrink-0 rounded-xl text-xs text-muted-foreground md:size-11"
        >
          <span
            aria-hidden="true"
            className="grid size-6 place-items-center rounded-lg bg-muted text-[10px] font-semibold text-foreground"
          >
            {initial}
          </span>
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent side="right" align="start" className="w-60">
        <DropdownMenuLabel className="font-normal">
          <span className="block truncate text-xs font-medium text-foreground">
            {label}
          </span>
          <span className="block truncate text-xs text-muted-foreground">
            {user.email}
          </span>
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        <DropdownMenuItem asChild>
          <Link href="/settings">
            <Settings aria-hidden="true" className="size-4" />
            Settings
          </Link>
        </DropdownMenuItem>
        {authRequired ? (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={onSignOut} disabled={signingOut}>
              <LogOut aria-hidden="true" className="size-4" />
              {signingOut ? "Signing out…" : "Sign out"}
            </DropdownMenuItem>
          </>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/**
 * Global project, time-range and local-storage controls. Kept as a compact
 * floating pill instead of a full-width top bar.
 */
function FilterPod({ dbPath }: { dbPath?: string }) {
  const { projects } = useProject();

  return (
    <div className="sticky top-0 z-20">
      <div className="flex w-full justify-end px-3 pb-2 pt-3 sm:px-4 md:px-6">
        <div className="flex w-full items-center gap-2 rounded-2xl border border-border/70 bg-background/80 p-1.5 shadow-lg backdrop-blur-xl md:w-auto">
          <SignedInBadge dbPath={dbPath} />
          <div
            className={cn(
              "grid flex-1 gap-2 md:flex md:flex-none md:items-center",
              projects.length > 1 ? "grid-cols-2" : "grid-cols-1",
            )}
          >
            <ProjectSelect />
            <TimeRangeSelect />
          </div>
        </div>
      </div>
    </div>
  );
}

export function AppShell({
  user,
  projects,
  dbPath,
  authRequired = false,
  children,
}: {
  user: ShellUser;
  projects: readonly { id: string; name: string }[];
  storageMode?: "sqlite";
  dbPath?: string;
  authRequired?: boolean;
  children: ReactNode;
}) {
  return (
    <ProjectProvider projects={projects}>
      <TimeRangeProvider>
        <TooltipProvider delayDuration={200}>
          <div className="min-h-screen w-full pb-24 md:pb-0 md:pl-24">
            <a
              href="#main"
              className="sr-only focus:not-sr-only focus:absolute focus:left-2 focus:top-2 focus:z-50 focus:rounded-lg focus:bg-background focus:px-3 focus:py-2 focus:text-sm focus:shadow-lg"
            >
              Skip to content
            </a>

            <FloatingDock user={user} authRequired={authRequired} />
            <FilterPod dbPath={dbPath} />

            <main
              id="main"
              className="mx-auto w-full flex-1 px-4 pb-8 md:w-[92%] md:px-6 xl:w-4/5 xl:max-w-[1440px]"
            >
              {children}
            </main>
          </div>
        </TooltipProvider>
      </TimeRangeProvider>
    </ProjectProvider>
  );
}
