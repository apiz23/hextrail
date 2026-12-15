import "server-only";

import { createHash } from "node:crypto";
import {
  existsSync,
  lstatSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
  type Stats,
} from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";

/**
 * Local-first AI provider & skills scanner.
 *
 * Read-only, depth-bounded discovery of `SKILL.md` files across installed
 * local AI coding providers (Claude Code, Codex, Antigravity, Shared Agents,
 * Cursor, OpenCode, and the current Workspace). Never reads secrets or env files.
 */

export const ALL_PROVIDER_IDS = [
  "claude",
  "codex",
  "antigravity",
  "agents",
  "cursor",
  "opencode",
  "workspace",
] as const;

export type ProviderId = (typeof ALL_PROVIDER_IDS)[number];

export interface ProviderInfo {
  id: ProviderId;
  label: string;
  detected: boolean;
  skillCount: number;
  roots: string[];
}

export interface SkillProviderStatus {
  installed: boolean;
  sourcePath: string | null;
  isSymlink?: boolean;
  contentHash?: string | null;
  sizeBytes?: number | null;
  estimatedTokens?: number | null;
  updatedAt?: string | null;
  frontmatterIssues?: string[];
}

export interface SkillMatrixRow {
  id: string;
  name: string;
  description: string | null;
  providers: Record<ProviderId, SkillProviderStatus>;
  installedCount: number;
  missingProviders: ProviderId[];
  hasDrift: boolean;
  estimatedTokens: number;
  frontmatterIssues: string[];
}

export interface SkillsDiscoveryResult {
  scannedAt: string;
  providers: ProviderInfo[];
  skills: SkillMatrixRow[];
  summary: {
    detectedProviders: number;
    totalUniqueSkills: number;
    syncedAcrossAll: number;
    providerOnly: number;
    driftedSkills: number;
    totalPromptTokens: number;
  };
}

export type SkillContentResult =
  | {
      ok: true;
      skillId: string;
      provider: ProviderId;
      content: string;
      hash: string;
      sizeBytes: number;
      estimatedTokens: number;
      updatedAt: string;
      frontmatterIssues: string[];
    }
  | {
      ok: false;
      code: "not_found" | "io_error";
      message: string;
    };

export interface SkillDiffLine {
  type: "same" | "add" | "remove";
  line: string;
}

interface ProviderScanSpec {
  id: ProviderId;
  label: string;
  /** Directories whose presence indicates this provider is installed. */
  detectDirs: string[];
  /** Directories to scan for `SKILL.md` files. */
  skillDirs: string[];
}

function safeReaddir(dir: string): string[] {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
}

function isDir(p: string): boolean {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
}

