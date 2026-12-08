import type { Metadata } from "next";
import { redirect } from "next/navigation";

import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Separator } from "@/components/ui/separator";
import { ApiKeysCard } from "@/components/api-keys/api-keys-card";
import { QuickConnectCard } from "@/components/settings/quick-connect-card";
import { StatePanel } from "@/components/states/state-panel";
import { listApiKeys } from "@/lib/api-keys/keys";
import {
  loadDashboardContext,
  type DashboardSearchParams,
} from "@/lib/queries/dashboard";
import { getStorageMode } from "@/lib/supabase/service";

/**
 * Settings.
 *
 * Shows the signed-in account and full API key management for the user's
 * projects. The raw key is not recoverable: only its SHA-256 hash is stored,
 * so there is nothing on this page that could leak a usable credential.
 */

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Settings",
};

export default async function SettingsPage({
  searchParams,
}: {
  searchParams: Promise<DashboardSearchParams>;
}) {
  const loaded = await loadDashboardContext(await searchParams);

  if (!loaded.ok) {
    if (loaded.reason === "unauthorized") redirect("/login?next=/settings");
    return (
      <StatePanel
        tone="error"
        title="Could not load settings"
        description={loaded.message}
      />
    );
  }

  const { session, projects } = loaded.context;

  const keyResult = await listApiKeys(session.user);
  const keys = keyResult.ok ? keyResult.data : [];
  const storageMode = getStorageMode();

  return (
    <div className="max-w-3xl space-y-6">
      <div className="space-y-1">
        <h1 className="text-2xl font-semibold tracking-tight">Settings</h1>
        <p className="text-sm text-muted-foreground">
          Manage your local account, API keys, and SDK connection.
        </p>
      </div>

      <ApiKeysCard
        initialKeys={keys}
        projects={projects.map((project) => ({
          id: project.id,
          name: project.name,
        }))}
        initialError={keyResult.ok ? null : "Could not load API keys."}
      />

      <QuickConnectCard />

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Account &amp; Storage</CardTitle>
          <CardDescription>
            {storageMode === "sqlite"
              ? "Running locally on SQLite (.hextrail/hextrail.db). Your traces stay on your machine."
              : "Connected to Supabase PostgreSQL."}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-2 text-sm">
          <div className="flex justify-between gap-4">
            <span className="text-muted-foreground">Email</span>
            <span className="truncate">{session.user.email}</span>
          </div>
          <div className="flex justify-between gap-4">
            <span className="text-muted-foreground">Name</span>
            <span>{session.user.displayName ?? "—"}</span>
          </div>
          <div className="flex justify-between gap-4">
            <span className="text-muted-foreground">Storage</span>
            <span className="font-mono text-xs">
              {storageMode === "sqlite" ? "Local SQLite" : "Supabase Postgres"}
            </span>
          </div>
        </CardContent>
      </Card>

      <Separator />
      <p className="text-xs text-muted-foreground">
        API keys are shown once at creation and stored as SHA-256 hashes. To
        rotate a key, create a new one and revoke the old one.
      </p>
    </div>
  );
}
