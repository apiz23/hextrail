import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { discoverLocalSkills, parseSkillFrontmatter } from "./discover";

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

    const codexOnly = res.skills.find((s) => s.id === "codex-only");
    expect(codexOnly?.providers.codex.installed).toBe(true);
    expect(codexOnly?.providers.claude.installed).toBe(false);
    expect(codexOnly?.missingProviders).toEqual(["claude"]);
  });
});
