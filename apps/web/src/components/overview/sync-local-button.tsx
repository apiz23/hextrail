"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { FolderSync, Loader2 } from "lucide-react";

import { Button } from "@/components/ui/button";
import { useProject } from "@/components/project-context";

interface SyncResponse {
  imported: number;
  updated?: number;
  skipped: number;
  scanned: number;
  byProvider?: {
    claude?: { imported: number; updated?: number };
    codex?: { imported: number; updated?: number };
    antigravity?: { imported: number; updated?: number };
    gemini?: { imported: number; updated?: number };
  };
}

export function SyncLocalButton({
  variant = "default",
  label = "Sync local sessions",
}: {
  variant?: "default" | "outline" | "secondary";
  label?: string;
}) {
  const router = useRouter();
  const { projectId } = useProject();
  const [pending, setPending] = useState(false);
  const [status, setStatus] = useState<string | null>(null);

  async function onSync() {
    setPending(true);
    setStatus(null);
    try {
      const res = await fetch("/api/sync/local", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ projectId }),
      });
      if (!res.ok) {
        setStatus("Sync failed");
        return;
      }
      const data = (await res.json()) as SyncResponse;
      const updated = data.updated ?? 0;
      if (data.imported > 0 && updated > 0) {
        setStatus(`+${data.imported} new · ${updated} updated`);
      } else if (data.imported > 0) {
        setStatus(`+${data.imported} synced`);
      } else if (updated > 0) {
        setStatus(`${updated} updated`);
      } else if (data.scanned === 0) {
        setStatus("No local sessions found");
      } else {
        setStatus("All up to date");
      }
      router.refresh();
    } catch {
      setStatus("Could not reach server");
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="inline-flex items-center gap-2">
      <Button
        type="button"
        variant={variant}
        size="sm"
        className="gap-1.5"
        onClick={onSync}
        disabled={pending}
      >
        {pending ? (
          <Loader2 aria-hidden="true" className="size-3.5 animate-spin" />
        ) : (
          <FolderSync aria-hidden="true" className="size-3.5" />
        )}
        {pending ? "Syncing…" : label}
      </Button>
      <span
        aria-live="polite"
        className={
          status
            ? "text-xs text-muted-foreground tabular-nums"
            : "sr-only"
        }
      >
        {status ?? ""}
      </span>
    </div>
  );
}
