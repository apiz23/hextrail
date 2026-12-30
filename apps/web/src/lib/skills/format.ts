/**
 * Client- and server-safe helpers for parsing, linting, formatting, and
 * validating `SKILL.md` definitions and companion files.
 */

export const MAX_SKILL_SLUG_LENGTH = 80;
export const MAX_SKILL_CONTENT_BYTES = 512 * 1024;
export const MAX_EXTRA_FILES = 32;
export const MAX_EXTRA_FILE_BYTES = 256 * 1024;
export const MAX_TOTAL_SKILL_BYTES = 2 * 1024 * 1024;

export interface SkillExtraFileInput {
  relativePath: string;
  content: string;
}

export function normalizeSkillSlug(input: string): string {
  return input
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^[-_]+|-+$/g, "")
    .slice(0, MAX_SKILL_SLUG_LENGTH)
    .replace(/-+$/g, "");
}

export function isValidSkillSlug(slug: string): boolean {
  return (
    slug.length >= 1 &&
    slug.length <= MAX_SKILL_SLUG_LENGTH &&
    /^[a-z0-9][a-z0-9_-]*$/.test(slug)
  );
}

export function estimateSkillTokens(content: string): number {
  return Math.ceil(content.length / 4);
}

export function extractFrontmatterBlock(content: string): string | null {
  const match = /^---\r?\n([\s\S]*?)\r?\n---/.exec(content);
  return match ? match[1] : null;
}

export function extractFrontmatterField(block: string, field: string): string {
  const regex = new RegExp(`^${field}:\\s*(.*)$`, "m");
  const match = regex.exec(block);
  if (!match) return "";
  const raw = match[1].trim();
  if (raw === "|" || raw === ">" || raw === "|-" || raw === ">-") {
    const lines = block.slice(match.index + match[0].length).split(/\r?\n/);
    const collected: string[] = [];
    for (const line of lines.slice(1)) {
      if (/^[ \t]+/.test(line)) {
        collected.push(line.trim());
      } else if (line.trim() === "" && collected.length > 0) {
        collected.push("");
      } else {
        break;
      }
    }
    return collected.join(" ").trim();
  }
  return raw.replace(/^["']|["']$/g, "").trim();
}

/** Parses YAML frontmatter (`name`, `description`) from a `SKILL.md` file. */
export function parseSkillFrontmatter(
  content: string,
  fallbackName: string,
): { name: string; description: string | null } {
  const block = extractFrontmatterBlock(content);
  if (!block) return { name: fallbackName, description: null };

  const name = extractFrontmatterField(block, "name") || fallbackName;
  const desc = extractFrontmatterField(block, "description") || null;
  return { name, description: desc };
}

/** Audits `SKILL.md` frontmatter completeness and prompt size. */
export function lintSkillFrontmatter(
  content: string,
  estimatedTokens = estimateSkillTokens(content),
): string[] {
  const issues: string[] = [];
  const block = extractFrontmatterBlock(content);
  if (!block) {
    issues.push("Missing YAML frontmatter (no name or description)");
  } else {
    if (!extractFrontmatterField(block, "name")) {
      issues.push("Missing 'name' in frontmatter");
    }
    if (!extractFrontmatterField(block, "description")) {
      issues.push("Missing 'description' in frontmatter");
    }
  }
  if (estimatedTokens > 4000) {
    issues.push(
      `Large skill (${estimatedTokens} tokens exceeds 4000 token guideline)`,
    );
  }
  return issues;
}

function escapeYamlScalar(value: string): string {
  const trimmed = value.replace(/\r?\n/g, " ").trim();
  if (
    trimmed === "" ||
    /[:#[\]{}&*!|>'"%@`,?]/.test(trimmed) ||
    /^\s|\s$/.test(trimmed)
  ) {
    return JSON.stringify(trimmed);
  }
  return trimmed;
}

/** Builds a clean `SKILL.md` document with YAML frontmatter. */
export function buildSkillMarkdown(input: {
  name: string;
  description?: string;
  body: string;
}): string {
  const lines = ["---", `name: ${escapeYamlScalar(input.name.trim())}`];
  const desc = input.description?.trim() ?? "";
  if (desc) {
    lines.push(`description: ${escapeYamlScalar(desc)}`);
  }
  lines.push("---", "");
  const body = input.body.replace(/\r\n/g, "\n").trim();
  if (body) {
    lines.push(body, "");
  }
  return lines.join("\n");
}

/**
 * Validates a companion file's relative path inside a skill directory.
 * Rejects path traversal, absolute paths, reserved entries, and SKILL.md collisions.
 */
export function validateExtraFilePath(
  rawPath: string,
): { ok: true; normalized: string } | { ok: false; message: string } {
  if (!rawPath || rawPath.includes("\0")) {
    return { ok: false, message: "Invalid companion file path." };
  }
  const trimmed = rawPath.trim();
  if (
    !trimmed ||
    trimmed.startsWith("/") ||
    trimmed.startsWith("\\") ||
    /^[A-Za-z]:/.test(trimmed)
  ) {
    return { ok: false, message: `Companion file path must be relative: "${rawPath}".` };
  }
  const normalized = trimmed.replace(/\\/g, "/");
  if (normalized.endsWith("/")) {
    return { ok: false, message: `Companion file path cannot be a directory: "${rawPath}".` };
  }

  const segments = normalized.split("/");
  if (segments.length > 6) {
    return { ok: false, message: `Companion file path is nested too deeply: "${normalized}".` };
  }

  for (const segment of segments) {
    const lower = segment.toLowerCase();
    if (
      !segment ||
      segment === "." ||
      segment === ".." ||
      lower === ".git" ||
      lower === "node_modules" ||
      lower === ".trash" ||
      lower.startsWith(".hx-stage-") ||
      lower.startsWith(".hx-backup-")
    ) {
      return {
        ok: false,
        message: `Unsafe path segment "${segment}" in companion file "${rawPath}".`,
      };
    }
  }

  if (segments.length === 1 && segments[0].toLowerCase() === "skill.md") {
    return {
      ok: false,
      message: "SKILL.md should be supplied in the main content field, not extraFiles.",
    };
  }

  return { ok: true, normalized: segments.join("/") };
}
