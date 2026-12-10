import {
  existsSync,
  lstatSync,
  mkdtempSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import {
  bulkSyncMissingSkills,
  removeSkillFromProvider,
  syncSkillToProvider,
} from "./sync";

let tempRoot: string | null = null;

afterEach(() => {
  if (tempRoot) {
    rmSync(tempRoot, { recursive: true, force: true });
    tempRoot = null;
  }
});

describe("syncSkillToProvider", () => {
  it("copies a Codex-only skill to Claude Code and refuses duplicate overwrites by default", () => {
    tempRoot = mkdtempSync(join(tmpdir(), "hx-skill-sync-"));
    const home = join(tempRoot, "home");
    const cwd = join(tempRoot, "repo");

    const codexSkill = join(home, ".codex", "skills", "caveman");
    mkdirSync(codexSkill, { recursive: true });
    writeFileSync(
      join(codexSkill, "SKILL.md"),
      "---\nname: caveman\ndescription: Short replies\n---\n# Caveman",
    );

    const first = syncSkillToProvider(
      { skillId: "caveman", sourceProvider: "codex", targetProvider: "claude" },
      { home, cwd },
    );
    expect(first.ok).toBe(true);
    const copiedSkillMd = join(home, ".claude", "skills", "caveman", "SKILL.md");
    expect(existsSync(copiedSkillMd)).toBe(true);
    expect(readFileSync(copiedSkillMd, "utf8")).toContain("# Caveman");

    // Second sync should fail safely with already_exists instead of overwriting.
    const second = syncSkillToProvider(
      { skillId: "caveman", sourceProvider: "codex", targetProvider: "claude" },
      { home, cwd },
    );
    expect(second.ok).toBe(false);
    if (!second.ok) {
      expect(second.code).toBe("already_exists");
    }
  });

  it("overwrites an existing target skill when overwrite=true and target contains SKILL.md", () => {
    tempRoot = mkdtempSync(join(tmpdir(), "hx-skill-overwrite-"));
    const home = join(tempRoot, "home");
    const cwd = join(tempRoot, "repo");

    const codexSkill = join(home, ".codex", "skills", "caveman");
    const claudeSkill = join(home, ".claude", "skills", "caveman");
    mkdirSync(codexSkill, { recursive: true });
    mkdirSync(claudeSkill, { recursive: true });

    writeFileSync(
      join(codexSkill, "SKILL.md"),
      "---\nname: caveman\ndescription: New version\n---\n# V2",
    );
    writeFileSync(
      join(claudeSkill, "SKILL.md"),
      "---\nname: caveman\ndescription: Old version\n---\n# V1",
    );

    const res = syncSkillToProvider(
      {
        skillId: "caveman",
        sourceProvider: "codex",
        targetProvider: "claude",
        overwrite: true,
      },
      { home, cwd },
    );
    expect(res.ok).toBe(true);
    expect(readFileSync(join(claudeSkill, "SKILL.md"), "utf8")).toContain("# V2");
  });

  it("refuses overwrite when existing target directory lacks a direct SKILL.md", () => {
    tempRoot = mkdtempSync(join(tmpdir(), "hx-skill-no-skillmd-"));
    const home = join(tempRoot, "home");
    const cwd = join(tempRoot, "repo");

    const codexSkill = join(home, ".codex", "skills", "my-skill");
    const claudeDir = join(home, ".claude", "skills", "my-skill");
    mkdirSync(codexSkill, { recursive: true });
    mkdirSync(claudeDir, { recursive: true });

    writeFileSync(
      join(codexSkill, "SKILL.md"),
      "---\nname: my-skill\ndescription: Valid\n---\n",
    );
    writeFileSync(join(claudeDir, "notes.txt"), "not a skill directory");

    const res = syncSkillToProvider(
      {
        skillId: "my-skill",
        sourceProvider: "codex",
        targetProvider: "claude",
        overwrite: true,
      },
      { home, cwd },
    );
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.code).toBe("invalid_target");
    expect(existsSync(join(claudeDir, "notes.txt"))).toBe(true);
  });

  it("returns not_found when skill does not exist on source provider", () => {
    tempRoot = mkdtempSync(join(tmpdir(), "hx-skill-sync-missing-"));
    const res = syncSkillToProvider(
      { skillId: "ghost", sourceProvider: "codex", targetProvider: "claude" },
      { home: tempRoot, cwd: tempRoot },
    );
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.code).toBe("not_found");
  });

  it("refuses to operate when targetDir is a dangling symbolic link", () => {
    tempRoot = mkdtempSync(join(tmpdir(), "hx-skill-dangling-"));
    const home = join(tempRoot, "home");
    const cwd = join(tempRoot, "repo");
    const danglingTarget = join(tempRoot, "deleted-target");

    const codexSkill = join(home, ".codex", "skills", "my-skill");
    const claudeSkillsRoot = join(home, ".claude", "skills");
    mkdirSync(codexSkill, { recursive: true });
    mkdirSync(claudeSkillsRoot, { recursive: true });
    mkdirSync(danglingTarget, { recursive: true });

    writeFileSync(
      join(codexSkill, "SKILL.md"),
      "---\nname: my-skill\ndescription: Valid\n---\n",
    );

    const linkPath = join(claudeSkillsRoot, "my-skill");
    symlinkSync(
      danglingTarget,
      linkPath,
      process.platform === "win32" ? "junction" : "dir",
    );
    rmSync(danglingTarget, { recursive: true, force: true });

    expect(existsSync(linkPath)).toBe(false);
    expect(lstatSync(linkPath).isSymbolicLink()).toBe(true);

    const res = syncSkillToProvider(
      {
        skillId: "my-skill",
        sourceProvider: "codex",
        targetProvider: "claude",
        overwrite: true,
      },
      { home, cwd },
    );
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.code).toBe("invalid_target");
  });

  it("replaces an existing skill folder under a different folder name on overwrite=true", () => {
    tempRoot = mkdtempSync(join(tmpdir(), "hx-skill-diff-folder-"));
    const home = join(tempRoot, "home");
    const cwd = join(tempRoot, "repo");

    const codexSkill = join(home, ".codex", "skills", "caveman-v2");
    const claudeExisting = join(home, ".claude", "skills", "caveman-legacy");
    mkdirSync(codexSkill, { recursive: true });
    mkdirSync(claudeExisting, { recursive: true });

    writeFileSync(
      join(codexSkill, "SKILL.md"),
      "---\nname: caveman\ndescription: New version\n---\n# V2",
    );
    writeFileSync(
      join(claudeExisting, "SKILL.md"),
      "---\nname: caveman\ndescription: Legacy folder\n---\n# V1",
    );

    const res = syncSkillToProvider(
      {
        skillId: "caveman",
        sourceProvider: "codex",
        targetProvider: "claude",
        overwrite: true,
      },
      { home, cwd },
    );
    expect(res.ok).toBe(true);
    if (res.ok) {
      // `targetPath` is intentionally canonical (realpath); on macOS `tmpdir()`
      // lives under the `/var` -> `/private/var` symlink, so compare canonical.
      expect(res.targetPath).toBe(realpathSync(claudeExisting));
    }
    expect(readFileSync(join(claudeExisting, "SKILL.md"), "utf8")).toContain("# V2");
    expect(existsSync(join(home, ".claude", "skills", "caveman-v2"))).toBe(false);
  });

  it("skips symlinks inside source during atomic overwrite and leaves no temp dirs", () => {
    tempRoot = mkdtempSync(join(tmpdir(), "hx-skill-atomic-"));
    const home = join(tempRoot, "home");
    const cwd = join(tempRoot, "repo");
    const outsideDir = join(tempRoot, "outside-secret");

    const codexSkill = join(home, ".codex", "skills", "my-skill");
    const claudeSkill = join(home, ".claude", "skills", "my-skill");
    mkdirSync(codexSkill, { recursive: true });
    mkdirSync(claudeSkill, { recursive: true });
    mkdirSync(outsideDir, { recursive: true });

    writeFileSync(
      join(codexSkill, "SKILL.md"),
      "---\nname: my-skill\ndescription: Updated\n---\n# Updated",
    );
    writeFileSync(join(codexSkill, "notes.txt"), "safe note");
    writeFileSync(join(outsideDir, "secret.txt"), "do not copy");
    symlinkSync(
      outsideDir,
      join(codexSkill, "linked-dir"),
      process.platform === "win32" ? "junction" : "dir",
    );

    writeFileSync(
      join(claudeSkill, "SKILL.md"),
      "---\nname: my-skill\ndescription: Old\n---\n# Old",
    );

    const res = syncSkillToProvider(
      {
        skillId: "my-skill",
        sourceProvider: "codex",
        targetProvider: "claude",
        overwrite: true,
      },
      { home, cwd },
    );
    expect(res.ok).toBe(true);
    expect(readFileSync(join(claudeSkill, "SKILL.md"), "utf8")).toContain("# Updated");
    expect(readFileSync(join(claudeSkill, "notes.txt"), "utf8")).toBe("safe note");
    expect(existsSync(join(claudeSkill, "linked-dir"))).toBe(false);

    const rootEntries = readdirSync(join(home, ".claude", "skills"));
    expect(rootEntries).toEqual(["my-skill"]);
  });
});

