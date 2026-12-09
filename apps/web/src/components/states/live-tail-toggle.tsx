"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { Radio } from "lucide-react";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/**
 * Live Tail toggle — refreshes server-rendered trace/overview data every 3s
 * while active (automatically paused when the browser tab is hidden).
 */
export function LiveTailToggle({ intervalMs = 3000 }: { intervalMs?: number }) {
  const router = useRouter();
  const [live, setLive] = useState(false);

  useEffect(() => {
    if (!live) return;

    const tick = () => {
      if (typeof document !== "undefined" && document.hidden) return;
      router.refresh();
    };

    const id = window.setInterval(tick, intervalMs);
    return () => window.clearInterval(id);
  }, [live, intervalMs, router]);

  return (
    <Button
      type="button"
      variant={live ? "secondary" : "outline"}
      size="sm"
      onClick={() => setLive((prev) => !prev)}
      aria-pressed={live}
      className={cn(
        "gap-1.5",
        live && "border-success/40 bg-success/10 text-success hover:bg-success/15",
      )}
    >
      <span className="relative flex size-2">
        {live ? (
          <span className="absolute inline-flex size-full animate-ping rounded-lg bg-success opacity-75 motion-reduce:animate-none" />
        ) : null}
        <span
          className={cn(
            "relative inline-flex size-2 rounded-lg",
            live ? "bg-success" : "bg-muted-foreground/50",
          )}
        />
      </span>
      <Radio aria-hidden="true" className="size-3.5" />
      {live ? "Live: ON" : "Live tail"}
    </Button>
  );
}
