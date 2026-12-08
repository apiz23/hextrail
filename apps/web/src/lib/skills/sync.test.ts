import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { syncSkillToProvider } from "./sync";

let tempRoot: string | null = null;

afterEach(() => {
  if (tempRoot) {
    rmSync(tempRoot, { recursive: true, force: true });
    tempRoot = null;
  }
});

describe("syncSkillToProvider", () => {
  it("copies a Codex-only skill to Claude Code and refuses duplicate overwrites", () => {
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

  it("returns not_found when skill does not exist on source provider", () => {
    tempRoot = mkdtempSync(join(tmpdir(), "hx-skill-sync-missing-"));
    const res = syncSkillToProvider(
      { skillId: "ghost", sourceProvider: "codex", targetProvider: "claude" },
      { home: tempRoot, cwd: tempRoot },
    );
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.code).toBe("not_found");
  });
});
