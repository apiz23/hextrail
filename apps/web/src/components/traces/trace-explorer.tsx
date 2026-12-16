"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useEffect, useState, useTransition } from "react";
import {
  AlertTriangle,
  Cpu,
  Loader2,
  Search,
  Trash2,
  Waypoints,
  X,
} from "lucide-react";

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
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
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { SeedDemoButton } from "@/components/overview/seed-demo-button";
import { LiveTailToggle } from "@/components/states/live-tail-toggle";
import { StatePanel } from "@/components/states/state-panel";
import { RefreshButton } from "@/components/states/refresh-button";
import { useProject } from "@/components/project-context";
import { TraceTable } from "@/components/trace-table";
import { TraceDetailView } from "@/components/traces/trace-detail-view";
import { TraceDiffDialog } from "@/components/traces/trace-diff-dialog";
import type { TraceListItem, TraceStatus } from "@/lib/queries/types";

type StatusFilter = "all" | TraceStatus;

const STATUS_OPTIONS: { value: StatusFilter; label: string }[] = [
  { value: "all", label: "All statuses" },
  { value: "ok", label: "Success" },
  { value: "error", label: "Error" },
  { value: "running", label: "Running" },
];

const PROVIDER_OPTIONS: { value: string; label: string }[] = [
  { value: "all", label: "All providers" },
  { value: "claude", label: "Claude" },
  { value: "codex", label: "Codex" },
  { value: "antigravity", label: "Antigravity" },
  { value: "gemini", label: "Gemini" },
  { value: "sdk", label: "SDK / OTLP" },
];

function isLoopsFlag(raw: string | null): boolean {
  if (!raw) return false;
  const lowered = raw.trim().toLowerCase();
  return lowered === "1" || lowered === "true" || lowered === "yes";
}

export interface TraceExplorerProps {
  traces: readonly TraceListItem[];
  /** Rows after the current filters, for the "showing N" line. */
  shown: number;
  /** Total matching rows, or null when not counted. */
  total: number | null;
  nextCursor: string | null;
  hasMore: boolean;
  /** True when a project is selected, so the Project column is redundant. */
  scopedToProject: boolean;
  /** Reason the list could not be loaded, if any. */
  loadError: string | null;
  /** True when the account owns no projects at all. */
  noProjects: boolean;
}

/**
 * Trace list with server-driven filtering and pagination.
 *
 * Filters live in the URL (`?q=`, `?status=`, `?cursor=`, `?trace=`) so the
 * server component reads the same values the user sees and runs the query.
 * That is what keeps filtering authoritative: the client never receives rows it
 * is not entitled to and then hides them.
 */