describe("bulkSyncMissingSkills", () => {
  it("copies all missing skills non-destructively and skips existing ones", () => {
    tempRoot = mkdtempSync(join(tmpdir(), "hx-skill-bulk-"));
    const home = join(tempRoot, "home");
    const cwd = join(tempRoot, "repo");

    mkdirSync(join(home, ".codex", "skills", "skill-a"), { recursive: true });
    mkdirSync(join(home, ".codex", "skills", "skill-b"), { recursive: true });
    mkdirSync(join(home, ".claude", "skills", "skill-a"), { recursive: true });

    writeFileSync(
      join(home, ".codex", "skills", "skill-a", "SKILL.md"),
      "---\nname: skill-a\ndescription: Codex A\n---\n# Codex A",
    );
    writeFileSync(
      join(home, ".codex", "skills", "skill-b", "SKILL.md"),
      "---\nname: skill-b\ndescription: Codex B\n---\n# Codex B",
    );
    writeFileSync(
      join(home, ".claude", "skills", "skill-a", "SKILL.md"),
      "---\nname: skill-a\ndescription: Existing Claude A\n---\n# Keep Me",
    );

    const bulk = bulkSyncMissingSkills(
      { targetProvider: "claude" },
      { home, cwd },
    );

    expect(bulk.errors).toEqual([]);
    expect(bulk.synced).toEqual(["skill-b"]);
    expect(bulk.skipped).toEqual(["skill-a"]);

    expect(
      readFileSync(join(home, ".claude", "skills", "skill-a", "SKILL.md"), "utf8"),
    ).toContain("# Keep Me");
    expect(
      readFileSync(join(home, ".claude", "skills", "skill-b", "SKILL.md"), "utf8"),
    ).toContain("# Codex B");
  });
});

