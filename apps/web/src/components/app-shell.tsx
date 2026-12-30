"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useState, type ReactNode } from "react";
import {
  ChartColumn,
  CircleHelp,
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

/**
 * Primary dashboard navigation:
 * - `lg+`: Fixed labeled left sidebar (w-56) with brand wordmark, text labels,
 *   Quick Connect help link, and ThemeSwitcher.
 * - `md`: Compact labeled rail (w-20) with icon + 10px label underneath.
 * - `< md`: Labeled bottom navigation bar with 44px+ touch targets.
 */
function NavigationChrome({
  user,
  authRequired,
}: {
  user: ShellUser;
  authRequired: boolean;
}) {
  const pathname = usePathname();
  const { projects } = useProject();
  // One project holds everything by default, so the page earns a menu entry only
  // once there is something to separate. Settings always links to it.
  const navItems = NAV_ITEMS.filter(
    (item) => item.href !== "/projects" || projects.length > 1,
  );

  return (
    <aside
      aria-label="Primary"
      className="fixed inset-x-0 bottom-0 z-40 border-t border-border bg-background/95 backdrop-blur-xl md:inset-y-0 md:right-auto md:flex md:w-20 md:flex-col md:border-r md:border-t-0 lg:w-56"
    >
      {/* Desktop / tablet brand header */}
      <div className="hidden items-center justify-center border-b border-border/70 px-3 py-3.5 md:flex lg:justify-start lg:px-4">
        <Link
          href="/overview"
          aria-label="Hextrail overview"
          className="inline-flex items-center gap-2.5 rounded-lg text-sm font-semibold text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <span
            aria-hidden="true"
            className="grid size-9 shrink-0 place-items-center rounded-xl bg-primary text-primary-foreground shadow-sm"
          >
            <Hexagon className="size-4" />
          </span>
          <span className="hidden tracking-tight lg:inline">hextrail</span>
        </Link>
      </div>

      {/* Main navigation */}
      <nav
        aria-label="Main navigation"
        className="flex items-center justify-around gap-0.5 overflow-x-auto px-1.5 py-1.5 [scrollbar-width:none] md:flex-1 md:flex-col md:justify-start md:gap-1 md:overflow-visible md:p-2 lg:p-3 [&::-webkit-scrollbar]:hidden"
      >
        {navItems.map((item) => {
          const active = isActivePath(pathname, item.href);
          const Icon = item.icon;
          return (
            <Link
              key={item.href}
              href={item.href}
              aria-current={active ? "page" : undefined}
              className={cn(
                "flex min-h-11 min-w-12 shrink-0 flex-col items-center justify-center gap-0.5 rounded-xl px-2 py-1 text-[10px] font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none md:w-full md:py-2 lg:min-h-10 lg:flex-row lg:justify-start lg:gap-2.5 lg:px-3 lg:text-sm",
                active && "bg-accent text-accent-foreground shadow-sm",
              )}
            >
              <Icon aria-hidden="true" className="size-4 shrink-0" />
              <span className="leading-none">{item.label}</span>
            </Link>
          );
        })}
      </nav>

      {/* Desktop / tablet footer controls */}
      <div className="hidden border-t border-border/70 p-2 md:flex md:flex-col md:items-center md:gap-1 lg:items-stretch lg:p-3">
        <Link
          href="/settings#quick-connect"
          className="flex min-h-10 w-full flex-col items-center justify-center gap-0.5 rounded-lg px-2 py-1.5 text-[10px] font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring lg:flex-row lg:justify-start lg:gap-2.5 lg:px-3 lg:text-sm"
        >
          <CircleHelp aria-hidden="true" className="size-4 shrink-0" />
          <span className="leading-none lg:hidden">Connect</span>
          <span className="hidden lg:inline">Quick Connect</span>
        </Link>

        <div className="hidden lg:block">
          <ThemeSwitcher showLabel />
        </div>
        <div className="lg:hidden">
          <Tooltip>
            <TooltipTrigger asChild>
              <span>
                <ThemeSwitcher />
              </span>
            </TooltipTrigger>
            <TooltipContent side="right" sideOffset={8}>
              Toggle theme
            </TooltipContent>
          </Tooltip>
        </div>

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
        <button
          type="button"
          className="hidden rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring xl:inline-flex"
        >
          <Badge
            variant="outline"
            className="border-success/30 bg-success/10 text-success"
          >
            Local SQLite
          </Badge>
        </button>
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
          className="size-11 shrink-0 rounded-xl text-xs text-muted-foreground lg:h-10 lg:w-full lg:justify-start lg:gap-2.5 lg:rounded-lg lg:px-3"
        >
          <span
            aria-hidden="true"
            className="grid size-6 shrink-0 place-items-center rounded-lg bg-muted text-[10px] font-semibold text-foreground"
          >
            {initial}
          </span>
          <span className="hidden truncate text-sm text-foreground lg:inline">
            {label}
          </span>
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent side="top" align="start" className="w-60">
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
function FilterPod({
  dbPath,
  user,
  authRequired,
}: {
  dbPath?: string;
  user: ShellUser;
  authRequired: boolean;
}) {
  const { projects } = useProject();

  return (
    <div className="sticky top-0 z-20">
      <div className="flex w-full items-center justify-between gap-2 px-3 pb-2 pt-3 sm:px-4 md:justify-end md:px-6">
        <div className="flex items-center gap-1 md:hidden">
          <ThemeSwitcher className="size-10 rounded-xl" />
          {authRequired ? <AccountMenu user={user} authRequired={authRequired} /> : null}
        </div>
        <div className="flex flex-1 items-center gap-2 rounded-2xl border border-border/70 bg-background/85 p-1.5 shadow-sm backdrop-blur-xl md:w-auto md:flex-none">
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
          <div className="min-h-screen w-full pb-20 md:pb-0 md:pl-20 lg:pl-56">
            <a
              href="#main"
              className="sr-only focus:not-sr-only focus:absolute focus:left-2 focus:top-2 focus:z-50 focus:rounded-lg focus:bg-background focus:px-3 focus:py-2 focus:text-sm focus:shadow-lg"
            >
              Skip to content
            </a>

            <NavigationChrome user={user} authRequired={authRequired} />
            <FilterPod dbPath={dbPath} user={user} authRequired={authRequired} />

            <main
              id="main"
              className="mx-auto w-full max-w-[1440px] flex-1 px-4 pb-8 md:px-6"
            >
              {children}
            </main>
          </div>
        </TooltipProvider>
      </TimeRangeProvider>
    </ProjectProvider>
  );
}