export function TraceExplorer({
  traces,
  shown,
  total,
  nextCursor,
  hasMore,
  scopedToProject,
  loadError,
  noProjects,
}: TraceExplorerProps) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const { projectId, selected } = useProject();
  const [pending, startTransition] = useTransition();
  const [clearOpen, setClearOpen] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [clearError, setClearError] = useState<string | null>(null);

  const selectedTraceId = searchParams.get("trace");
  const cursor = searchParams.get("cursor");
  const query = searchParams.get("q") ?? "";
  const status = (searchParams.get("status") as StatusFilter | null) ?? "all";
  const provider = searchParams.get("provider")?.trim() || "all";
  const model = searchParams.get("model") ?? "";
  const loopsOnly = isLoopsFlag(searchParams.get("loops"));

  // Local state mirrors the URL so typing does not fire a request per keystroke.
  const [queryDraft, setQueryDraft] = useState(query);
  const [modelDraft, setModelDraft] = useState(model);

  useEffect(() => {
    setQueryDraft(query);
  }, [query]);

  useEffect(() => {
    setModelDraft(model);
  }, [model]);

  useEffect(() => {
    const trimmed = queryDraft.trim();
    if (trimmed === query) return;
    const timer = window.setTimeout(() => {
      const params = new URLSearchParams(searchParams.toString());
      if (trimmed) params.set("q", trimmed);
      else params.delete("q");
      params.delete("cursor");
      const queryString = params.toString();
      startTransition(() => {
        router.push(queryString ? `${pathname}?${queryString}` : pathname);
      });
    }, 300);
    return () => window.clearTimeout(timer);
  }, [queryDraft, query, pathname, router, searchParams]);

  useEffect(() => {
    const trimmed = modelDraft.trim();
    if (trimmed === model) return;
    const timer = window.setTimeout(() => {
      const params = new URLSearchParams(searchParams.toString());
      if (trimmed) params.set("model", trimmed);
      else params.delete("model");
      params.delete("cursor");
      const queryString = params.toString();
      startTransition(() => {
        router.push(queryString ? `${pathname}?${queryString}` : pathname);
      });
    }, 300);
    return () => window.clearTimeout(timer);
  }, [modelDraft, model, pathname, router, searchParams]);

  const providerSelectOptions = PROVIDER_OPTIONS.some(
    (option) => option.value === provider,
  )
    ? PROVIDER_OPTIONS
    : [...PROVIDER_OPTIONS, { value: provider, label: provider }];

  const hasActiveFilters = Boolean(
    query || status !== "all" || provider !== "all" || model || loopsOnly,
  );

  function pushParams(
    mutate: (params: URLSearchParams) => void,
    options: { resetCursor?: boolean } = {},
  ) {
    const { resetCursor = true } = options;
    const params = new URLSearchParams(searchParams.toString());
    mutate(params);
    if (resetCursor) {
      // Any filter change invalidates the current page position.
      params.delete("cursor");
    }
    const queryString = params.toString();
    startTransition(() => {
      router.push(queryString ? `${pathname}?${queryString}` : pathname);
    });
  }

  function openTrace(trace: TraceListItem) {
    pushParams((params) => params.set("trace", trace.id), {
      resetCursor: false,
    });
  }

  function closeTrace() {
    pushParams((params) => params.delete("trace"), {
      resetCursor: false,
    });
  }

  function applyQuery() {
    const trimmed = queryDraft.trim();
    pushParams((params) => {
      if (trimmed) params.set("q", trimmed);
      else params.delete("q");
    });
  }

  function applyModel() {
    const trimmed = modelDraft.trim();
    pushParams((params) => {
      if (trimmed) params.set("model", trimmed);
      else params.delete("model");
    });
  }

  function toggleLoops() {
    pushParams((params) => {
      if (loopsOnly) params.delete("loops");
      else params.set("loops", "1");
    });
  }

  const clearFilters = () => {
    setQueryDraft("");
    setModelDraft("");
    pushParams((params) => {
      params.delete("q");
      params.delete("status");
      params.delete("provider");
      params.delete("model");
      params.delete("loops");
      params.delete("trace");
    });
  };

  async function handleClearTraces() {
    setClearing(true);
    setClearError(null);
    try {
      const response = await fetch("/api/traces/clear", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify({ projectId }),
      });

      if (!response.ok) {
        const body = (await response.json().catch(() => null)) as {
          error?: { message?: string };
        } | null;
        setClearError(
          body?.error?.message ?? "Could not clear traces. Try again.",
        );
        return;
      }

      setClearOpen(false);
      if (selectedTraceId !== null) {
        closeTrace();
      }
      router.refresh();
    } catch {
      setClearError("Could not reach the server. Check your connection.");
    } finally {
      setClearing(false);
    }
  }

  const emptyState = noProjects ? (
    <StatePanel
      icon={<Waypoints className="size-5" />}
      title="No projects yet"
      description="Create a starter project and load sample traces with one click, or create your own project on the Projects page."
      action={<SeedDemoButton variant="default" label="Load sample traces" />}
    />
  ) : hasActiveFilters ? (
    <StatePanel
      icon={<Search className="size-5" />}
      title="No traces match your filters"
      description="Widen the time range, clear search or model filters, or switch provider/status."
      action={
        <Button
          variant="outline"
          size="sm"
          className="rounded-lg"
          onClick={clearFilters}
        >
          Clear filters
        </Button>
      }
    />
  ) : (
    <StatePanel
      icon={<Waypoints className="size-5" />}
      title="No traces yet"
      description="Send sample traces with one click below, or connect your agent from Settings."
      action={<SeedDemoButton variant="default" label="Send demo traces" />}
    />
  );

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-1">
          <h1 className="text-2xl font-extrabold tracking-tight">Trace explorer</h1>
          <p className="text-sm text-muted-foreground">
            Search persisted executions, then open a trace to inspect its spans.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <LiveTailToggle />
          <RefreshButton />
          <TraceDiffDialog traces={traces} />
          <AlertDialog
            open={clearOpen}
            onOpenChange={(open) => {
              if (!clearing) {
                setClearOpen(open);
                if (open) setClearError(null);
              }
            }}
          >
            <AlertDialogTrigger asChild>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={traces.length === 0}
                className="border-destructive/30 text-destructive hover:bg-destructive/10 hover:text-destructive"
              >
                <Trash2 aria-hidden="true" className="size-3.5" />
                Clear traces
              </Button>
            </AlertDialogTrigger>
            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle>Clear traces?</AlertDialogTitle>
                <AlertDialogDescription>
                  {selected
                    ? `This permanently deletes all traces and spans in ${selected.name}. This cannot be undone.`
                    : "This permanently deletes all traces and spans across all of your projects. This cannot be undone."}
                </AlertDialogDescription>
              </AlertDialogHeader>
              {clearError ? (
                <p
                  role="alert"
                  className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive"
                >
                  {clearError}
                </p>
              ) : null}
              <AlertDialogFooter>
                <AlertDialogCancel disabled={clearing}>Cancel</AlertDialogCancel>
                <AlertDialogAction
                  variant="destructive"
                  disabled={clearing}
                  onClick={(event) => {
                    event.preventDefault();
                    void handleClearTraces();
                  }}
                >
                  {clearing ? (
                    <>
                      <Loader2
                        aria-hidden="true"
                        className="size-3.5 animate-spin"
                      />
                      Clearing…
                    </>
                  ) : (
                    "Clear traces"
                  )}
                </AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
        </div>
      </div>

      <Card className="rounded-lg">
        <CardHeader className="gap-4">
          <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
            <CardTitle>Traces</CardTitle>
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative w-full sm:w-56">
                <Search
                  aria-hidden="true"
                  className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
                />
                <Input
                  value={queryDraft}
                  onChange={(event) => setQueryDraft(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") {
                      event.preventDefault();
                      applyQuery();
                    }
                  }}
                  placeholder="Search traces…"
                  aria-label="Search traces"
                  className="h-9 rounded-lg pl-8 pr-8 text-xs"
                />
                {queryDraft ? (
                  <button
                    type="button"
                    aria-label="Clear search text"
                    onClick={() => {
                      setQueryDraft("");
                      pushParams((params) => params.delete("q"));
                    }}
                    className="absolute right-1 top-1/2 inline-flex size-7 -translate-y-1/2 items-center justify-center rounded-md text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <X aria-hidden="true" className="size-3.5" />
                  </button>
                ) : null}
              </div>

              <Select
                value={provider}
                onValueChange={(value) =>
                  pushParams((params) => {
                    if (value === "all") params.delete("provider");
                    else params.set("provider", value);
                  })
                }
              >
                <SelectTrigger
                  className="h-9 w-full rounded-lg text-xs sm:w-36"
                  aria-label="Filter by provider"
                >
                  <SelectValue placeholder="Provider" />
                </SelectTrigger>
                <SelectContent className="rounded-lg">
                  {providerSelectOptions.map((option) => (
                    <SelectItem
                      key={option.value}
                      value={option.value}
                      className="rounded-lg text-xs"
                    >
                      {option.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>

              <div className="relative w-full sm:w-44">
                <Cpu
                  aria-hidden="true"
                  className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground"
                />
                <Input
                  value={modelDraft}
                  onChange={(event) => setModelDraft(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") {
                      event.preventDefault();
                      applyModel();
                    }
                  }}
                  placeholder="Filter model…"
                  aria-label="Filter by model"
                  className="h-9 rounded-lg pl-8 pr-8 font-mono text-xs"
                />
                {modelDraft ? (
                  <button
                    type="button"
                    aria-label="Clear model text"
                    onClick={() => {
                      setModelDraft("");
                      pushParams((params) => params.delete("model"));
                    }}
                    className="absolute right-1 top-1/2 inline-flex size-7 -translate-y-1/2 items-center justify-center rounded-md text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <X aria-hidden="true" className="size-3.5" />
                  </button>
                ) : null}
              </div>

              <Select
                value={status}
                onValueChange={(value) =>
                  pushParams((params) => {
                    if (value === "all") params.delete("status");
                    else params.set("status", value);
                  })
                }
              >
                <SelectTrigger
                  className="h-9 w-full rounded-lg text-xs sm:w-32"
                  aria-label="Filter by status"
                >
                  <SelectValue placeholder="Status" />
                </SelectTrigger>
                <SelectContent className="rounded-lg">
                  {STATUS_OPTIONS.map((option) => (
                    <SelectItem
                      key={option.value}
                      value={option.value}
                      className="rounded-lg text-xs"
                    >
                      {option.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>

              <Button
                type="button"
                variant={loopsOnly ? "default" : "outline"}
                size="sm"
                aria-pressed={loopsOnly}
                onClick={toggleLoops}
                className="h-9 gap-1.5 rounded-lg text-xs"
              >
                <AlertTriangle aria-hidden="true" className="size-3.5" />
                Loops (&ge;20 spans)
              </Button>
            </div>
          </div>

          {hasActiveFilters ? (
            <div className="flex flex-wrap items-center gap-2 text-xs">
              {query ? (
                <Badge
                  variant="secondary"
                  className="min-h-7 gap-1 rounded-lg py-0.5 pl-2.5 pr-1 text-[11px]"
                >
                  search: {query}
                  <button
                    type="button"
                    aria-label="Clear search filter"
                    className="inline-flex size-6 items-center justify-center rounded-md hover:bg-background/60 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    onClick={() => {
                      setQueryDraft("");
                      pushParams((params) => params.delete("q"));
                    }}
                  >
                    <X aria-hidden="true" className="size-3" />
                  </button>
                </Badge>
              ) : null}
              {status !== "all" ? (
                <Badge
                  variant="secondary"
                  className="min-h-7 gap-1 rounded-lg py-0.5 pl-2.5 pr-1 text-[11px]"
                >
                  status:{" "}
                  {STATUS_OPTIONS.find((o) => o.value === status)?.label ??
                    status}
                  <button
                    type="button"
                    aria-label="Clear status filter"
                    className="inline-flex size-6 items-center justify-center rounded-md hover:bg-background/60 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    onClick={() =>
                      pushParams((params) => params.delete("status"))
                    }
                  >
                    <X aria-hidden="true" className="size-3" />
                  </button>
                </Badge>
              ) : null}
              {model ? (
                <Badge
                  variant="secondary"
                  className="min-h-7 gap-1 rounded-lg py-0.5 pl-2.5 pr-1 font-mono text-[11px]"
                >
                  model: {model}
                  <button
                    type="button"
                    aria-label="Clear model filter"
                    className="inline-flex size-6 items-center justify-center rounded-md hover:bg-background/60 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    onClick={() => {
                      setModelDraft("");
                      pushParams((params) => params.delete("model"));
                    }}
                  >
                    <X aria-hidden="true" className="size-3" />
                  </button>
                </Badge>
              ) : null}
              {provider !== "all" ? (
                <Badge
                  variant="secondary"
                  className="min-h-7 gap-1 rounded-lg py-0.5 pl-2.5 pr-1 text-[11px]"
                >
                  provider:{" "}
                  {providerSelectOptions.find((o) => o.value === provider)
                    ?.label ?? provider}
                  <button
                    type="button"
                    aria-label="Clear provider filter"
                    className="inline-flex size-6 items-center justify-center rounded-md hover:bg-background/60 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    onClick={() =>
                      pushParams((params) => params.delete("provider"))
                    }
                  >
                    <X aria-hidden="true" className="size-3" />
                  </button>
                </Badge>
              ) : null}
              {loopsOnly ? (
                <Badge
                  variant="secondary"
                  className="min-h-7 gap-1 rounded-lg py-0.5 pl-2.5 pr-1 text-[11px]"
                >
                  loops (&ge;20 spans)
                  <button
                    type="button"
                    aria-label="Clear loops filter"
                    className="inline-flex size-6 items-center justify-center rounded-md hover:bg-background/60 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    onClick={() =>
                      pushParams((params) => params.delete("loops"))
                    }
                  >
                    <X aria-hidden="true" className="size-3" />
                  </button>
                </Badge>
              ) : null}
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="min-h-7 rounded-lg px-2.5 text-xs text-muted-foreground hover:text-foreground"
                onClick={clearFilters}
              >
                Clear all
              </Button>
            </div>
          ) : null}
        </CardHeader>
        <CardContent className="pb-4">
          {loadError ? (
            <StatePanel
              tone="error"
              title="Could not load traces"
              description={loadError}
              action={<RefreshButton label="Try again" />}
            />
          ) : (
            <>
              <p className="mb-2 text-xs text-muted-foreground" aria-live="polite">
                {total === null
                  ? `Showing ${shown} trace${shown === 1 ? "" : "s"}`
                  : `Showing ${shown} of ${total} trace${total === 1 ? "" : "s"}`}
                {pending ? " · updating…" : ""}
              </p>

              <TraceTable
                traces={traces}
                onSelect={openTrace}
                emptyState={emptyState}
                showProject={!scopedToProject}
              />

              {cursor || (hasMore && nextCursor) ? (
                <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
                  {cursor ? (
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={pending}
                      onClick={() =>
                        pushParams((params) => params.delete("cursor"), {
                          resetCursor: true,
                        })
                      }
                    >
                      First page
                    </Button>
                  ) : null}
                  {hasMore && nextCursor ? (
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={pending}
                      onClick={() =>
                        pushParams((params) => params.set("cursor", nextCursor), {
                          resetCursor: false,
                        })
                      }
                    >
                      {pending ? "Loading…" : "Load more"}
                    </Button>
                  ) : null}
                </div>
              ) : null}
            </>
          )}
        </CardContent>
      </Card>

      <Sheet
        open={selectedTraceId !== null}
        onOpenChange={(open) => {
          if (!open) closeTrace();
        }}
      >
        <SheetContent
          side="right"
          className="flex w-full flex-col gap-0 overflow-y-auto sm:max-w-xl"
        >
          {selectedTraceId ? (
            <>
              <SheetHeader className="border-b">
                <SheetTitle className="text-sm">Trace detail</SheetTitle>
                <SheetDescription className="font-mono text-xs">
                  {selectedTraceId}
                </SheetDescription>
              </SheetHeader>
              <div className="flex-1 p-5">
                <TraceDetailView
                  traceId={selectedTraceId}
                  onClose={closeTrace}
                />
              </div>
            </>
          ) : null}
        </SheetContent>
      </Sheet>
    </div>
  );
}
