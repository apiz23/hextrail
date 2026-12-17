import { mkdtempSync, mkdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import {
  diffSkillContents,
  discoverLocalSkills,
  lintSkillFrontmatter,
  parseSkillFrontmatter,
  readSkillContent,
  resolveDefaultWorkspaceDir,
} from "./discover";

let tempRoot: string | null = null;

afterEach(() => {
  if (tempRoot) {
    rmSync(tempRoot, { recursive: true, force: true });
    tempRoot = null;
  }
});

describe("parseSkillFrontmatter", () => {
  it("extracts name and description from YAML frontmatter", () => {
    const md = `---\nname: caveman\ndescription: Ultra-terse replies\n---\n# Body`;
    expect(parseSkillFrontmatter(md, "fallback")).toEqual({
      name: "caveman",
      description: "Ultra-terse replies",
    });
  });

  it("falls back to folder name when frontmatter is absent", () => {
    expect(parseSkillFrontmatter("# Just markdown", "my-skill")).toEqual({
      name: "my-skill",
      description: null,
    });
  });
});

describe("lintSkillFrontmatter", () => {
  it("flags missing frontmatter, missing fields, and oversized skills (> 4000 tokens)", () => {
    expect(lintSkillFrontmatter("# No header")).toEqual([
      "Missing YAML frontmatter (no name or description)",
    ]);

    expect(
      lintSkillFrontmatter("---\nname: only-name\n---\n# Body"),
    ).toEqual(["Missing 'description' in frontmatter"]);

    expect(
      lintSkillFrontmatter("---\ndescription: only desc\n---\n# Body"),
    ).toEqual(["Missing 'name' in frontmatter"]);

    const hugeBody = "a".repeat(16_005); // 4002+ tokens
    const issues = lintSkillFrontmatter(
      `---\nname: huge\ndescription: Huge skill\n---\n${hugeBody}`,
    );
    expect(issues).toHaveLength(1);
    expect(issues[0]).toContain("4000");
  });
});

describe("discoverLocalSkills", () => {
  it("detects providers and flags skills missing on other detected providers", () => {
    tempRoot = mkdtempSync(join(tmpdir(), "hx-skills-test-"));
    const home = join(tempRoot, "home");
    const cwd = join(tempRoot, "repo");

    mkdirSync(join(home, ".codex", "skills", "caveman"), { recursive: true });
    mkdirSync(join(home, ".codex", "skills", "codex-only"), { recursive: true });
    mkdirSync(join(home, ".claude", "skills", "caveman"), { recursive: true });

    writeFileSync(
      join(home, ".codex", "skills", "caveman", "SKILL.md"),
      "---\nname: caveman\ndescription: Short responses\n---\n",
    );
    writeFileSync(
      join(home, ".codex", "skills", "codex-only", "SKILL.md"),
      "---\nname: codex-only\ndescription: Only on Codex\n---\n",
    );
    writeFileSync(
      join(home, ".claude", "skills", "caveman", "SKILL.md"),
      "---\nname: caveman\ndescription: Short responses\n---\n",
    );

    const res = discoverLocalSkills({ home, cwd });

    expect(res.summary.detectedProviders).toBe(2);
    expect(res.summary.totalUniqueSkills).toBe(2);
    expect(res.summary.syncedAcrossAll).toBe(1);
    expect(res.summary.providerOnly).toBe(1);
    expect(res.summary.driftedSkills).toBe(0);
    expect(res.summary.totalPromptTokens).toBeGreaterThan(0);

    const codexOnly = res.skills.find((s) => s.id === "codex-only");
    expect(codexOnly?.providers.codex.installed).toBe(true);
    expect(codexOnly?.providers.claude.installed).toBe(false);
    expect(codexOnly?.missingProviders).toEqual(["claude"]);
  });

  it("detects content drift across providers while ignoring CRLF/whitespace normalization", () => {
    tempRoot = mkdtempSync(join(tmpdir(), "hx-skills-drift-"));
    const home = join(tempRoot, "home");
    const cwd = join(tempRoot, "repo");

    mkdirSync(join(home, ".codex", "skills", "synced-crlf"), { recursive: true });
    mkdirSync(join(home, ".claude", "skills", "synced-crlf"), { recursive: true });
    mkdirSync(join(home, ".codex", "skills", "drifted-skill"), { recursive: true });
    mkdirSync(join(home, ".claude", "skills", "drifted-skill"), { recursive: true });

    // Identical content apart from CRLF vs LF and trailing newline.
    writeFileSync(
      join(home, ".codex", "skills", "synced-crlf", "SKILL.md"),
      "---\r\nname: synced-crlf\r\ndescription: Same body\r\n---\r\n# Same\r\n",
    );
    writeFileSync(
      join(home, ".claude", "skills", "synced-crlf", "SKILL.md"),
      "---\nname: synced-crlf\ndescription: Same body\n---\n# Same",
    );

    // Divergent content between providers.
    writeFileSync(
      join(home, ".codex", "skills", "drifted-skill", "SKILL.md"),
      "---\nname: drifted-skill\ndescription: Drift test\n---\n# V1\n",
    );
    writeFileSync(
      join(home, ".claude", "skills", "drifted-skill", "SKILL.md"),
      "---\nname: drifted-skill\ndescription: Drift test\n---\n# V2 updated\n",
    );

    const res = discoverLocalSkills({ home, cwd });

    const synced = res.skills.find((s) => s.id === "synced-crlf");
    expect(synced?.hasDrift).toBe(false);

    const drifted = res.skills.find((s) => s.id === "drifted-skill");
    expect(drifted?.hasDrift).toBe(true);
    expect(drifted?.providers.codex.contentHash).not.toBe(
      drifted?.providers.claude.contentHash,
    );
    expect(drifted?.providers.codex.updatedAt).toBeTruthy();
    expect(drifted?.providers.codex.sizeBytes).toBeGreaterThan(0);
    expect(res.summary.driftedSkills).toBe(1);
  });

  it("estimates tokens and discovers OpenCode & standalone Gemini skill dirs", () => {
    tempRoot = mkdtempSync(join(tmpdir(), "hx-skills-providers-"));
    const home = join(tempRoot, "home");
    const cwd = join(tempRoot, "repo");

    mkdirSync(join(home, ".config", "opencode", "skills", "oc-skill"), {
      recursive: true,
    });
    mkdirSync(join(home, ".gemini", "skills", "gem-skill"), {
      recursive: true,
    });

    const ocBody = "---\nname: oc-skill\n---\n12345678";
    writeFileSync(
      join(home, ".config", "opencode", "skills", "oc-skill", "SKILL.md"),
      ocBody,
    );
    writeFileSync(
      join(home, ".gemini", "skills", "gem-skill", "SKILL.md"),
      "---\nname: gem-skill\ndescription: Gemini standalone\n---\n",
    );

    const res = discoverLocalSkills({ home, cwd });
    const opencode = res.providers.find((p) => p.id === "opencode");
    const antigravity = res.providers.find((p) => p.id === "antigravity");

    expect(opencode?.detected).toBe(true);
    expect(opencode?.skillCount).toBe(1);
    expect(antigravity?.detected).toBe(true);
    expect(antigravity?.skillCount).toBe(1);

    const ocSkill = res.skills.find((s) => s.id === "oc-skill");
    expect(ocSkill?.estimatedTokens).toBe(Math.ceil(ocBody.length / 4));
    expect(ocSkill?.frontmatterIssues).toContain(
      "Missing 'description' in frontmatter",
    );
    expect(res.summary.totalPromptTokens).toBe(
      res.skills.reduce((sum, s) => sum + s.estimatedTokens, 0),
    );
  });

  it("skips symlinked skill directories and symlinked skills roots", () => {
    tempRoot = mkdtempSync(join(tmpdir(), "hx-skills-symlink-"));
    const home = join(tempRoot, "home");
    const cwd = join(tempRoot, "repo");
    const outsideDir = join(tempRoot, "outside");
    const outsideSkill = join(outsideDir, "escaped-skill");

    mkdirSync(outsideSkill, { recursive: true });
    writeFileSync(
      join(outsideSkill, "SKILL.md"),
      "---\nname: escaped-skill\ndescription: Outside root\n---\n",
    );

    const codexSkills = join(home, ".codex", "skills");
    mkdirSync(join(codexSkills, "real-skill"), { recursive: true });
    writeFileSync(
      join(codexSkills, "real-skill", "SKILL.md"),
      "---\nname: real-skill\ndescription: Inside root\n---\n",
    );

    const linkType = process.platform === "win32" ? "junction" : "dir";
    symlinkSync(outsideSkill, join(codexSkills, "escaped-skill"), linkType);

    mkdirSync(join(home, ".claude"), { recursive: true });
    symlinkSync(outsideDir, join(home, ".claude", "skills"), linkType);

    const res = discoverLocalSkills({ home, cwd });
    expect(res.skills.map((s) => s.id)).toEqual(["real-skill"]);
    expect(res.providers.find((p) => p.id === "claude")?.skillCount).toBe(0);
  });

  it("discovers ~/.gemini/config/skills first for Antigravity and supports symlinked T3 roots inside home", () => {
    tempRoot = mkdtempSync(join(tmpdir(), "hx-skills-agy-config-"));
    const home = join(tempRoot, "home");
    const cwd = join(tempRoot, "repo");

    const geminiConfigSkills = join(home, ".gemini", "config", "skills");
    mkdirSync(join(geminiConfigSkills, "agy-skill"), { recursive: true });
    writeFileSync(
      join(geminiConfigSkills, "agy-skill", "SKILL.md"),
      "---\nname: agy-skill\ndescription: Global Antigravity config skill\n---\n",
    );

    const t3ConfigDir = join(
      home,
      ".t3",
      "userdata",
      "providers",
      "antigravity",
      "hash123",
      "config",
    );
    mkdirSync(t3ConfigDir, { recursive: true });
    symlinkSync(
      geminiConfigSkills,
      join(t3ConfigDir, "skills"),
      process.platform === "win32" ? "junction" : "dir",
    );

    const res = discoverLocalSkills({ home, cwd });
    const antigravity = res.providers.find((p) => p.id === "antigravity");
    expect(antigravity?.detected).toBe(true);
    expect(antigravity?.skillCount).toBe(1);
    expect(antigravity?.roots[0]).toBe(geminiConfigSkills);

    const skill = res.skills.find((s) => s.id === "agy-skill");
    expect(skill?.providers.antigravity.installed).toBe(true);
    expect(skill?.providers.antigravity.isSymlink).toBe(false);
    expect(skill?.providers.antigravity.sourcePath).toBe(
      join(geminiConfigSkills, "agy-skill", "SKILL.md"),
    );
  });

  it("discovers in-home symlinked skills with isSymlink=true and prevents symlink cycles", () => {
    tempRoot = mkdtempSync(join(tmpdir(), "hx-skills-inhome-symlink-"));
    const home = join(tempRoot, "home");
    const cwd = join(tempRoot, "repo");

    const sharedSkill = join(home, ".agents", "skills", "foo");
    mkdirSync(sharedSkill, { recursive: true });
    writeFileSync(
      join(sharedSkill, "SKILL.md"),
      "---\nname: foo\ndescription: Shared skill\n---\n",
    );

    const claudeSkills = join(home, ".claude", "skills");
    mkdirSync(claudeSkills, { recursive: true });
    const linkType = process.platform === "win32" ? "junction" : "dir";
    symlinkSync("../../.agents/skills/foo", join(claudeSkills, "foo"), linkType);

    // Self-referential cycle inside ~/.codex/skills should terminate cleanly.
    const codexSkills = join(home, ".codex", "skills");
    mkdirSync(join(codexSkills, "sub"), { recursive: true });
    symlinkSync(codexSkills, join(codexSkills, "sub", "loop"), linkType);

    const res = discoverLocalSkills({ home, cwd });
    const foo = res.skills.find((s) => s.id === "foo");
    expect(foo?.providers.agents.installed).toBe(true);
    expect(foo?.providers.agents.isSymlink).toBe(false);
    expect(foo?.providers.claude.installed).toBe(true);
    expect(foo?.providers.claude.isSymlink).toBe(true);
  });

  it("skips .trash, .hx-stage-*, and .hx-backup-* directories during discovery", () => {
    tempRoot = mkdtempSync(join(tmpdir(), "hx-skills-skip-hidden-"));
    const home = join(tempRoot, "home");
    const cwd = join(tempRoot, "repo");

    const claudeSkills = join(home, ".claude", "skills");
    mkdirSync(join(claudeSkills, "active-skill"), { recursive: true });
    mkdirSync(join(claudeSkills, ".trash", "deleted-skill"), { recursive: true });
    mkdirSync(join(claudeSkills, ".hx-stage-123", "staged-skill"), {
      recursive: true,
    });
    mkdirSync(join(claudeSkills, ".hx-backup-123", "backup-skill"), {
      recursive: true,
    });

    writeFileSync(
      join(claudeSkills, "active-skill", "SKILL.md"),
      "---\nname: active-skill\ndescription: Active\n---\n",
    );
    writeFileSync(
      join(claudeSkills, ".trash", "deleted-skill", "SKILL.md"),
      "---\nname: deleted-skill\ndescription: Deleted\n---\n",
    );
    writeFileSync(
      join(claudeSkills, ".hx-stage-123", "staged-skill", "SKILL.md"),
      "---\nname: staged-skill\ndescription: Staged\n---\n",
    );
    writeFileSync(
      join(claudeSkills, ".hx-backup-123", "backup-skill", "SKILL.md"),
      "---\nname: backup-skill\ndescription: Backup\n---\n",
    );

    const res = discoverLocalSkills({ home, cwd });
    expect(res.skills.map((s) => s.id)).toEqual(["active-skill"]);
  });

  it("walks up to the nearest .git root in resolveDefaultWorkspaceDir when env is unset", () => {
    tempRoot = mkdtempSync(join(tmpdir(), "hx-skills-git-root-"));
    const repoRoot = join(tempRoot, "repo");
    const nestedDir = join(repoRoot, "apps", "web");
    mkdirSync(join(repoRoot, ".git"), { recursive: true });
    mkdirSync(nestedDir, { recursive: true });

    const prevEnv = process.env.HEXTRAIL_WORKSPACE_DIR;
    const prevCwd = process.cwd();
    delete process.env.HEXTRAIL_WORKSPACE_DIR;
    try {
      process.chdir(nestedDir);
      expect(resolveDefaultWorkspaceDir()).toBe(realpathSync(repoRoot));
    } finally {
      process.chdir(prevCwd);
      if (prevEnv === undefined) {
        delete process.env.HEXTRAIL_WORKSPACE_DIR;
      } else {
        process.env.HEXTRAIL_WORKSPACE_DIR = prevEnv;
      }
    }
  });

  it("uses HEXTRAIL_WORKSPACE_DIR as default workspace cwd when options.cwd is omitted", () => {
    tempRoot = mkdtempSync(join(tmpdir(), "hx-skills-ws-env-"));
    const home = join(tempRoot, "home");
    const wsDir = join(tempRoot, "project-ws");

    mkdirSync(join(wsDir, ".claude", "skills", "ws-env-skill"), {
      recursive: true,
    });
    writeFileSync(
      join(wsDir, ".claude", "skills", "ws-env-skill", "SKILL.md"),
      "---\nname: ws-env-skill\ndescription: From env\n---\n",
    );

    const prev = process.env.HEXTRAIL_WORKSPACE_DIR;
    process.env.HEXTRAIL_WORKSPACE_DIR = wsDir;
    try {
      const res = discoverLocalSkills({ home });
      const wsSkill = res.skills.find((s) => s.id === "ws-env-skill");
      expect(wsSkill?.providers.workspace.installed).toBe(true);
    } finally {
      if (prev === undefined) {
        delete process.env.HEXTRAIL_WORKSPACE_DIR;
      } else {
        process.env.HEXTRAIL_WORKSPACE_DIR = prev;
      }
    }
  });
});

describe("readSkillContent & diffSkillContents", () => {
  it("reads skill content safely via discovery and computes line diffs", () => {
    tempRoot = mkdtempSync(join(tmpdir(), "hx-skills-read-"));
    const home = join(tempRoot, "home");
    const cwd = join(tempRoot, "repo");

    mkdirSync(join(home, ".codex", "skills", "alpha"), { recursive: true });
    mkdirSync(join(home, ".claude", "skills", "alpha"), { recursive: true });
    writeFileSync(
      join(home, ".codex", "skills", "alpha", "SKILL.md"),
      "line1\nline2-old\nline3",
    );
    writeFileSync(
      join(home, ".claude", "skills", "alpha", "SKILL.md"),
      "line1\nline2-new\nline3\nline4",
    );

    const left = readSkillContent("alpha", "codex", { home, cwd });
    const right = readSkillContent("alpha", "claude", { home, cwd });
    const missing = readSkillContent("alpha", "cursor", { home, cwd });

    expect(left.ok).toBe(true);
    expect(right.ok).toBe(true);
    expect(missing.ok).toBe(false);

    if (left.ok && right.ok) {
      const diff = diffSkillContents(left.content, right.content);
      expect(diff).toEqual([
        { type: "same", line: "line1" },
        { type: "remove", line: "line2-old" },
        { type: "add", line: "line2-new" },
        { type: "same", line: "line3" },
        { type: "add", line: "line4" },
      ]);
    }
  });
});
