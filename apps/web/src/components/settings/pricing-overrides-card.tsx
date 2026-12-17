"use client";

import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";
import { Coins, Loader2, Plus, Search, Trash2 } from "lucide-react";

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Separator } from "@/components/ui/separator";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { DEFAULT_MODEL_PRICING } from "@/lib/queries/pricing";

export interface PricingOverrideEntry {
  inputPer1M: number;
  outputPer1M: number;
  cacheReadPer1M?: number;
  cacheWritePer1M?: number;
}

export interface PricingOverridesCardProps {
  initialCustomPricing: Record<string, PricingOverrideEntry>;
}

function formatRate(value: number | undefined): string {
  if (value === undefined || !Number.isFinite(value)) return "—";
  if (value === 0) return "$0";
  if (value < 0.01) return `$${value.toFixed(4)}`;
  return `$${value.toFixed(3).replace(/0+$/, "").replace(/\.$/, "")}`;
}

function parseOptionalRate(raw: string): number | undefined | "invalid" {
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  const num = Number(trimmed);
  if (!Number.isFinite(num) || num < 0 || num > 10_000) return "invalid";
  return num;
}

export function PricingOverridesCard({
  initialCustomPricing,
}: PricingOverridesCardProps) {
  const router = useRouter();
  const [overrides, setOverrides] =
    useState<Record<string, PricingOverrideEntry>>(initialCustomPricing);

  const [pattern, setPattern] = useState("");
  const [inputPer1M, setInputPer1M] = useState("");
  const [outputPer1M, setOutputPer1M] = useState("");
  const [cacheReadPer1M, setCacheReadPer1M] = useState("");
  const [cacheWritePer1M, setCacheWritePer1M] = useState("");
  const [catalogSearch, setCatalogSearch] = useState("");

  const [saving, setSaving] = useState(false);
  const [pendingRemoveKey, setPendingRemoveKey] = useState<string | null>(null);
  const [notice, setNotice] = useState<{
    tone: "success" | "error";
    text: string;
  } | null>(null);

  const overrideEntries = useMemo(
    () =>
      Object.entries(overrides).sort(([a], [b]) => a.localeCompare(b)),
    [overrides],
  );

  const filteredBuiltins = useMemo(() => {
    const q = catalogSearch.trim().toLowerCase();
    if (!q) return DEFAULT_MODEL_PRICING;
    return DEFAULT_MODEL_PRICING.filter(
      (entry) =>
        entry.label.toLowerCase().includes(q) ||
        entry.pattern.toLowerCase().includes(q) ||
        (entry.provider?.toLowerCase().includes(q) ?? false),
    );
  }, [catalogSearch]);

  async function saveCustomPricing(
    nextPricing: Record<string, PricingOverrideEntry>,
    successMessage: string,
  ) {
    setSaving(true);
    setNotice(null);

    try {
      const res = await fetch("/api/settings", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ customPricing: nextPricing }),
      });

      const body = (await res.json().catch(() => null)) as {
        settings?: { customPricing?: Record<string, PricingOverrideEntry> };
        error?: { message?: string };
      } | null;

      if (!res.ok) {
        setNotice({
          tone: "error",
          text: body?.error?.message ?? "Could not save pricing overrides.",
        });
        return false;
      }

      setOverrides(body?.settings?.customPricing ?? nextPricing);
      setNotice({ tone: "success", text: successMessage });
      router.refresh();
      return true;
    } catch {
      setNotice({
        tone: "error",
        text: "Could not reach server to save pricing overrides.",
      });
      return false;
    } finally {
      setSaving(false);
    }
  }

  async function handleAddOverride(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setNotice(null);

    const key = pattern.trim();
    if (!key || key.length > 120) {
      setNotice({
        tone: "error",
        text: "Enter a model substring or identifier (1-120 characters).",
      });
      return;
    }

    const parsedInput = parseOptionalRate(inputPer1M);
    const parsedOutput = parseOptionalRate(outputPer1M);
    const parsedCacheRead = parseOptionalRate(cacheReadPer1M);
    const parsedCacheWrite = parseOptionalRate(cacheWritePer1M);

    if (
      parsedInput === undefined ||
      parsedInput === "invalid" ||
      parsedOutput === undefined ||
      parsedOutput === "invalid" ||
      parsedCacheRead === "invalid" ||
      parsedCacheWrite === "invalid"
    ) {
      setNotice({
        tone: "error",
        text: "Rates must be valid numbers between 0 and 10,000 USD per 1M tokens.",
      });
      return;
    }

    const entry: PricingOverrideEntry = {
      inputPer1M: parsedInput,
      outputPer1M: parsedOutput,
      ...(parsedCacheRead !== undefined ? { cacheReadPer1M: parsedCacheRead } : {}),
      ...(parsedCacheWrite !== undefined
        ? { cacheWritePer1M: parsedCacheWrite }
        : {}),
    };

    const nextPricing: Record<string, PricingOverrideEntry> = {
      ...overrides,
      [key]: entry,
    };

    const ok = await saveCustomPricing(
      nextPricing,
      `Saved custom pricing override for "${key}".`,
    );
    if (ok) {
      setPattern("");
      setInputPer1M("");
      setOutputPer1M("");
      setCacheReadPer1M("");
      setCacheWritePer1M("");
    }
  }

  async function handleRemoveOverride(key: string) {
    const nextPricing = { ...overrides };
    delete nextPricing[key];
    const ok = await saveCustomPricing(
      nextPricing,
      `Removed custom pricing override for "${key}".`,
    );
    if (ok) {
      setPendingRemoveKey(null);
    }
  }

  function prefillFromBuiltin(entry: (typeof DEFAULT_MODEL_PRICING)[number]) {
    const cleanPattern = entry.id ?? entry.pattern;
    setPattern(cleanPattern);
    setInputPer1M(String(entry.inputPer1M));
    setOutputPer1M(String(entry.outputPer1M));
    setCacheReadPer1M(
      entry.cacheReadPer1M !== undefined ? String(entry.cacheReadPer1M) : "",
    );
    setCacheWritePer1M(
      entry.cacheWritePer1M !== undefined ? String(entry.cacheWritePer1M) : "",
    );
    setNotice(null);
  }

  return (
    <Card className="rounded-lg">
      <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-2 space-y-0">
        <div className="space-y-1">
          <CardTitle className="flex items-center gap-2 text-base">
            <Coins
              aria-hidden="true"
              className="size-4 text-muted-foreground"
            />
            Custom Model Pricing
          </CardTitle>
          <CardDescription>
            Override USD per 1M token rates for any model substring. Custom
            overrides take priority over the built-in catalog.
          </CardDescription>
        </div>
        <Badge
          variant="secondary"
          className="rounded-lg font-mono text-[11px] tabular-nums"
        >
          {overrideEntries.length} custom · {DEFAULT_MODEL_PRICING.length}{" "}
          built-in
        </Badge>
      </CardHeader>

      <CardContent className="space-y-5">
        <form onSubmit={handleAddOverride} className="space-y-3 rounded-lg border bg-muted/20 p-3">
          <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
            Add or update override (USD / 1M tokens)
          </p>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
            <div className="space-y-1 sm:col-span-2 lg:col-span-1">
              <Label htmlFor="pricing-pattern" className="text-xs">
                Model match
              </Label>
              <Input
                id="pricing-pattern"
                value={pattern}
                onChange={(e) => setPattern(e.target.value)}
                placeholder="e.g. claude-sonnet-4"
                maxLength={120}
                className="h-8 rounded-lg font-mono text-xs"
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="pricing-input" className="text-xs">
                Input / 1M
              </Label>
              <Input
                id="pricing-input"
                type="number"
                min={0}
                max={10000}
                step="any"
                value={inputPer1M}
                onChange={(e) => setInputPer1M(e.target.value)}
                placeholder="3.00"
                className="h-8 rounded-lg font-mono text-xs tabular-nums"
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="pricing-output" className="text-xs">
                Output / 1M
              </Label>
              <Input
                id="pricing-output"
                type="number"
                min={0}
                max={10000}
                step="any"
                value={outputPer1M}
                onChange={(e) => setOutputPer1M(e.target.value)}
                placeholder="15.00"
                className="h-8 rounded-lg font-mono text-xs tabular-nums"
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="pricing-cache-read" className="text-xs">
                Cache Read
              </Label>
              <Input
                id="pricing-cache-read"
                type="number"
                min={0}
                max={10000}
                step="any"
                value={cacheReadPer1M}
                onChange={(e) => setCacheReadPer1M(e.target.value)}
                placeholder="0.30"
                className="h-8 rounded-lg font-mono text-xs tabular-nums"
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="pricing-cache-write" className="text-xs">
                Cache Write
              </Label>
              <Input
                id="pricing-cache-write"
                type="number"
                min={0}
                max={10000}
                step="any"
                value={cacheWritePer1M}
                onChange={(e) => setCacheWritePer1M(e.target.value)}
                placeholder="3.75"
                className="h-8 rounded-lg font-mono text-xs tabular-nums"
              />
            </div>
          </div>

          <div className="flex items-center justify-end">
            <Button
              type="submit"
              size="sm"
              className="h-8 gap-1.5 rounded-lg text-xs"
              disabled={saving || !pattern.trim() || !inputPer1M || !outputPer1M}
            >
              {saving ? (
                <Loader2 aria-hidden="true" className="size-3.5 animate-spin" />
              ) : (
                <Plus aria-hidden="true" className="size-3.5" />
              )}
              Save override
            </Button>
          </div>
        </form>

        {notice ? (
          <p
            role="status"
            className={`rounded-lg border px-3 py-2 text-xs font-medium ${
              notice.tone === "error"
                ? "border-destructive/40 bg-destructive/10 text-destructive"
                : "border-success/40 bg-success/10 text-success"
            }`}
          >
            {notice.text}
          </p>
        ) : null}

        {overrideEntries.length > 0 ? (
          <div className="space-y-2">
            <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
              Active custom overrides
            </p>
            <Table containerClassName="max-h-72 overflow-y-auto overscroll-contain rounded-md border">
              <TableHeader className="sticky top-0 z-10 bg-card [&_th]:bg-card">
                <TableRow>
                  <TableHead className="text-xs">Model match</TableHead>
                  <TableHead className="text-right text-xs">
                    Input / 1M
                  </TableHead>
                  <TableHead className="text-right text-xs">
                    Output / 1M
                  </TableHead>
                  <TableHead className="text-right text-xs">Cache R</TableHead>
                  <TableHead className="text-right text-xs">Cache W</TableHead>
                  <TableHead className="w-16 text-right text-xs">
                    Remove
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {overrideEntries.map(([key, rates]) => (
                  <TableRow key={key}>
                    <TableCell className="font-mono text-xs font-medium">
                      {key}
                    </TableCell>
                    <TableCell className="text-right font-mono text-xs tabular-nums">
                      {formatRate(rates.inputPer1M)}
                    </TableCell>
                    <TableCell className="text-right font-mono text-xs tabular-nums">
                      {formatRate(rates.outputPer1M)}
                    </TableCell>
                    <TableCell className="text-right font-mono text-xs tabular-nums">
                      {formatRate(rates.cacheReadPer1M)}
                    </TableCell>
                    <TableCell className="text-right font-mono text-xs tabular-nums">
                      {formatRate(rates.cacheWritePer1M)}
                    </TableCell>
                    <TableCell className="text-right">
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        className="size-8 rounded-lg text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                        disabled={saving}
                        aria-label={`Remove custom price for ${key}`}
                        onClick={() => setPendingRemoveKey(key)}
                      >
                        <Trash2 aria-hidden="true" className="size-3.5" />
                      </Button>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        ) : null}

        <Separator />

        <details className="group space-y-2.5">
          <summary className="flex cursor-pointer list-none items-center justify-between gap-2 rounded-lg py-1 text-xs font-semibold uppercase tracking-wider text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
            <span>
              Built-in catalog rates ({DEFAULT_MODEL_PRICING.length} models · USD / 1M tokens)
            </span>
            <span className="text-[11px] font-normal normal-case tracking-normal text-muted-foreground">
              <span className="group-open:hidden">Show catalog</span>
              <span className="hidden group-open:inline">Hide catalog</span>
            </span>
          </summary>

          <div className="space-y-2.5 pt-1">
            <div className="relative w-full sm:w-56">
              <Search
                aria-hidden="true"
                className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground"
              />
              <Input
                value={catalogSearch}
                onChange={(e) => setCatalogSearch(e.target.value)}
                placeholder="Filter built-in models…"
                aria-label="Filter built-in models"
                className="h-8 rounded-lg pl-8 text-xs"
              />
            </div>

            <div className="max-h-72 overflow-auto rounded-lg border">
              <table className="w-full caption-bottom text-sm">
                <TableHeader className="sticky top-0 z-10 bg-card">
                  <TableRow>
                    <TableHead className="bg-card text-xs">Model</TableHead>
                    <TableHead className="hidden bg-card text-xs sm:table-cell">
                      Provider
                    </TableHead>
                    <TableHead className="bg-card text-right text-xs">Input</TableHead>
                    <TableHead className="bg-card text-right text-xs">Output</TableHead>
                    <TableHead className="hidden bg-card text-right text-xs md:table-cell">
                      Cache R / W
                    </TableHead>
                    <TableHead className="w-20 bg-card text-right text-xs">
                      Action
                    </TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {filteredBuiltins.map((entry) => (
                    <TableRow key={entry.id ?? entry.pattern}>
                      <TableCell className="text-xs">
                        <div className="font-medium text-foreground">
                          {entry.label}
                        </div>
                        <div className="font-mono text-[10px] text-muted-foreground">
                          {entry.pattern}
                        </div>
                      </TableCell>
                      <TableCell className="hidden text-xs text-muted-foreground sm:table-cell">
                        {entry.provider ?? "—"}
                      </TableCell>
                      <TableCell className="text-right font-mono text-xs tabular-nums">
                        {formatRate(entry.inputPer1M)}
                      </TableCell>
                      <TableCell className="text-right font-mono text-xs tabular-nums">
                        {formatRate(entry.outputPer1M)}
                      </TableCell>
                      <TableCell className="hidden text-right font-mono text-xs text-muted-foreground tabular-nums md:table-cell">
                        {formatRate(entry.cacheReadPer1M)} /{" "}
                        {formatRate(entry.cacheWritePer1M)}
                      </TableCell>
                      <TableCell className="text-right">
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          className="h-8 rounded-lg px-2.5 text-xs"
                          onClick={() => prefillFromBuiltin(entry)}
                        >
                          Override
                        </Button>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </table>
            </div>
          </div>
        </details>
      </CardContent>

      <AlertDialog
        open={pendingRemoveKey !== null}
        onOpenChange={(open) => {
          if (!open && !saving) setPendingRemoveKey(null);
        }}
      >
        <AlertDialogContent className="rounded-lg">
          <AlertDialogHeader>
            <AlertDialogTitle>Remove custom pricing override?</AlertDialogTitle>
            <AlertDialogDescription>
              Cost estimates for{" "}
              <span className="font-mono text-foreground">
                {pendingRemoveKey}
              </span>{" "}
              will revert to the built-in pricing catalog.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={saving}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={saving}
              onClick={(event) => {
                event.preventDefault();
                if (pendingRemoveKey) {
                  void handleRemoveOverride(pendingRemoveKey);
                }
              }}
            >
              {saving ? (
                <>
                  <Loader2 aria-hidden="true" className="size-3.5 animate-spin" />
                  Removing…
                </>
              ) : (
                "Remove override"
              )}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Card>
  );
}
