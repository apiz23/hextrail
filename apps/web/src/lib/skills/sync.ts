import "server-only";

import { randomUUID } from "node:crypto";
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
} from "node:fs";
import { homedir } from "node:os";
import {
  basename,
  dirname,
  isAbsolute,
  join,
  relative,
  resolve,
  sep,
} from "node:path";

import {
  ALL_PROVIDER_IDS,
  discoverLocalSkills,
  resolveDefaultWorkspaceDir,
  type ProviderId,
} from "@/lib/skills/discover";

/**
 * Safe local skill sync and removal between installed AI providers.
 *
 * SECURITY:
 *   The client never supplies filesystem paths — only `(skillId, sourceProvider,
 *   targetProvider)`. Source and target paths are resolved exclusively from our
 *   server-side `discoverLocalSkills()` scan and `getTargetSkillsRoot()`.
 *   Target folder names are strictly slug-validated, containment is verified
 *   with `path.relative()`, existing folders are preserved unless `overwrite`
 *   is explicitly `true` (and only replaced if they directly contain `SKILL.md`),
 *   and `workspace` skills can never be removed.
 */

export type SyncTargetProvider = Exclude<ProviderId, "workspace">;

export const SYNC_TARGET_PROVIDERS: readonly SyncTargetProvider[] = [
  "claude",
  "codex",
  "antigravity",
  "agents",
  "cursor",
  "opencode",
] as const;

const DEFAULT_SOURCE_PRIORITY: readonly ProviderId[] = [
  "agents",
  "claude",
  "codex",
  "antigravity",
  "cursor",
  "opencode",
  "workspace",
];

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
      return join(home, ".gemini", "config", "skills");
    case "agents":
      return join(home, ".agents", "skills");
    case "cursor":
      return join(home, ".cursor", "skills");
    case "opencode":
      return join(home, ".config", "opencode", "skills");
  }
}

function lstatOrNull(targetPath: string) {
  try {
    return lstatSync(targetPath);
  } catch {
    return null;
  }
}

function resolveCanonicalPath(targetPath: string): string {
  const abs = resolve(targetPath);
  if (existsSync(abs)) {
    return realpathSync(abs);
  }
  const missingSegments: string[] = [];
  let current = abs;
  while (!existsSync(current)) {
    const parent = dirname(current);
    if (parent === current) {
      return abs;
    }
    missingSegments.unshift(basename(current));
    current = parent;
  }
  return join(realpathSync(current), ...missingSegments);
}

function isStrictlyInsideRoot(root: string, candidate: string): boolean {
  const canonicalRoot = resolveCanonicalPath(root);
  const canonicalCandidate = resolveCanonicalPath(candidate);
  const rel = relative(canonicalRoot, canonicalCandidate);
  return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel);
}

function hasDirectSkillMarkdown(dir: string): boolean {
  try {
    const stat = lstatSync(dir);
    if (!stat.isDirectory() || stat.isSymbolicLink()) return false;
    const entries = readdirSync(dir);
    const skillEntry = entries.find((e) => e.toLowerCase() === "skill.md");
    if (!skillEntry) return false;
    return statSync(join(dir, skillEntry)).isFile();
  } catch {
    return false;
  }
}

export type SkillSyncResult =
  | { ok: true; skillId: string; targetPath: string }
  | {
      ok: false;
      code: "not_found" | "already_exists" | "invalid_target" | "io_error";
      message: string;
    };

export type BulkSkillSyncResult = {
  synced: string[];
  skipped: string[];
  errors: string[];
};

export type SkillRemoveResult =
  | { ok: true; skillId: string; removedPath: string }
  | {
      ok: false;
      code: "not_found" | "invalid_target" | "io_error";
      message: string;
    };

