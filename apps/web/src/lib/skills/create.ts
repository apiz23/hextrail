import "server-only";

import { randomUUID } from "node:crypto";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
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
  MAX_EXTRA_FILES,
  MAX_EXTRA_FILE_BYTES,
  MAX_SKILL_CONTENT_BYTES,
  MAX_TOTAL_SKILL_BYTES,
  estimateSkillTokens,
  isValidSkillSlug,
  lintSkillFrontmatter,
  parseSkillFrontmatter,
  validateExtraFilePath,
  type SkillExtraFileInput,
} from "@/lib/skills/format";
import {
  SYNC_TARGET_PROVIDERS,
  getTargetSkillsRoot,
  type SyncTargetProvider,
} from "@/lib/skills/sync";

/**
 * Safe local skill creation engine across managed AI coding providers.
 *
 * SECURITY:
 *   The client never supplies filesystem paths — only a slug-validated skill
 *   name, `SKILL.md` content, validated relative companion paths, and target
 *   provider IDs. Target roots come exclusively from `getTargetSkillsRoot()`,
 *   symlinked roots or target directories are refused, writes are staged inside
 *   the canonical provider root and swapped atomically, and `overwrite: true`
 *   only replaces directories that directly contain `SKILL.md`.
 */

export interface CreateSkillInput {
  slug: string;
  content: string;
  extraFiles?: SkillExtraFileInput[];
  targetProviders: SyncTargetProvider[];
  overwrite?: boolean;
}

export interface CreatedSkillProviderEntry {
  provider: SyncTargetProvider;
  targetPath: string;
}

export interface SkippedSkillProviderEntry {
  provider: SyncTargetProvider;
  code: "already_exists";
  message: string;
}

export interface ErrorSkillProviderEntry {
  provider: SyncTargetProvider;
  code: "invalid_target" | "io_error";
  message: string;
}

export type CreateSkillResult =
  | {
      ok: false;
      code: "invalid_input";
      message: string;
    }
  | {
      ok: true;
      skillId: string;
      slug: string;
      created: CreatedSkillProviderEntry[];
      skipped: SkippedSkillProviderEntry[];
      errors: ErrorSkillProviderEntry[];
      estimatedTokens: number;
      frontmatterIssues: string[];
    };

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
    const entryStat = lstatSync(join(dir, skillEntry));
    return !entryStat.isSymbolicLink() && entryStat.isFile();
  } catch {
    return false;
  }
}

