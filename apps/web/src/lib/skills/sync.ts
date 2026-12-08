import "server-only";

import { cpSync, existsSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";

import {
  discoverLocalSkills,
  type ProviderId,
} from "@/lib/skills/discover";

/**
 * Safe, non-destructive local skill sync between installed AI providers.
 *
 * SECURITY:
 *   The client never supplies filesystem paths — only `(skillId, sourceProvider,
 *   targetProvider)`. Source paths are resolved exclusively from our server-side
 *   `discoverLocalSkills()` scan, target folder names are strictly slug-validated,
 *   and existing destination folders are never overwritten.
 */

export type SyncTargetProvider = Exclude<ProviderId, "workspace">;

export const SYNC_TARGET_PROVIDERS: readonly SyncTargetProvider[] = [
  "claude",
  "codex",
  "antigravity",
  "agents",
  "cursor",
] as const;

export function getTargetSkillsRoot(
  target: SyncTargetProvider,
  home = homedir(),
): string {
  switch (target) {
    case "claude":
      return join(home, ".claude", "skills");
    case "codex":
      return join(home, ".codex", "skills");
    case "antigravity":
      return join(home, ".gemini", "antigravity", "skills");
    case "agents":
      return join(home, ".agents", "skills");
    case "cursor":
      return join(home, ".cursor", "skills");
  }
}

export type SkillSyncResult =
  | { ok: true; skillId: string; targetPath: string }
  | {
      ok: false;
      code: "not_found" | "already_exists" | "invalid_target" | "io_error";
      message: string;
    };

export function syncSkillToProvider(
  input: {
    skillId: string;
    sourceProvider: ProviderId;
    targetProvider: SyncTargetProvider;
  },
  options: { home?: string; cwd?: string } = {},
): SkillSyncResult {
  const { skillId, sourceProvider, targetProvider } = input;
  if (sourceProvider === targetProvider) {
    return {
      ok: false,
      code: "invalid_target",
      message: "Source and target providers must be different.",
    };
  }

  const home = options.home ?? homedir();
  const discovery = discoverLocalSkills({ home, cwd: options.cwd });
  const skill = discovery.skills.find((s) => s.id === skillId);
  const sourceStatus = skill?.providers[sourceProvider];

  if (!skill || !sourceStatus?.installed || !sourceStatus.sourcePath) {
    return {
      ok: false,
      code: "not_found",
      message: `Skill "${skillId}" was not found on ${sourceProvider}.`,
    };
  }

  const sourceDir = dirname(sourceStatus.sourcePath);
  const rawSlug = basename(sourceDir)
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  const slug = rawSlug || skillId.replace(/[^a-z0-9_-]+/g, "-");

  if (!/^[a-z0-9][a-z0-9_-]*$/.test(slug)) {
    return {
      ok: false,
      code: "invalid_target",
      message: "Invalid skill folder name.",
    };
  }

  const targetRoot = resolve(getTargetSkillsRoot(targetProvider, home));
  const targetDir = resolve(targetRoot, slug);

  // Containment check: ensure targetDir stays strictly inside targetRoot.
  if (!targetDir.startsWith(targetRoot)) {
    return {
      ok: false,
      code: "invalid_target",
      message: "Target path escapes skills root.",
    };
  }

  if (existsSync(targetDir)) {
    return {
      ok: false,
      code: "already_exists",
      message: `Skill "${slug}" already exists in ${targetProvider}.`,
    };
  }

  try {
    mkdirSync(targetRoot, { recursive: true });
    cpSync(sourceDir, targetDir, {
      recursive: true,
      force: false,
      errorOnExist: true,
      filter: (src) => {
        const name = basename(src);
        return name !== "node_modules" && name !== ".git";
      },
    });
    return { ok: true, skillId: skill.id, targetPath: targetDir };
  } catch (err) {
    return {
      ok: false,
      code: "io_error",
      message: err instanceof Error ? err.message : "Failed to copy skill.",
    };
  }
}
