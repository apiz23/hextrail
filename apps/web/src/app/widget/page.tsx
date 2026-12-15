import type { Metadata } from "next";
import { redirect } from "next/navigation";

import { StatePanel } from "@/components/states/state-panel";
import { WidgetHud } from "@/components/widget/widget-hud";
import { requireSession } from "@/lib/auth/require-session";
import {
  DEFAULT_WIDGET_WINDOW,
  buildWidgetSnapshot,
  isWidgetWindow,
} from "@/lib/queries/widget";

export const metadata: Metadata = {
  title: "Widget HUD",
  description: "Compact local-first telemetry HUD for Hextrail.",
};

export const dynamic = "force-dynamic";

export default async function WidgetPage({
  searchParams,
}: {
  searchParams: Promise<{ window?: string | string[] }>;
}) {
  const access = await requireSession();
  if (!access) redirect("/login?next=/widget");

  const params = await searchParams;
  const rawWindow = Array.isArray(params.window) ? params.window[0] : params.window;
  const windowKey = isWidgetWindow(rawWindow) ? rawWindow : DEFAULT_WIDGET_WINDOW;

  const result = await buildWidgetSnapshot(access.session.user, {
    window: windowKey,
  });

  return (
    <main className="flex min-h-screen items-center justify-center bg-background p-4 sm:p-6">
      {result.ok ? (
        <WidgetHud initialSnapshot={result.data} />
      ) : (
        <StatePanel
          tone="error"
          headingAs="h1"
          title="Could not load widget telemetry"
          description={result.error.message}
        />
      )}
    </main>
  );
}