function validateAndNormalizeInput(input: CreateSkillInput):
  | {
      ok: true;
      slug: string;
      content: string;
      extraFiles: SkillExtraFileInput[];
      targetProviders: SyncTargetProvider[];
      overwrite: boolean;
    }
  | {
      ok: false;
      code: "invalid_input";
      message: string;
    } {
  const { slug, content, extraFiles, targetProviders, overwrite = false } = input;

  if (typeof slug !== "string" || !isValidSkillSlug(slug)) {
    return {
      ok: false,
      code: "invalid_input",
      message:
        "Invalid skill slug. Use 1-80 lowercase letters, numbers, hyphens, or underscores starting with a letter or number.",
    };
  }

  if (typeof content !== "string" || content.trim().length === 0) {
    return {
      ok: false,
      code: "invalid_input",
      message: "Skill content (SKILL.md) cannot be empty.",
    };
  }

  const contentBytes = Buffer.byteLength(content, "utf8");
  if (contentBytes > MAX_SKILL_CONTENT_BYTES) {
    return {
      ok: false,
      code: "invalid_input",
      message: `SKILL.md exceeds maximum size of ${MAX_SKILL_CONTENT_BYTES} bytes.`,
    };
  }

  if (!Array.isArray(targetProviders) || targetProviders.length === 0) {
    return {
      ok: false,
      code: "invalid_input",
      message: "Select at least one target provider.",
    };
  }

  const uniqueProviders: SyncTargetProvider[] = [];
  const seenProviders = new Set<string>();
  for (const provider of targetProviders) {
    if (
      typeof provider !== "string" ||
      !SYNC_TARGET_PROVIDERS.includes(provider as SyncTargetProvider)
    ) {
      return {
        ok: false,
        code: "invalid_input",
        message: `Unsupported target provider "${String(provider)}".`,
      };
    }
    if (!seenProviders.has(provider)) {
      seenProviders.add(provider);
      uniqueProviders.push(provider as SyncTargetProvider);
    }
  }

  const normalizedExtraFiles: SkillExtraFileInput[] = [];
  let totalBytes = contentBytes;

  if (extraFiles !== undefined) {
    if (!Array.isArray(extraFiles)) {
      return {
        ok: false,
        code: "invalid_input",
        message: "extraFiles must be an array.",
      };
    }

    if (extraFiles.length > MAX_EXTRA_FILES) {
      return {
        ok: false,
        code: "invalid_input",
        message: `Too many companion files (maximum ${MAX_EXTRA_FILES}).`,
      };
    }

    const seenPaths = new Set<string>();
    for (const file of extraFiles) {
      if (
        !file ||
        typeof file.relativePath !== "string" ||
        typeof file.content !== "string"
      ) {
        return {
          ok: false,
          code: "invalid_input",
          message: "Each companion file must include relativePath and content strings.",
        };
      }

      const pathCheck = validateExtraFilePath(file.relativePath);
      if (!pathCheck.ok) {
        return {
          ok: false,
          code: "invalid_input",
          message: pathCheck.message,
        };
      }

      const caseKey = pathCheck.normalized.toLowerCase();
      if (seenPaths.has(caseKey)) {
        return {
          ok: false,
          code: "invalid_input",
          message: `Duplicate companion file path: "${pathCheck.normalized}".`,
        };
      }
      seenPaths.add(caseKey);

      const fileBytes = Buffer.byteLength(file.content, "utf8");
      if (fileBytes > MAX_EXTRA_FILE_BYTES) {
        return {
          ok: false,
          code: "invalid_input",
          message: `Companion file "${pathCheck.normalized}" exceeds maximum size of ${MAX_EXTRA_FILE_BYTES} bytes.`,
        };
      }

      totalBytes += fileBytes;
      normalizedExtraFiles.push({
        relativePath: pathCheck.normalized,
        content: file.content,
      });
    }
  }

  if (totalBytes > MAX_TOTAL_SKILL_BYTES) {
    return {
      ok: false,
      code: "invalid_input",
      message: `Total skill size exceeds maximum of ${MAX_TOTAL_SKILL_BYTES} bytes.`,
    };
  }

  return {
    ok: true,
    slug,
    content,
    extraFiles: normalizedExtraFiles,
    targetProviders: uniqueProviders,
    overwrite: Boolean(overwrite),
  };
}