export function syncSkillToProvider(
  input: {
    skillId: string;
    sourceProvider: ProviderId;
    targetProvider: SyncTargetProvider;
    overwrite?: boolean;
  },
  options: { home?: string; cwd?: string } = {},
): SkillSyncResult {
  const { skillId, sourceProvider, targetProvider, overwrite = false } = input;
  if (sourceProvider === targetProvider) {
    return {
      ok: false,
      code: "invalid_target",
      message: "Source and target providers must be different.",
    };
  }

  if (!SYNC_TARGET_PROVIDERS.includes(targetProvider)) {
    return {
      ok: false,
      code: "invalid_target",
      message: `Unsupported target provider "${targetProvider}".`,
    };
  }

  const home = options.home ?? homedir();
  const cwd = options.cwd ?? resolveDefaultWorkspaceDir();
  const discovery = discoverLocalSkills({ home, cwd });
  const skill = discovery.skills.find((s) => s.id === skillId);
  const sourceStatus = skill?.providers[sourceProvider];

  if (!skill || !sourceStatus?.installed || !sourceStatus.sourcePath) {
    return {
      ok: false,
      code: "not_found",
      message: `Skill "${skillId}" was not found on ${sourceProvider}.`,
    };
  }

  const rawSourceDir = dirname(sourceStatus.sourcePath);
  const sourceDirStat = lstatOrNull(rawSourceDir);
  if (!sourceDirStat) {
    return {
      ok: false,
      code: "invalid_target",
      message: "Source skill directory is missing.",
    };
  }

  const allowedSourceRoot = sourceProvider === "workspace" ? cwd : home;
  let sourceDir: string;
  if (sourceDirStat.isSymbolicLink()) {
    try {
      const followStat = statSync(rawSourceDir);
      if (!followStat.isDirectory()) {
        return {
          ok: false,
          code: "invalid_target",
          message: "Source skill symbolic link does not target a directory.",
        };
      }
      sourceDir = realpathSync(rawSourceDir);
    } catch {
      return {
        ok: false,
        code: "invalid_target",
        message: "Source skill directory is a dangling symbolic link.",
      };
    }
    if (!isStrictlyInsideRoot(allowedSourceRoot, sourceDir)) {
      return {
        ok: false,
        code: "invalid_target",
        message: "Source skill symbolic link escapes allowed root.",
      };
    }
  } else {
    if (!sourceDirStat.isDirectory()) {
      return {
        ok: false,
        code: "invalid_target",
        message: "Source skill path is not a directory.",
      };
    }
    sourceDir = realpathSync(rawSourceDir);
    if (!isStrictlyInsideRoot(allowedSourceRoot, sourceDir)) {
      return {
        ok: false,
        code: "invalid_target",
        message: "Source skill directory escapes allowed root.",
      };
    }
  }

  if (!hasDirectSkillMarkdown(sourceDir)) {
    return {
      ok: false,
      code: "invalid_target",
      message: "Source skill directory does not directly contain SKILL.md.",
    };
  }

  const rawSlug = basename(rawSourceDir)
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

  const rawTargetRoot = resolve(getTargetSkillsRoot(targetProvider, home));
  const targetRootStat = lstatOrNull(rawTargetRoot);
  if (targetRootStat?.isSymbolicLink()) {
    return {
      ok: false,
      code: "invalid_target",
      message: "Target skills root is a symbolic link.",
    };
  }
  const targetRoot = resolveCanonicalPath(rawTargetRoot);

  const targetPrefix = targetRoot.endsWith(sep) ? targetRoot : `${targetRoot}${sep}`;
  let rawTargetDir = resolve(targetRoot, slug);
  if (overwrite) {
    const existingTargetStatus = skill.providers[targetProvider];
    if (existingTargetStatus?.installed && existingTargetStatus.sourcePath) {
      const existingRawDir = resolve(dirname(existingTargetStatus.sourcePath));
      const existingStat = lstatOrNull(existingRawDir);
      if (existingStat) {
        if (existingStat.isSymbolicLink()) {
          const parentCanonical = resolveCanonicalPath(dirname(existingRawDir));
          if (parentCanonical === targetRoot) {
            rawTargetDir = resolve(targetRoot, basename(existingRawDir));
          }
        } else {
          const existingCanonical = realpathSync(existingRawDir);
          if (isStrictlyInsideRoot(targetRoot, existingCanonical)) {
            rawTargetDir = existingCanonical;
          }
        }
      }
    }
  }

  if (!rawTargetDir.startsWith(targetPrefix)) {
    return {
      ok: false,
      code: "invalid_target",
      message: "Target path escapes skills root.",
    };
  }

  // Use lstatSync (not existsSync) so dangling symlinks are detected and rejected.
  const targetStat = lstatOrNull(rawTargetDir);
  let targetIsLiveSymlink = false;
  let targetDir: string;

  if (targetStat?.isSymbolicLink()) {
    const parentCanonical = resolveCanonicalPath(dirname(rawTargetDir));
    const entryName = basename(rawTargetDir);
    const linkLocation = resolve(parentCanonical, entryName);
    if (
      !entryName ||
      entryName === "." ||
      entryName === ".." ||
      !linkLocation.startsWith(targetPrefix) ||
      (parentCanonical !== targetRoot &&
        !isStrictlyInsideRoot(targetRoot, parentCanonical))
    ) {
      return {
        ok: false,
        code: "invalid_target",
        message: "Target path escapes skills root.",
      };
    }

    let followStat: ReturnType<typeof statSync> | null = null;
    let resolvedLinkTarget: string | null = null;
    try {
      followStat = statSync(linkLocation);
      resolvedLinkTarget = realpathSync(linkLocation);
    } catch {
      followStat = null;
      resolvedLinkTarget = null;
    }

    if (
      !followStat ||
      !followStat.isDirectory() ||
      !resolvedLinkTarget ||
      !isStrictlyInsideRoot(home, resolvedLinkTarget)
    ) {
      return {
        ok: false,
        code: "invalid_target",
        message: `Refusing to operate on symbolic link "${basename(rawTargetDir)}".`,
      };
    }

    if (!overwrite) {
      return {
        ok: false,
        code: "already_exists",
        message: `Skill "${basename(linkLocation)}" already exists in ${targetProvider}.`,
      };
    }

    if (!hasDirectSkillMarkdown(resolvedLinkTarget)) {
      return {
        ok: false,
        code: "invalid_target",
        message: `Refusing to overwrite "${basename(linkLocation)}" because target directory does not directly contain SKILL.md.`,
      };
    }

    targetIsLiveSymlink = true;
    targetDir = linkLocation;
  } else {
    targetDir = targetStat ? realpathSync(rawTargetDir) : rawTargetDir;

    // Containment check: ensure canonical targetDir stays strictly inside targetRoot.
    if (!isStrictlyInsideRoot(targetRoot, targetDir)) {
      return {
        ok: false,
        code: "invalid_target",
        message: "Target path escapes skills root.",
      };
    }

    if (sourceDir === resolveCanonicalPath(targetDir)) {
      return {
        ok: false,
        code: "invalid_target",
        message: "Source and target directories are identical.",
      };
    }

    if (targetStat) {
      if (!overwrite) {
        return {
          ok: false,
          code: "already_exists",
          message: `Skill "${basename(targetDir)}" already exists in ${targetProvider}.`,
        };
      }

      if (!hasDirectSkillMarkdown(targetDir)) {
        return {
          ok: false,
          code: "invalid_target",
          message: `Refusing to overwrite "${basename(targetDir)}" because target directory does not directly contain SKILL.md.`,
        };
      }
    }
  }

  let finalTargetDir = targetDir;
  let stagingDir: string | null = null;
  let backupDir: string | null = null;
  let movedOldToBackup = false;

  try {
    mkdirSync(rawTargetRoot, { recursive: true });
    const canonicalTargetRoot = realpathSync(rawTargetRoot);
    const canonicalPrefix = canonicalTargetRoot.endsWith(sep)
      ? canonicalTargetRoot
      : `${canonicalTargetRoot}${sep}`;
    finalTargetDir = targetStat
      ? resolve(targetDir)
      : resolve(canonicalTargetRoot, basename(targetDir));
    if (!finalTargetDir.startsWith(canonicalPrefix)) {
      return {
        ok: false,
        code: "invalid_target",
        message: "Target path escapes skills root.",
      };
    }

    const uniqueSuffix = `${process.pid}-${Date.now()}-${randomUUID().slice(0, 8)}`;
    stagingDir = join(canonicalTargetRoot, `.hx-stage-${uniqueSuffix}`);
    backupDir = join(canonicalTargetRoot, `.hx-backup-${uniqueSuffix}`);

    cpSync(sourceDir, stagingDir, {
      recursive: true,
      force: false,
      errorOnExist: true,
      filter: (src) => {
        if (src === sourceDir) return true;
        const name = basename(src);
        if (name === "node_modules" || name === ".git") return false;
        const st = lstatOrNull(src);
        if (!st || st.isSymbolicLink()) return false;
        return true;
      },
    });

    if (targetIsLiveSymlink) {
      unlinkSync(finalTargetDir);
      renameSync(stagingDir, finalTargetDir);
      stagingDir = null;
    } else if (targetStat) {
      renameSync(finalTargetDir, backupDir);
      movedOldToBackup = true;
      renameSync(stagingDir, finalTargetDir);
      stagingDir = null;
      rmSync(backupDir, { recursive: true, force: true });
      backupDir = null;
    } else {
      renameSync(stagingDir, finalTargetDir);
      stagingDir = null;
    }

    return { ok: true, skillId: skill.id, targetPath: finalTargetDir };
  } catch (err) {
    if (
      movedOldToBackup &&
      backupDir &&
      existsSync(backupDir) &&
      !lstatOrNull(finalTargetDir)
    ) {
      try {
        renameSync(backupDir, finalTargetDir);
      } catch {
        // Best-effort rollback.
      }
    }
    if (stagingDir) {
      try {
        rmSync(stagingDir, { recursive: true, force: true });
      } catch {
        // Best-effort staging cleanup.
      }
    }
    return {
      ok: false,
      code: "io_error",
      message: err instanceof Error ? err.message : "Failed to copy skill.",
    };
  }
}

