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

  async function onSeed() {
    setPending(true);
    try {
      const res = await fetch("/api/demo/seed", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ projectId }),
      });
      if (res.ok) {
        router.refresh();
      }
    } finally {
      setPending(false);
    }
  }

  return (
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
  );
}