export function createSkillInProviders(
  input: CreateSkillInput,
  options: { home?: string } = {},
): CreateSkillResult {
  const validated = validateAndNormalizeInput(input);
  if (!validated.ok) {
    return validated;
  }

  const { slug, content, extraFiles, targetProviders, overwrite } = validated;
  const home = options.home ?? homedir();

  const created: CreatedSkillProviderEntry[] = [];
  const skipped: SkippedSkillProviderEntry[] = [];
  const errors: ErrorSkillProviderEntry[] = [];

  for (const provider of targetProviders) {
    const rawTargetRoot = resolve(getTargetSkillsRoot(provider, home));
    if (!isStrictlyInsideRoot(home, rawTargetRoot)) {
      errors.push({
        provider,
        code: "invalid_target",
        message: `Target skills root for ${provider} escapes home directory.`,
      });
      continue;
    }
    const targetRootStat = lstatOrNull(rawTargetRoot);
    if (targetRootStat?.isSymbolicLink()) {
      errors.push({
        provider,
        code: "invalid_target",
        message: `Target skills root for ${provider} is a symbolic link.`,
      });
      continue;
    }
    if (targetRootStat && !targetRootStat.isDirectory()) {
      errors.push({
        provider,
        code: "invalid_target",
        message: `Target skills root for ${provider} is not a directory.`,
      });
      continue;
    }

    let canonicalTargetRoot: string;
    try {
      mkdirSync(rawTargetRoot, { recursive: true });
      canonicalTargetRoot = realpathSync(rawTargetRoot);
    } catch (err) {
      errors.push({
        provider,
        code: "io_error",
        message:
          err instanceof Error
            ? err.message
            : `Failed to prepare skills root for ${provider}.`,
      });
      continue;
    }

    if (!isStrictlyInsideRoot(home, canonicalTargetRoot)) {
      errors.push({
        provider,
        code: "invalid_target",
        message: `Target skills root for ${provider} escapes home directory.`,
      });
      continue;
    }

    const canonicalPrefix = canonicalTargetRoot.endsWith(sep)
      ? canonicalTargetRoot
      : `${canonicalTargetRoot}${sep}`;
    const rawTargetDir = resolve(canonicalTargetRoot, slug);

    if (
      !rawTargetDir.startsWith(canonicalPrefix) ||
      dirname(rawTargetDir) !== canonicalTargetRoot
    ) {
      errors.push({
        provider,
        code: "invalid_target",
        message: "Target path escapes skills root.",
      });
      continue;
    }

    // Use lstatSync (not existsSync) so dangling symlinks are detected and rejected.
    const targetStat = lstatOrNull(rawTargetDir);
    if (targetStat?.isSymbolicLink()) {
      errors.push({
        provider,
        code: "invalid_target",
        message: `Refusing to operate on symbolic link "${slug}" in ${provider}.`,
      });
      continue;
    }

    if (!isStrictlyInsideRoot(canonicalTargetRoot, rawTargetDir)) {
      errors.push({
        provider,
        code: "invalid_target",
        message: "Target path escapes skills root.",
      });
      continue;
    }

    if (targetStat) {
      if (!overwrite) {
        skipped.push({
          provider,
          code: "already_exists",
          message: `Skill "${slug}" already exists in ${provider}.`,
        });
        continue;
      }

      if (!hasDirectSkillMarkdown(rawTargetDir)) {
        errors.push({
          provider,
          code: "invalid_target",
          message: `Refusing to overwrite "${slug}" in ${provider} because target directory does not directly contain SKILL.md.`,
        });
        continue;
      }
    }

    const finalTargetDir = targetStat ? realpathSync(rawTargetDir) : rawTargetDir;
    const uniqueSuffix = `${process.pid}-${Date.now()}-${randomUUID().slice(0, 8)}`;
    let stagingDir: string | null = join(
      canonicalTargetRoot,
      `.hx-stage-${uniqueSuffix}`,
    );
    let backupDir: string | null = join(
      canonicalTargetRoot,
      `.hx-backup-${uniqueSuffix}`,
    );
    let movedOldToBackup = false;

    try {
      mkdirSync(stagingDir, { recursive: true });
      const canonicalStagingDir = realpathSync(stagingDir);
      const stagingPrefix = canonicalStagingDir.endsWith(sep)
        ? canonicalStagingDir
        : `${canonicalStagingDir}${sep}`;

      writeFileSync(join(canonicalStagingDir, "SKILL.md"), content, "utf8");

      for (const file of extraFiles) {
        const destPath = resolve(canonicalStagingDir, file.relativePath);
        if (
          !destPath.startsWith(stagingPrefix) ||
          !isStrictlyInsideRoot(canonicalStagingDir, destPath)
        ) {
          throw new Error(
            `Companion file "${file.relativePath}" escapes staging directory.`,
          );
        }

        mkdirSync(dirname(destPath), { recursive: true });
        const canonicalParent = realpathSync(dirname(destPath));
        if (
          canonicalParent !== canonicalStagingDir &&
          !isStrictlyInsideRoot(canonicalStagingDir, canonicalParent)
        ) {
          throw new Error(
            `Companion file "${file.relativePath}" escapes staging directory.`,
          );
        }

        writeFileSync(destPath, file.content, "utf8");
        if (process.platform !== "win32" && file.content.startsWith("#!")) {
          chmodSync(destPath, 0o755);
        }
      }

      if (targetStat) {
        renameSync(finalTargetDir, backupDir);
        movedOldToBackup = true;
        renameSync(stagingDir, finalTargetDir);
        stagingDir = null;
        try {
          rmSync(backupDir, { recursive: true, force: true });
        } catch {
          // Best-effort backup cleanup after atomic replacement succeeded.
        }
        backupDir = null;
      } else {
        renameSync(stagingDir, finalTargetDir);
        stagingDir = null;
      }

      created.push({ provider, targetPath: finalTargetDir });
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
      errors.push({
        provider,
        code: "io_error",
        message: err instanceof Error ? err.message : "Failed to create skill.",
      });
    }
  }

  const parsed = parseSkillFrontmatter(content, slug);
  const skillId =
    parsed.name.toLowerCase().replace(/[^a-z0-9_-]+/g, "-") || slug;
  const estimatedTokens = estimateSkillTokens(content);
  const frontmatterIssues = lintSkillFrontmatter(content, estimatedTokens);

  return {
    ok: true,
    skillId,
    slug,
    created,
    skipped,
    errors,
    estimatedTokens,
    frontmatterIssues,
  };
}