describe("removeSkillFromProvider", () => {
  it("removes a managed skill inside getTargetSkillsRoot(provider)", () => {
    tempRoot = mkdtempSync(join(tmpdir(), "hx-skill-remove-"));
    const home = join(tempRoot, "home");
    const cwd = join(tempRoot, "repo");

    const targetDir = join(home, ".claude", "skills", "temp-skill");
    mkdirSync(targetDir, { recursive: true });
    writeFileSync(
      join(targetDir, "SKILL.md"),
      "---\nname: temp-skill\ndescription: Removable\n---\n",
    );

    const res = removeSkillFromProvider(
      { skillId: "temp-skill", provider: "claude" },
      { home, cwd },
    );
    expect(res.ok).toBe(true);
    expect(existsSync(targetDir)).toBe(false);
  });

  it("refuses path traversal, workspace deletion, and skills outside managed target root", () => {
    tempRoot = mkdtempSync(join(tmpdir(), "hx-skill-remove-guard-"));
    const home = join(tempRoot, "home");
    const cwd = join(tempRoot, "repo");

    // Workspace skill
    const wsDir = join(cwd, ".claude", "skills", "repo-skill");
    mkdirSync(wsDir, { recursive: true });
    writeFileSync(
      join(wsDir, "SKILL.md"),
      "---\nname: repo-skill\ndescription: Workspace\n---\n",
    );

    // Claude plugin skill (outside ~/.claude/skills)
    const pluginDir = join(home, ".claude", "plugins", "plugin-skill");
    mkdirSync(pluginDir, { recursive: true });
    writeFileSync(
      join(pluginDir, "SKILL.md"),
      "---\nname: plugin-skill\ndescription: Plugin\n---\n",
    );

    const traversal = removeSkillFromProvider(
      { skillId: "../etc", provider: "claude" },
      { home, cwd },
    );
    expect(traversal.ok).toBe(false);
    if (!traversal.ok) expect(traversal.code).toBe("invalid_target");

    const wsRemove = removeSkillFromProvider(
      { skillId: "repo-skill", provider: "workspace" },
      { home, cwd },
    );
    expect(wsRemove.ok).toBe(false);
    if (!wsRemove.ok) expect(wsRemove.code).toBe("invalid_target");
    expect(existsSync(join(wsDir, "SKILL.md"))).toBe(true);

    const pluginRemove = removeSkillFromProvider(
      { skillId: "plugin-skill", provider: "claude" },
      { home, cwd },
    );
    expect(pluginRemove.ok).toBe(false);
    if (!pluginRemove.ok) expect(pluginRemove.code).toBe("invalid_target");
    expect(existsSync(join(pluginDir, "SKILL.md"))).toBe(true);
  });
});
