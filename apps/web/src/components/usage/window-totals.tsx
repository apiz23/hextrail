"use client";

import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  formatTokenCount,
  formatUsd,
} from "@/components/usage/provider-charts";

export interface WindowTotals {
  key: "24h" | "7d" | "30d" | "90d";
  label: string;
  costUsd: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  calls: number;
  sessions: number;
}

function rowTotalTokens(row: WindowTotals): number {
  return (
    row.inputTokens +
    row.outputTokens +
    row.cacheReadTokens +
    row.cacheWriteTokens
  );
}

function relativePercent(value: number, max: number): number {
  if (!Number.isFinite(value) || !Number.isFinite(max) || max <= 0) return 0;
  return Math.min(100, Math.max(0, (value / max) * 100));
}

export function WindowTotalsCard({
  windows,
}: {
  windows: readonly WindowTotals[];
}) {
  const maxCost = windows.reduce(
    (max, row) => Math.max(max, row.costUsd),
    0,
  );
  const maxTokens = windows.reduce(
    (max, row) => Math.max(max, rowTotalTokens(row)),
    0,
  );

  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle>Totals by window</CardTitle>
        <CardDescription>
          Estimated cost and tokens for the last 24 hours, 7, 30, and 90 days.
        </CardDescription>
      </CardHeader>
      <CardContent className="pt-2">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Window</TableHead>
              <TableHead className="text-right">Cost</TableHead>
              <TableHead className="text-right">Tokens</TableHead>
              <TableHead className="text-right">Input</TableHead>
              <TableHead className="text-right">Output</TableHead>
              <TableHead className="text-right">Cache read</TableHead>
              <TableHead className="text-right">Cache write</TableHead>
              <TableHead className="text-right">Calls</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {windows.map((row) => {
              const totalTokens = rowTotalTokens(row);
              const costPct = relativePercent(row.costUsd, maxCost);
              const tokensPct = relativePercent(totalTokens, maxTokens);

              return (
                <TableRow key={row.key}>
                  <TableCell className="text-xs font-medium text-foreground">
                    {row.label}
                  </TableCell>
                  <TableCell className="text-right font-mono text-xs tabular-nums">
                    <div>{formatUsd(row.costUsd)}</div>
                    <div
                      aria-hidden="true"
                      className="mt-1 ml-auto h-1 w-full max-w-24 overflow-hidden rounded-full bg-muted"
                    >
                      <div
                        className="h-full bg-primary"
                        style={{ width: `${costPct}%` }}
                      />
                    </div>
                  </TableCell>
                  <TableCell className="text-right font-mono text-xs tabular-nums">
                    <div>{formatTokenCount(totalTokens)}</div>
                    <div
                      aria-hidden="true"
                      className="mt-1 ml-auto h-1 w-full max-w-24 overflow-hidden rounded-full bg-muted"
                    >
                      <div
                        className="h-full bg-primary"
                        style={{ width: `${tokensPct}%` }}
                      />
                    </div>
                  </TableCell>
                  <TableCell className="text-right font-mono text-xs tabular-nums">
                    {formatTokenCount(row.inputTokens)}
                  </TableCell>
                  <TableCell className="text-right font-mono text-xs tabular-nums">
                    {formatTokenCount(row.outputTokens)}
                  </TableCell>
                  <TableCell className="text-right font-mono text-xs tabular-nums">
                    {formatTokenCount(row.cacheReadTokens)}
                  </TableCell>
                  <TableCell className="text-right font-mono text-xs tabular-nums">
                    {formatTokenCount(row.cacheWriteTokens)}
                  </TableCell>
                  <TableCell className="text-right font-mono text-xs tabular-nums">
                    {row.calls.toLocaleString("en-US")}
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </CardContent>
    </Card>
  );
}
