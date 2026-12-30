import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";

import { Button } from "@/components/ui/button";
import {
  Card,
  CardAction,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Separator } from "@/components/ui/separator";
import { ApiKeysCard } from "@/components/api-keys/api-keys-card";
import { LocalStorageCard } from "@/components/settings/local-storage-card";
import { PricingOverridesCard } from "@/components/settings/pricing-overrides-card";
import { QuickConnectCard } from "@/components/settings/quick-connect-card";
import { StatePanel } from "@/components/states/state-panel";
import { listApiKeys } from "@/lib/api-keys/keys";
import { isAuthRequired } from "@/lib/auth/session";
import { getAllSettings, getDbStats } from "@/lib/db";
import {
  loadDashboardContext,
  type DashboardSearchParams,
} from "@/lib/queries/dashboard";
import { getBackgroundSyncStatus } from "@/lib/sync/background-sync";

/**
 * Settings.
 *
 * Shows local SQLite storage & retention controls, custom model pricing
 * overrides, API key management, and SDK/OTLP quick connect snippets.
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
  const dbStats = getDbStats();
  const settings = getAllSettings();
  const authRequired = isAuthRequired();
  const autoSync = getBackgroundSyncStatus();

  return (
    // Proton Pass and similar password managers inject attributes such as
    // `data-protonpass-form` into form-like containers after SSR. Suppress the
    // resulting attribute mismatch on this wrapper; app state is unchanged.
    <div className="w-full space-y-6" suppressHydrationWarning>
      <div className="space-y-1">
        <h1 className="text-2xl font-extrabold tracking-tight">Settings</h1>
        <p className="text-sm text-muted-foreground">
          Manage local SQLite storage, retention, custom model pricing, API
          keys, and SDK/OTLP connection.
        </p>
      </div>

      <LocalStorageCard
        userEmail={session.user.email}
        userDisplayName={session.user.displayName}
        authRequired={authRequired}
        initialDbStats={dbStats}
        initialRetentionDays={settings.retentionDays}
        dailyBudgetUsd={settings.dailyBudgetUsd}
        autoSync={autoSync}
      />

      <PricingOverridesCard initialCustomPricing={settings.customPricing} />

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Projects</CardTitle>
          <CardDescription>
            Optional. Keep the usage of another app apart from this
            computer&apos;s sessions.
          </CardDescription>
          <CardAction>
            <Button variant="outline" size="sm" className="rounded-lg" asChild>
              <Link href="/projects">Manage projects</Link>
            </Button>
          </CardAction>
        </CardHeader>
      </Card>

      <ApiKeysCard
        initialKeys={keys}
        projects={projects.map((project) => ({
          id: project.id,
          name: project.name,
        }))}
        initialError={keyResult.ok ? null : "Could not load API keys."}
      />

      <QuickConnectCard />

      <Separator />
      <p className="text-xs text-muted-foreground">
        API keys are shown once at creation and stored as SHA-256 hashes. To
        rotate a key, create a new one and revoke the old one.
      </p>
    </div>
  );
}
