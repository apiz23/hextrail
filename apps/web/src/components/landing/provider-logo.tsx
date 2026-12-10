import { cn } from "@/lib/utils";

/**
 * Brand marks for the coding agents Hextrail reads from.
 *
 * The SVGs live in `public/logos/` (downloaded from thesvg.org) so the
 * landing page stays local-first — no runtime hotlinks to a third party.
 */

export type ProviderKey =
  | "claude"
  | "codex"
  | "antigravity"
  | "gemini"
  | "cursor"
  | "opencode";

interface ProviderMeta {
  readonly src: string;
  readonly label: string;
  /** Monochrome marks are inverted in dark mode so they stay visible. */
  readonly invertOnDark?: boolean;
}

export const PROVIDER_META: Record<ProviderKey, ProviderMeta> = {
  claude: { src: "/logos/claude.svg", label: "Claude Code" },
  codex: { src: "/logos/codex.svg", label: "Codex", invertOnDark: true },
  antigravity: { src: "/logos/antigravity.svg", label: "Antigravity" },
  gemini: { src: "/logos/gemini.svg", label: "Gemini CLI" },
  cursor: { src: "/logos/cursor.svg", label: "Cursor", invertOnDark: true },
  opencode: { src: "/logos/opencode.svg", label: "OpenCode", invertOnDark: true },
};

export function ProviderLogo({
  provider,
  className,
  size = "size-4",
}: {
  provider: ProviderKey;
  className?: string;
  size?: string;
}) {
  const meta = PROVIDER_META[provider];
  return (
    // Static, local SVG asset — the optimizer is unnecessary and SVG-aware
    // next/image needs extra config, so a plain img is intentional here.
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={meta.src}
      alt=""
      aria-hidden="true"
      width={16}
      height={16}
      className={cn(
        size,
        "shrink-0 object-contain",
        meta.invertOnDark && "dark:invert",
        className,
      )}
    />
  );
}