export function bulkSyncMissingSkills(
  input: {
    targetProvider: SyncTargetProvider;
    sourcePriority?: ProviderId[];
  },
  options: { home?: string; cwd?: string } = {},
): BulkSkillSyncResult {
  const { targetProvider, sourcePriority } = input;
  if (!SYNC_TARGET_PROVIDERS.includes(targetProvider)) {
    return {
      synced: [],
      skipped: [],
      errors: [`Unsupported target provider "${targetProvider}".`],
    };
  }

  const priorityOrder: ProviderId[] = Array.from(
    new Set([
      ...(sourcePriority ?? DEFAULT_SOURCE_PRIORITY),
      ...ALL_PROVIDER_IDS,
    ]),
  );

  const discovery = discoverLocalSkills(options);
  const synced: string[] = [];
  const skipped: string[] = [];
  const errors: string[] = [];

  for (const skill of discovery.skills) {
    if (skill.providers[targetProvider]?.installed) {
      skipped.push(skill.id);
      continue;
    }

    const sourceProvider = priorityOrder.find(
      (pid) => pid !== targetProvider && skill.providers[pid]?.installed,
    );

    if (!sourceProvider) {
      skipped.push(skill.id);
      continue;
    }

    const res = syncSkillToProvider(
      {
        skillId: skill.id,
        sourceProvider,
        targetProvider,
        overwrite: false,
      },
      options,
    );

    if (res.ok) {
      synced.push(skill.id);
    } else if (res.code === "already_exists") {
      skipped.push(skill.id);
    } else {
      errors.push(`${skill.id}: ${res.message}`);
    }
  }

  return { synced, skipped, errors };
}

