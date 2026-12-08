"use client";

import Link from "next/link";
import { CheckCircle2, Puzzle, Rocket, Settings } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { SeedDemoButton } from "@/components/overview/seed-demo-button";
import { SyncLocalButton } from "@/components/overview/sync-local-button";

export function FirstRunCard({
  detectedProviders,
  totalSkills,
}: {
  detectedProviders: number;
  totalSkills: number;
}) {
  return (
    <Card className="border-primary/25 bg-primary/[0.03]">
      <CardHeader className="pb-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Rocket aria-hidden="true" className="size-4 text-primary" />
            <CardTitle className="text-base">
              First-time local setup detected
            </CardTitle>
          </div>
          <Badge variant="secondary" className="text-xs">
            Local SQLite Ready
          </Badge>
        </div>
        <CardDescription>
          Welcome to Hextrail! Your local database is ready and we scanned your
          machine for AI coding providers.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="grid grid-cols-1 gap-2.5 text-xs sm:grid-cols-3">
          <div className="flex items-center gap-2 rounded-md border bg-background/70 px-3 py-2">
            <CheckCircle2 aria-hidden="true" className="size-4 shrink-0 text-success" />
            <span>Local SQLite active (zero cloud)</span>
          </div>
          <div className="flex items-center gap-2 rounded-md border bg-background/70 px-3 py-2">
            <Puzzle aria-hidden="true" className="size-4 shrink-0 text-primary" />
            <span>
              <strong>{detectedProviders}</strong> providers ·{" "}
              <strong>{totalSkills}</strong> skills found
            </span>
          </div>
          <div className="flex items-center gap-2 rounded-md border bg-background/70 px-3 py-2">
            <Settings aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
            <span>Mint a key in Settings to trace agents</span>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <SyncLocalButton variant="default" label="Sync Claude / Codex / Antigravity" />
          <SeedDemoButton variant="outline" label="Load sample traces" />
          <Button variant="outline" size="sm" asChild>
            <Link href="/skills">Inspect provider skills</Link>
          </Button>
          <Button variant="ghost" size="sm" asChild>
            <Link href="/settings">Create API key</Link>
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}
