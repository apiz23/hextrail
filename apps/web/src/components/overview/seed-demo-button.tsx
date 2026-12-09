"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Sparkles } from "lucide-react";

import { Button } from "@/components/ui/button";
import { useProject } from "@/components/project-context";

export function SeedDemoButton({
  variant = "outline",
  label = "Send demo traces",
}: {
  variant?: "default" | "outline" | "secondary";
  label?: string;
}) {
  const router = useRouter();
  const { projectId } = useProject();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function onSeed() {
    setPending(true);
    setError(null);
    try {
      const res = await fetch("/api/demo/seed", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ projectId }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as {
          error?: { message?: string };
        } | null;
        setError(body?.error?.message ?? "Could not load sample traces.");
        return;
      }
      router.refresh();
    } catch {
      setError("Could not reach server.");
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="inline-flex flex-wrap items-center gap-2">
      <Button
        type="button"
        variant={variant}
        size="sm"
        className="gap-1.5"
        onClick={onSeed}
        disabled={pending}
      >
        <Sparkles aria-hidden="true" className="size-3.5" />
        {pending ? "Sending…" : label}
      </Button>
      {error ? (
        <span role="alert" className="text-xs text-destructive">
          {error}
        </span>
      ) : null}
    </div>
  );
}
