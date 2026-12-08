import "server-only";

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";

/**
 * Local-first AI provider & skills scanner.
 *
 * Read-only, depth-bounded discovery of `SKILL.md` files across installed
 * local AI coding providers (Claude Code, Codex, Antigravity, Shared Agents,
 * Cursor, and the current Workspace). Never reads secrets or env files.
 */

export type ProviderId =
  | "claude"
  | "codex"
  | "antigravity"
  | "agents"
  | "cursor"
  | "workspace";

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
}

export interface SkillMatrixRow {
  id: string;
  name: string;
  description: string | null;
  providers: Record<ProviderId, SkillProviderStatus>;
  installedCount: number;
  missingProviders: ProviderId[];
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
  };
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

/** Finds `SKILL.md` files up to `maxDepth` levels deep. */
function findSkillFiles(root: string, maxDepth = 3): string[] {
  if (!existsSync(root) || !isDir(root)) return [];
  const results: string[] = [];

  function walk(dir: string, depth: number) {
    if (depth > maxDepth) return;
    for (const entry of safeReaddir(dir)) {
      if (entry === "node_modules" || entry === ".git") continue;
      const full = join(dir, entry);
      if (entry.toLowerCase() === "skill.md") {
        results.push(full);
      } else if (depth < maxDepth && isDir(full)) {
        walk(full, depth + 1);
      }
    }
  }

  walk(root, 0);
  return results;
}

/** Parses YAML frontmatter (`name`, `description`) from a `SKILL.md` file. */
export function parseSkillFrontmatter(
  content: string,
  fallbackName: string,
): { name: string; description: string | null } {
  const match = /^---\r?\n([\s\S]*?)\r?\n---/.exec(content);
  if (!match) return { name: fallbackName, description: null };

  const block = match[1];
  const nameMatch = /^name:\s*(.+)$/m.exec(block);
  const descMatch = /^description:\s*(.+)$/m.exec(block);

  const clean = (raw: string | undefined) =>
    raw ? raw.trim().replace(/^["']|["']$/g, "").trim() : "";

  const name = clean(nameMatch?.[1]) || fallbackName;
  const desc = clean(descMatch?.[1]) || null;
  return { name, description: desc };
}

function collectAntigravitySkillDirs(home: string): string[] {
  const dirs: string[] = [
    join(home, ".gemini", "antigravity", "skills"),
    join(home, ".gemini", "skills"),
  ];

  const t3AgyRoot = join(home, ".t3", "userdata", "providers", "antigravity");
  if (existsSync(t3AgyRoot) && isDir(t3AgyRoot)) {
    for (const hashDir of safeReaddir(t3AgyRoot)) {
      const base = join(t3AgyRoot, hashDir);
      if (!isDir(base)) continue;
      dirs.push(join(base, "config", "skills"));
      dirs.push(join(base, "config", "plugins"));
      dirs.push(join(base, "antigravity-acp", "builtin", "skills"));
    }
  }

  return dirs;
}

export function buildDefaultSpecs(home = homedir(), cwd = process.cwd()): ProviderScanSpec[] {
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
      id: "workspace",
      label: "This Repo",
      detectDirs: [
        join(cwd, ".claude", "skills"),
        join(cwd, ".codex", "skills"),
        join(cwd, ".agents", "skills"),
        join(cwd, ".agent", "skills"),
      ],
      skillDirs: [
        join(cwd, ".claude", "skills"),
        join(cwd, ".codex", "skills"),
        join(cwd, ".agents", "skills"),
        join(cwd, ".agent", "skills"),
      ],
    },
  ];
}

export function discoverLocalSkills(
  options: { home?: string; cwd?: string } = {},
): SkillsDiscoveryResult {
  const specs = buildDefaultSpecs(
    options.home ?? homedir(),
    options.cwd ?? process.cwd(),
  );

  const skillMap = new Map<
    string,
    {
      name: string;
      description: string | null;
      providers: Record<ProviderId, SkillProviderStatus>;
    }
  >();

  const emptyProviders = (): Record<ProviderId, SkillProviderStatus> => ({
    claude: { installed: false, sourcePath: null },
    codex: { installed: false, sourcePath: null },
    antigravity: { installed: false, sourcePath: null },
    agents: { installed: false, sourcePath: null },
    cursor: { installed: false, sourcePath: null },
    workspace: { installed: false, sourcePath: null },
  });

  const providers: ProviderInfo[] = [];

  for (const spec of specs) {
    const existingRoots = spec.skillDirs.filter((d) => existsSync(d) && isDir(d));
    const detected =
      existingRoots.length > 0 ||
      spec.detectDirs.some((d) => existsSync(d) && isDir(d));

    const seenInProvider = new Set<string>();

    for (const root of existingRoots) {
      for (const skillFile of findSkillFiles(root, 3)) {
        const folderName = basename(join(skillFile, ".."));
        let parsed = { name: folderName, description: null as string | null };
        try {
          const text = readFileSync(skillFile, "utf8").slice(0, 4096);
          parsed = parseSkillFrontmatter(text, folderName);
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
      const installedCount = (Object.values(entry.providers) as SkillProviderStatus[]).filter(
        (p) => p.installed,
      ).length;
      const missingProviders = detectedIds.filter(
        (pid) => !entry.providers[pid].installed,
      );
      return {
        id,
        name: entry.name,
        description: entry.description,
        providers: entry.providers,
        installedCount,
        missingProviders,
      };
    })
    .sort((a, b) => b.installedCount - a.installedCount || a.name.localeCompare(b.name));

  const syncedAcrossAll =
    detectedIds.length > 0
      ? skills.filter((s) => s.missingProviders.length === 0).length
      : 0;
  const providerOnly = skills.filter((s) => s.installedCount === 1).length;

  return {
    scannedAt: new Date().toISOString(),
    providers,
    skills,
    summary: {
      detectedProviders: providers.filter((p) => p.detected).length,
      totalUniqueSkills: skills.length,
      syncedAcrossAll,
      providerOnly,
    },
  };
}