function shouldSkipEntryName(name: string): boolean {
  return (
    name === "node_modules" ||
    name === ".git" ||
    name === ".trash" ||
    name.startsWith(".hx-stage-") ||
    name.startsWith(".hx-backup-")
  );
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

function isAllowedSkillRoot(dir: string, allowedRoot: string): boolean {
  try {
    if (!statSync(dir).isDirectory()) return false;
    const canonical = realpathSync(dir);
    return isStrictlyInsideRoot(allowedRoot, canonical);
  } catch {
    return false;
  }
}

interface DiscoveredSkillFile {
  path: string;
  isSymlink: boolean;
}

/**
 * Finds `SKILL.md` files up to `maxDepth` levels deep.
 * Follows symlinks only when their canonical target stays strictly inside `allowedRoot`,
 * and tracks visited canonical directories to avoid cycles.
 */
function findSkillFiles(
  root: string,
  allowedRoot: string,
  maxDepth = 3,
): DiscoveredSkillFile[] {
  let rootLstat: Stats;
  let rootStat: Stats;
  let canonicalRootDir: string;
  try {
    rootLstat = lstatSync(root);
    rootStat = statSync(root);
    if (!rootStat.isDirectory()) return [];
    canonicalRootDir = realpathSync(root);
  } catch {
    return [];
  }

  if (!isStrictlyInsideRoot(allowedRoot, canonicalRootDir)) {
    return [];
  }

  const results: DiscoveredSkillFile[] = [];
  const visitedDirs = new Set<string>();

  function walk(dir: string, depth: number, viaSymlink: boolean) {
    if (depth > maxDepth) return;
    let canonicalDir: string;
    try {
      canonicalDir = realpathSync(dir);
    } catch {
      return;
    }
    if (!isStrictlyInsideRoot(allowedRoot, canonicalDir)) return;
    if (visitedDirs.has(canonicalDir)) return;
    visitedDirs.add(canonicalDir);

    for (const entry of safeReaddir(dir)) {
      if (shouldSkipEntryName(entry)) continue;
      const full = join(dir, entry);
      let lst: Stats;
      try {
        lst = lstatSync(full);
      } catch {
        continue;
      }

      const entryIsSymlink = lst.isSymbolicLink();
      let targetStat: Stats = lst;
      if (entryIsSymlink) {
        try {
          const realTarget = realpathSync(full);
          if (!isStrictlyInsideRoot(allowedRoot, realTarget)) continue;
          targetStat = statSync(full);
        } catch {
          continue;
        }
      }

      if (entry.toLowerCase() === "skill.md") {
        if (targetStat.isFile()) {
          results.push({
            path: full,
            isSymlink: viaSymlink || entryIsSymlink,
          });
        }
      } else if (depth < maxDepth && targetStat.isDirectory()) {
        walk(full, depth + 1, viaSymlink || entryIsSymlink);
      }
    }
  }

  walk(root, 0, rootLstat.isSymbolicLink());
  return results;
}

export function normalizeSkillContent(content: string): string {
  return content.replace(/\r\n/g, "\n").trim();
}

export function computeSkillContentHash(content: string): string {
  return createHash("sha256")
    .update(normalizeSkillContent(content), "utf8")
    .digest("hex");
}

export function estimateSkillTokens(content: string): number {
  return Math.ceil(content.length / 4);
}

function extractFrontmatterBlock(content: string): string | null {
  const match = /^---\r?\n([\s\S]*?)\r?\n---/.exec(content);
  return match ? match[1] : null;
}

function extractFrontmatterField(block: string, field: string): string {
  const regex = new RegExp(`^${field}:\\s*(.*)$`, "m");
  const match = regex.exec(block);
  if (!match) return "";
  const raw = match[1].trim();
  if (raw === "|" || raw === ">") {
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

function collectAntigravitySkillDirs(home: string): string[] {
  const dirs: string[] = [
    join(home, ".gemini", "config", "skills"),
    join(home, ".gemini", "antigravity", "skills"),
    join(home, ".gemini", "skills"),
  ];

  const t3AgyRoot = join(home, ".t3", "userdata", "providers", "antigravity");
  if (existsSync(t3AgyRoot) && isDir(t3AgyRoot)) {
    for (const hashDir of safeReaddir(t3AgyRoot)) {
      if (shouldSkipEntryName(hashDir)) continue;
      const base = join(t3AgyRoot, hashDir);
      if (!isDir(base)) continue;
      dirs.push(join(base, "config", "skills"));
      dirs.push(join(base, "config", "plugins"));
      dirs.push(join(base, "antigravity-acp", "builtin", "skills"));
    }
  }

  return dirs;
}

export function resolveDefaultWorkspaceDir(): string {
  const fromEnv = process.env.HEXTRAIL_WORKSPACE_DIR?.trim();
  if (fromEnv) return fromEnv;

  const start = process.cwd();
  let current = start;
  while (true) {
    if (existsSync(join(current, ".git"))) {
      return current;
    }
    const parent = dirname(current);
    if (parent === current) {
      return start;
    }
    current = parent;
  }
}

export function buildDefaultSpecs(
  home = homedir(),
  cwd = resolveDefaultWorkspaceDir(),
): ProviderScanSpec[] {
  return [
    {
      id: "claude",
      label: "Claude Code",
      detectDirs: [join(home, ".claude")],
      skillDirs: [
        join(home, ".claude", "skills"),
        join(home, ".claude", "plugins"),
      ],
    },
    {
      id: "codex",
      label: "Codex",
      detectDirs: [join(home, ".codex")],
      skillDirs: [join(home, ".codex", "skills")],
    },
    {
      id: "antigravity",
      label: "Antigravity",
      detectDirs: [
        join(home, ".gemini"),
        join(home, ".t3", "userdata", "providers", "antigravity"),
      ],
      skillDirs: collectAntigravitySkillDirs(home),
    },
    {
      id: "agents",
      label: "Shared (~/.agents)",
      detectDirs: [join(home, ".agents")],
      skillDirs: [join(home, ".agents", "skills")],
    },
    {
      id: "cursor",
      label: "Cursor",
      detectDirs: [join(home, ".cursor")],
      skillDirs: [join(home, ".cursor", "skills")],
    },
    {
      id: "opencode",
      label: "OpenCode",
      detectDirs: [
        join(home, ".config", "opencode"),
        join(home, ".opencode"),
      ],
      skillDirs: [
        join(home, ".config", "opencode", "skills"),
        join(home, ".opencode", "skills"),
      ],
    },
    {
      id: "workspace",
      label: "This Repo",
      detectDirs: [
        join(cwd, ".claude", "skills"),
        join(cwd, ".codex", "skills"),
        join(cwd, ".agents", "skills"),
        join(cwd, ".agent", "skills"),
        join(cwd, ".cursor", "skills"),
        join(cwd, ".opencode", "skills"),
      ],
      skillDirs: [
        join(cwd, ".claude", "skills"),
        join(cwd, ".codex", "skills"),
        join(cwd, ".agents", "skills"),
        join(cwd, ".agent", "skills"),
        join(cwd, ".cursor", "skills"),
        join(cwd, ".opencode", "skills"),
      ],
    },
  ];
}

export function discoverLocalSkills(
  options: { home?: string; cwd?: string } = {},
): SkillsDiscoveryResult {
  const home = options.home ?? homedir();
  const cwd = options.cwd ?? resolveDefaultWorkspaceDir();
  const specs = buildDefaultSpecs(home, cwd);

  const skillMap = new Map<
    string,
    {
      name: string;
      description: string | null;
      providers: Record<ProviderId, SkillProviderStatus>;
    }
  >();

  const emptyProviders = (): Record<ProviderId, SkillProviderStatus> => ({
    claude: { installed: false, sourcePath: null, isSymlink: false, contentHash: null, sizeBytes: null, estimatedTokens: null, updatedAt: null, frontmatterIssues: [] },
    codex: { installed: false, sourcePath: null, isSymlink: false, contentHash: null, sizeBytes: null, estimatedTokens: null, updatedAt: null, frontmatterIssues: [] },
    antigravity: { installed: false, sourcePath: null, isSymlink: false, contentHash: null, sizeBytes: null, estimatedTokens: null, updatedAt: null, frontmatterIssues: [] },
    agents: { installed: false, sourcePath: null, isSymlink: false, contentHash: null, sizeBytes: null, estimatedTokens: null, updatedAt: null, frontmatterIssues: [] },
    cursor: { installed: false, sourcePath: null, isSymlink: false, contentHash: null, sizeBytes: null, estimatedTokens: null, updatedAt: null, frontmatterIssues: [] },
    opencode: { installed: false, sourcePath: null, isSymlink: false, contentHash: null, sizeBytes: null, estimatedTokens: null, updatedAt: null, frontmatterIssues: [] },
    workspace: { installed: false, sourcePath: null, isSymlink: false, contentHash: null, sizeBytes: null, estimatedTokens: null, updatedAt: null, frontmatterIssues: [] },
  });

  const providers: ProviderInfo[] = [];

  for (const spec of specs) {
    const allowedRoot = spec.id === "workspace" ? cwd : home;
    const existingRoots = spec.skillDirs.filter((d) =>
      isAllowedSkillRoot(d, allowedRoot),
    );
    const detected =
      existingRoots.length > 0 ||
      spec.detectDirs.some((d) =>
        spec.id === "workspace"
          ? isAllowedSkillRoot(d, cwd)
          : existsSync(d) && isDir(d),
      );

    const seenInProvider = new Set<string>();

    for (const root of existingRoots) {
      for (const found of findSkillFiles(root, allowedRoot, 3)) {
        const skillFile = found.path;
        const folderName = basename(join(skillFile, ".."));
        let parsed = { name: folderName, description: null as string | null };
        let contentHash: string | null = null;
        let sizeBytes: number | null = null;
        let estimatedTokens: number | null = null;
        let updatedAt: string | null = null;
        let frontmatterIssues: string[] = [];

        try {
          const text = readFileSync(skillFile, "utf8");
          const stat = statSync(skillFile);
          parsed = parseSkillFrontmatter(text, folderName);
          contentHash = computeSkillContentHash(text);
          sizeBytes = stat.size;
          estimatedTokens = estimateSkillTokens(text);
          updatedAt = stat.mtime.toISOString();
          frontmatterIssues = lintSkillFrontmatter(text, estimatedTokens);
        } catch {
          // Keep folder name fallback.
        }

        const key = parsed.name.toLowerCase().replace(/[^a-z0-9_-]+/g, "-");
        if (!key) continue;

        seenInProvider.add(key);

        let entry = skillMap.get(key);
        if (!entry) {
          entry = {
            name: parsed.name,
            description: parsed.description,
            providers: emptyProviders(),
          };
          skillMap.set(key, entry);
        } else if (!entry.description && parsed.description) {
          entry.description = parsed.description;
        }

        if (!entry.providers[spec.id].installed) {
          entry.providers[spec.id] = {
            installed: true,
            sourcePath: skillFile,
            isSymlink: found.isSymlink,
            contentHash,
            sizeBytes,
            estimatedTokens,
            updatedAt,
            frontmatterIssues,
          };
        }
      }
    }

    providers.push({
      id: spec.id,
      label: spec.label,
      detected,
      skillCount: seenInProvider.size,
      roots: existingRoots,
    });
  }

  const detectedIds = providers
    .filter((p) => p.detected && p.id !== "workspace")
    .map((p) => p.id);

  const skills: SkillMatrixRow[] = Array.from(skillMap.entries())
    .map(([id, entry]) => {
      const installedStatuses = (
        Object.values(entry.providers) as SkillProviderStatus[]
      ).filter((p) => p.installed);
      const installedCount = installedStatuses.length;
      const missingProviders = detectedIds.filter(
        (pid) => !entry.providers[pid].installed,
      );
      const uniqueHashes = new Set(
        installedStatuses
          .map((p) => p.contentHash)
          .filter((h): h is string => typeof h === "string" && h.length > 0),
      );
      const hasDrift = installedCount >= 2 && uniqueHashes.size > 1;
      const estimatedTokens = Math.max(
        0,
        ...installedStatuses.map((p) => p.estimatedTokens ?? 0),
      );
      const frontmatterIssues = Array.from(
        new Set(installedStatuses.flatMap((p) => p.frontmatterIssues ?? [])),
      );

      return {
        id,
        name: entry.name,
        description: entry.description,
        providers: entry.providers,
        installedCount,
        missingProviders,
        hasDrift,
        estimatedTokens,
        frontmatterIssues,
      };
    })
    .sort((a, b) => b.installedCount - a.installedCount || a.name.localeCompare(b.name));

  const syncedAcrossAll =
    detectedIds.length > 0
      ? skills.filter((s) => s.missingProviders.length === 0).length
      : 0;
  const providerOnly = skills.filter((s) => s.installedCount === 1).length;
  const driftedSkills = skills.filter((s) => s.hasDrift).length;
  const totalPromptTokens = skills.reduce((sum, s) => sum + s.estimatedTokens, 0);

  return {
    scannedAt: new Date().toISOString(),
    providers,
    skills,
    summary: {
      detectedProviders: providers.filter((p) => p.detected).length,
      totalUniqueSkills: skills.length,
      syncedAcrossAll,
      providerOnly,
      driftedSkills,
      totalPromptTokens,
    },
  };
}

/**
 * Safely reads a skill's `SKILL.md` content exclusively through server-side
 * `discoverLocalSkills()` resolution (never accepts arbitrary file paths).
 */
export function readSkillContent(
  skillId: string,
  provider: ProviderId,
  options: { home?: string; cwd?: string } = {},
): SkillContentResult {
  const discovery = discoverLocalSkills(options);
  const skill = discovery.skills.find((s) => s.id === skillId);
  const status = skill?.providers[provider];

  if (!skill || !status?.installed || !status.sourcePath) {
    return {
      ok: false,
      code: "not_found",
      message: `Skill "${skillId}" was not found on ${provider}.`,
    };
  }

  try {
    const content = readFileSync(status.sourcePath, "utf8");
    const stat = statSync(status.sourcePath);
    const estimatedTokens = estimateSkillTokens(content);
    return {
      ok: true,
      skillId: skill.id,
      provider,
      content,
      hash: computeSkillContentHash(content),
      sizeBytes: stat.size,
      estimatedTokens,
      updatedAt: stat.mtime.toISOString(),
      frontmatterIssues: lintSkillFrontmatter(content, estimatedTokens),
    };
  } catch (err) {
    return {
      ok: false,
      code: "io_error",
      message: err instanceof Error ? err.message : "Failed to read SKILL.md.",
    };
  }
}

/** Computes a line-by-line diff between two `SKILL.md` documents. */
export function diffSkillContents(
  leftText: string,
  rightText: string,
): SkillDiffLine[] {
  const splitLines = (text: string): string[] =>
    text === "" ? [] : text.replace(/\r\n/g, "\n").split("\n");

  const left = splitLines(leftText);
  const right = splitLines(rightText);

  let prefix = 0;
  while (
    prefix < left.length &&
    prefix < right.length &&
    left[prefix] === right[prefix]
  ) {
    prefix++;
  }

  let suffix = 0;
  while (
    suffix < left.length - prefix &&
    suffix < right.length - prefix &&
    left[left.length - 1 - suffix] === right[right.length - 1 - suffix]
  ) {
    suffix++;
  }

  const out: SkillDiffLine[] = [];
  for (let i = 0; i < prefix; i++) {
    out.push({ type: "same", line: left[i] });
  }

  const midLeft = left.slice(prefix, left.length - suffix);
  const midRight = right.slice(prefix, right.length - suffix);
  const m = midLeft.length;
  const n = midRight.length;

  if (m === 0 && n === 0) {
    // Nothing in the middle.
  } else if (m * n <= 1_000_000) {
    const dp: Int32Array[] = Array.from(
      { length: m + 1 },
      () => new Int32Array(n + 1),
    );
    for (let i = m - 1; i >= 0; i--) {
      for (let j = n - 1; j >= 0; j--) {
        if (midLeft[i] === midRight[j]) {
          dp[i][j] = dp[i + 1][j + 1] + 1;
        } else {
          dp[i][j] = dp[i + 1][j] >= dp[i][j + 1] ? dp[i + 1][j] : dp[i][j + 1];
        }
      }
    }

    let i = 0;
    let j = 0;
    while (i < m && j < n) {
      if (midLeft[i] === midRight[j]) {
        out.push({ type: "same", line: midLeft[i] });
        i++;
        j++;
      } else if (dp[i + 1][j] >= dp[i][j + 1]) {
        out.push({ type: "remove", line: midLeft[i] });
        i++;
      } else {
        out.push({ type: "add", line: midRight[j] });
        j++;
      }
    }
    while (i < m) {
      out.push({ type: "remove", line: midLeft[i++] });
    }
    while (j < n) {
      out.push({ type: "add", line: midRight[j++] });
    }
  } else {
    for (const line of midLeft) out.push({ type: "remove", line });
    for (const line of midRight) out.push({ type: "add", line });
  }

  for (let k = left.length - suffix; k < left.length; k++) {
    out.push({ type: "same", line: left[k] });
  }

  return out;
}
