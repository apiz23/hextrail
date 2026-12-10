"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useState, type ReactNode } from "react";
import {
  Clock,
  Ellipsis,
  FolderKanban,
  Gauge,
  Hexagon,
  LogOut,
  Menu,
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
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@/components/ui/sheet";
import { Separator } from "@/components/ui/separator";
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
  { href: "/", label: "Overview", icon: Gauge },
  { href: "/traces", label: "Traces", icon: Waypoints },
  { href: "/projects", label: "Projects", icon: FolderKanban },
  { href: "/skills", label: "Skills", icon: Puzzle },
  { href: "/settings", label: "Settings", icon: Settings },
] as const;

function pageTitle(pathname: string): string {
  const match = NAV_ITEMS.find((item) =>
    item.href === "/" ? pathname === "/" : pathname.startsWith(item.href),
  );
  return match?.label ?? "Overview";
}

function Brand() {
  return (
    <Link
      href="/"
      className="flex items-center gap-2 px-1 text-base font-semibold tracking-tight text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      <span
        aria-hidden="true"
        className="grid size-7 place-items-center rounded-lg bg-primary text-primary-foreground"
      >
        <Hexagon className="size-4" />
      </span>
      hextrail
    </Link>
  );
}

function SidebarNav({ onNavigate }: { onNavigate?: () => void }) {
  const pathname = usePathname();

  return (
    <nav aria-label="Main navigation" className="flex flex-col gap-1">
      {NAV_ITEMS.map((item) => {
        const active =
          item.href === "/" ? pathname === "/" : pathname.startsWith(item.href);
        const Icon = item.icon;
        return (
          <Link
            key={item.href}
            href={item.href}
            onClick={onNavigate}
            aria-current={active ? "page" : undefined}
            className={cn(
              "flex min-h-10 items-center gap-2.5 rounded-lg px-2.5 py-2 text-sm text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring md:min-h-0",
              active &&
                "bg-accent font-medium text-accent-foreground",
            )}
          >
            <Icon aria-hidden="true" className="size-4" />
            {item.label}
          </Link>
        );
      })}
    </nav>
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
        className="min-h-10 w-full gap-1.5 text-xs md:h-9 md:min-h-0 md:w-[168px]"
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
        className="min-h-10 w-full gap-1.5 text-xs md:h-9 md:min-h-0 md:w-[168px]"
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
          className="hidden border-success/30 bg-success/10 text-success sm:inline-flex"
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
          size="sm"
          aria-label="Account menu"
          className="min-h-10 min-w-10 gap-2 rounded-lg text-xs text-muted-foreground sm:min-h-8 sm:min-w-0"
        >
          <span
            aria-hidden="true"
            className="grid size-5 place-items-center rounded-lg bg-muted text-[10px] font-semibold text-foreground"
          >
            {initial}
          </span>
          <span className="hidden max-w-[160px] truncate sm:inline">{label}</span>
          <Ellipsis aria-hidden="true" className="size-4" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-60">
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

function TopBar({
  user,
  dbPath,
  authRequired,
}: {
  user: ShellUser;
  dbPath?: string;
  authRequired: boolean;
}) {
  const pathname = usePathname();
  const { projects } = useProject();
  const [menuOpen, setMenuOpen] = useState(false);

  return (
    <>
      <header className="sticky top-0 z-30 flex h-14 shrink-0 items-center gap-2 border-b bg-background/95 px-3 backdrop-blur sm:gap-3 sm:px-4 md:px-6">
        <Sheet open={menuOpen} onOpenChange={setMenuOpen}>
          <SheetTrigger asChild>
            <Button
              variant="ghost"
              size="icon"
              className="min-h-11 min-w-11 shrink-0 rounded-lg md:hidden"
              aria-label="Open navigation menu"
            >
              <Menu aria-hidden="true" className="size-5" />
            </Button>
          </SheetTrigger>
          <SheetContent side="left" className="w-64 p-0">
            <SheetHeader className="sr-only">
              <SheetTitle>Navigation</SheetTitle>
            </SheetHeader>
            <div className="flex flex-col gap-6 p-4">
              <Brand />
              <SidebarNav onNavigate={() => setMenuOpen(false)} />
            </div>
          </SheetContent>
        </Sheet>

        <div className="flex min-w-0 items-center gap-1.5 text-sm">
          <span className="hidden text-muted-foreground sm:inline">Workspace</span>
          <span aria-hidden="true" className="hidden text-muted-foreground/60 sm:inline">
            /
          </span>
          <span className="truncate font-medium text-foreground">
            {pageTitle(pathname)}
          </span>
        </div>

        <div className="ml-auto flex shrink-0 items-center gap-1 sm:gap-2">
          <SignedInBadge dbPath={dbPath} />
          <div className="hidden items-center gap-2 md:flex">
            <ProjectSelect />
            <TimeRangeSelect />
          </div>
          <ThemeSwitcher />
          {/* Local mode has no real account. The profile menu only exists for
              the optional self-hosted password lock, where sign-out matters. */}
          {authRequired ? (
            <AccountMenu user={user} authRequired={authRequired} />
          ) : null}
        </div>
      </header>

      <div
        className={cn(
          "grid gap-2 border-b bg-background/95 px-4 py-2 md:hidden",
          projects.length > 1 ? "grid-cols-2" : "grid-cols-1",
        )}
      >
        <ProjectSelect />
        <TimeRangeSelect />
      </div>
    </>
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
        <TooltipProvider delayDuration={250}>
          <div className="flex min-h-screen w-full">
            <a
              href="#main"
              className="sr-only focus:not-sr-only focus:absolute focus:left-2 focus:top-2 focus:z-50 focus:rounded-lg focus:bg-background focus:px-3 focus:py-2 focus:text-sm focus:shadow-lg"
            >
              Skip to content
            </a>

            <aside className="sticky top-0 hidden h-screen w-60 shrink-0 flex-col gap-6 border-r bg-sidebar p-4 md:flex">
              <Brand />
              <SidebarNav />
              {authRequired ? (
                <div className="mt-auto">
                  <Separator className="mb-4" />
                  <p className="truncate text-xs font-medium text-foreground">
                    {user.displayName ?? user.email}
                  </p>
                  <p className="mt-1 truncate text-xs text-muted-foreground">
                    {user.email}
                  </p>
                </div>
              ) : null}
            </aside>

            <div className="flex min-w-0 flex-1 flex-col">
              <TopBar user={user} dbPath={dbPath} authRequired={authRequired} />
              <main
                id="main"
                className="mx-auto w-full max-w-6xl flex-1 px-4 py-6 md:px-6"
              >
                {children}
              </main>
            </div>
          </div>
        </TooltipProvider>
      </TimeRangeProvider>
    </ProjectProvider>
  );
}