export function removeSkillFromProvider(
  input: {
    skillId: string;
    provider: ProviderId;
  },
  options: { home?: string; cwd?: string } = {},
): SkillRemoveResult {
  const { skillId, provider } = input;

  if (
    !skillId ||
    skillId.includes("/") ||
    skillId.includes("\\") ||
    skillId.includes("..")
  ) {
    return {
      ok: false,
      code: "invalid_target",
      message: "Invalid skill identifier.",
    };
  }

  if (
    provider === "workspace" ||
    !SYNC_TARGET_PROVIDERS.includes(provider as SyncTargetProvider)
  ) {
    return {
      ok: false,
      code: "invalid_target",
      message: "Workspace and non-managed skills cannot be removed.",
    };
  }

  const home = options.home ?? homedir();
  const discovery = discoverLocalSkills({ home, cwd: options.cwd });
  const skill = discovery.skills.find((s) => s.id === skillId);
  const status = skill?.providers[provider];

  if (!skill || !status?.installed || !status.sourcePath) {
    return {
      ok: false,
      code: "not_found",
      message: `Skill "${skillId}" was not found on ${provider}.`,
    };
  }

  const rawTargetRoot = resolve(
    getTargetSkillsRoot(provider as SyncTargetProvider, home),
  );
  const targetRootStat = lstatOrNull(rawTargetRoot);
  if (!targetRootStat || targetRootStat.isSymbolicLink()) {
    return {
      ok: false,
      code: "invalid_target",
      message: `Refusing to remove "${skillId}": ${provider} managed skills root is missing or a symbolic link.`,
    };
  }
  const targetRoot = realpathSync(rawTargetRoot);

  const rawTargetDir = resolve(dirname(status.sourcePath));
  const targetDirStat = lstatOrNull(rawTargetDir);
  if (!targetDirStat) {
    return {
      ok: false,
      code: "invalid_target",
      message: `Refusing to remove "${skillId}": target is missing.`,
    };
  }

  if (targetDirStat.isSymbolicLink()) {
    const targetPrefix = targetRoot.endsWith(sep) ? targetRoot : `${targetRoot}${sep}`;
    const parentCanonical = resolveCanonicalPath(dirname(rawTargetDir));
    const entryName = basename(rawTargetDir);
    const linkLocation = resolve(parentCanonical, entryName);
    if (
      !entryName ||
      entryName === "." ||
      entryName === ".." ||
      !linkLocation.startsWith(targetPrefix) ||
      (parentCanonical !== targetRoot &&
        !isStrictlyInsideRoot(targetRoot, parentCanonical))
    ) {
      return {
        ok: false,
        code: "invalid_target",
        message: `Refusing to remove "${skillId}": path is outside ${provider} managed skills root.`,
      };
    }

    let followStat: ReturnType<typeof statSync> | null = null;
    let resolvedTarget: string | null = null;
    try {
      followStat = statSync(linkLocation);
      resolvedTarget = realpathSync(linkLocation);
    } catch {
      followStat = null;
      resolvedTarget = null;
    }

    if (
      !followStat ||
      !followStat.isDirectory() ||
      !resolvedTarget ||
      !isStrictlyInsideRoot(home, resolvedTarget)
    ) {
      return {
        ok: false,
        code: "invalid_target",
        message: `Refusing to remove "${skillId}": symbolic link is dangling or points outside home.`,
      };
    }

    if (!hasDirectSkillMarkdown(resolvedTarget)) {
      return {
        ok: false,
        code: "invalid_target",
        message: `Refusing to remove "${skillId}": target directory does not directly contain SKILL.md.`,
      };
    }

    try {
      unlinkSync(linkLocation);
      return { ok: true, skillId: skill.id, removedPath: linkLocation };
    } catch (err) {
      return {
        ok: false,
        code: "io_error",
        message: err instanceof Error ? err.message : "Failed to remove skill symlink.",
      };
    }
  }

  const targetDir = realpathSync(rawTargetDir);

  if (!isStrictlyInsideRoot(targetRoot, targetDir)) {
    return {
      ok: false,
      code: "invalid_target",
      message: `Refusing to remove "${skillId}": path is outside ${provider} managed skills root.`,
    };
  }

  if (!hasDirectSkillMarkdown(targetDir)) {
    return {
      ok: false,
      code: "invalid_target",
      message: `Refusing to remove "${skillId}": target directory does not directly contain SKILL.md.`,
    };
  }

  try {
    rmSync(targetDir, { recursive: true, force: false });
    return { ok: true, skillId: skill.id, removedPath: targetDir };
  } catch (err) {
    return {
      ok: false,
      code: "io_error",
      message: err instanceof Error ? err.message : "Failed to remove skill.",
    };
  }
}
