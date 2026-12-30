import {
  existsSync,
  lstatSync,
  mkdtempSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { createSkillInProviders } from "./create";
import { discoverLocalSkills, parseSkillFrontmatter } from "./discover";
import {
  MAX_EXTRA_FILES,
  MAX_EXTRA_FILE_BYTES,
  MAX_SKILL_CONTENT_BYTES,
  MAX_TOTAL_SKILL_BYTES,
} from "./format";
import { getTargetSkillsRoot } from "./sync";

let tempRoot: string | null = null;

afterEach(() => {
  if (tempRoot) {
    rmSync(tempRoot, { recursive: true, force: true });
    tempRoot = null;
  }
});

describe("createSkillInProviders", () => {
  it("creates a skill across multiple providers with deduplicated targets", () => {
    tempRoot = mkdtempSync(join(tmpdir(), "hx-skill-create-multi-"));
    const home = join(tempRoot, "home");

    const content = [
      "---",
      "name: pr-wait",
      "description: Wait for PR checks and summarize status.",
      "---",
      "",
      "# PR Wait",
      "",
      "Run checks before reporting.",
      "",
    ].join("\n");

    const res = createSkillInProviders(
      {
        slug: "pr-wait",
        content,
        targetProviders: ["claude", "codex", "antigravity", "claude"],
      },
      { home },
    );

    expect(res.ok).toBe(true);
    if (!res.ok) return;

    expect(res.slug).toBe("pr-wait");
    expect(res.skillId).toBe("pr-wait");
    expect(res.skipped).toEqual([]);
    expect(res.errors).toEqual([]);
    expect(res.frontmatterIssues).toEqual([]);
    expect(res.estimatedTokens).toBe(Math.ceil(content.length / 4));
    expect(res.created).toHaveLength(3);
    expect(res.created.map((c) => c.provider)).toEqual([
      "claude",
      "codex",
      "antigravity",
    ]);

    for (const provider of ["claude", "codex", "antigravity"] as const) {
      const targetDir = join(getTargetSkillsRoot(provider, home), "pr-wait");
      const skillMd = join(targetDir, "SKILL.md");
      expect(existsSync(skillMd)).toBe(true);
      expect(readFileSync(skillMd, "utf8")).toBe(content);
      expect(readdirSync(getTargetSkillsRoot(provider, home))).toEqual(["pr-wait"]);
    }
  });

  it("writes nested extraFiles and sets executable mode on shebang scripts", () => {
    tempRoot = mkdtempSync(join(tmpdir(), "hx-skill-create-extra-"));
    const home = join(tempRoot, "home");

    const content =
      "---\nname: helper-skill\ndescription: Has scripts and docs\n---\n# Helper\n";

    const res = createSkillInProviders(
      {
        slug: "helper-skill",
        content,
        targetProviders: ["claude"],
        extraFiles: [
          {
            relativePath: "scripts/pr-wait",
            content: "#!/usr/bin/env bash\nset -euo pipefail\necho ok\n",
          },
          {
            relativePath: "references/guide.md",
            content: "# Guide\nRead carefully.\n",
          },
        ],
      },
      { home },
    );

    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.created).toHaveLength(1);

    const skillDir = join(home, ".claude", "skills", "helper-skill");
    const scriptPath = join(skillDir, "scripts", "pr-wait");
    const docPath = join(skillDir, "references", "guide.md");

    expect(readFileSync(scriptPath, "utf8")).toContain("#!/usr/bin/env bash");
    expect(readFileSync(docPath, "utf8")).toBe("# Guide\nRead carefully.\n");

    if (process.platform !== "win32") {
      const scriptMode = statSync(scriptPath).mode & 0o777;
      const docMode = statSync(docPath).mode & 0o777;
      expect(scriptMode & 0o111).toBe(0o111);
      expect(scriptMode).toBe(0o755);
      expect(docMode & 0o111).toBe(0);
    }
  });

  it("skips existing skills with already_exists by default while creating missing providers", () => {
    tempRoot = mkdtempSync(join(tmpdir(), "hx-skill-create-skip-"));
    const home = join(tempRoot, "home");

    const existingDir = join(home, ".claude", "skills", "my-skill");
    mkdirSync(existingDir, { recursive: true });
    writeFileSync(
      join(existingDir, "SKILL.md"),
      "---\nname: my-skill\ndescription: Original\n---\n# Keep Me\n",
    );

    const res = createSkillInProviders(
      {
        slug: "my-skill",
        content: "---\nname: my-skill\ndescription: New\n---\n# Replaced\n",
        targetProviders: ["claude", "codex"],
      },
      { home },
    );

    expect(res.ok).toBe(true);
    if (!res.ok) return;

    expect(res.created.map((c) => c.provider)).toEqual(["codex"]);
    expect(res.skipped).toHaveLength(1);
    expect(res.skipped[0]).toMatchObject({
      provider: "claude",
      code: "already_exists",
    });
    expect(res.errors).toEqual([]);

    expect(readFileSync(join(existingDir, "SKILL.md"), "utf8")).toContain("# Keep Me");
    expect(
      readFileSync(join(home, ".codex", "skills", "my-skill", "SKILL.md"), "utf8"),
    ).toContain("# Replaced");
  });

  it("overwrites existing directory when overwrite=true and SKILL.md exists, but refuses non-skill dirs", () => {
    tempRoot = mkdtempSync(join(tmpdir(), "hx-skill-create-overwrite-"));
    const home = join(tempRoot, "home");

    const claudeSkillDir = join(home, ".claude", "skills", "my-skill");
    mkdirSync(claudeSkillDir, { recursive: true });
    writeFileSync(
      join(claudeSkillDir, "SKILL.md"),
      "---\nname: my-skill\ndescription: Old\n---\n# V1\n",
    );
    writeFileSync(join(claudeSkillDir, "stale.txt"), "old extra file");

    const codexNonSkillDir = join(home, ".codex", "skills", "my-skill");
    mkdirSync(codexNonSkillDir, { recursive: true });
    writeFileSync(join(codexNonSkillDir, "notes.txt"), "arbitrary user folder");

    const res = createSkillInProviders(
      {
        slug: "my-skill",
        content: "---\nname: my-skill\ndescription: Updated\n---\n# V2\n",
        targetProviders: ["claude", "codex"],
        overwrite: true,
      },
      { home },
    );

    expect(res.ok).toBe(true);
    if (!res.ok) return;

    expect(res.created.map((c) => c.provider)).toEqual(["claude"]);
    expect(res.errors).toHaveLength(1);
    expect(res.errors[0]).toMatchObject({
      provider: "codex",
      code: "invalid_target",
    });

    expect(readFileSync(join(claudeSkillDir, "SKILL.md"), "utf8")).toContain("# V2");
    expect(existsSync(join(claudeSkillDir, "stale.txt"))).toBe(false);
    expect(readdirSync(join(home, ".claude", "skills"))).toEqual(["my-skill"]);
    expect(readFileSync(join(codexNonSkillDir, "notes.txt"), "utf8")).toBe(
      "arbitrary user folder",
    );
  });

  it("rejects path traversal and invalid inputs in slug, content, targetProviders, and extraFiles", () => {
    tempRoot = mkdtempSync(join(tmpdir(), "hx-skill-create-invalid-"));
    const home = join(tempRoot, "home");

    const validContent = "---\nname: valid\ndescription: Valid\n---\n# Body\n";

    for (const badSlug of ["../etc", "a/b", "BadSlug", ".hidden", "-lead", ""]) {
      const res = createSkillInProviders(
        {
          slug: badSlug,
          content: validContent,
          targetProviders: ["claude"],
        },
        { home },
      );
      expect(res.ok).toBe(false);
      if (!res.ok) expect(res.code).toBe("invalid_input");
    }

    const emptyContent = createSkillInProviders(
      {
        slug: "valid-slug",
        content: "   \n\t ",
        targetProviders: ["claude"],
      },
      { home },
    );
    expect(emptyContent.ok).toBe(false);
    if (!emptyContent.ok) expect(emptyContent.code).toBe("invalid_input");

    const emptyProviders = createSkillInProviders(
      {
        slug: "valid-slug",
        content: validContent,
        targetProviders: [],
      },
      { home },
    );
    expect(emptyProviders.ok).toBe(false);
    if (!emptyProviders.ok) expect(emptyProviders.code).toBe("invalid_input");

    for (const badExtraPath of [
      "../escape.txt",
      "scripts/../../escape.sh",
      "/abs/path.txt",
      "\\win\\root.txt",
      "\\\\server\\share\\file.txt",
      "C:\\win\\path.txt",
      ".git/config",
      ".GIT/config",
      "sub/node_modules/pkg.js",
      "sub/NODE_MODULES/pkg.js",
      ".hx-stage-123/file.txt",
      ".HX-STAGE-123/file.txt",
      "SKILL.md",
      "skill.md",
      "dir/",
    ]) {
      const res = createSkillInProviders(
        {
          slug: "valid-slug",
          content: validContent,
          targetProviders: ["claude"],
          extraFiles: [{ relativePath: badExtraPath, content: "x" }],
        },
        { home },
      );
      expect(res.ok).toBe(false);
      if (!res.ok) expect(res.code).toBe("invalid_input");
    }

    const duplicateCase = createSkillInProviders(
      {
        slug: "valid-slug",
        content: validContent,
        targetProviders: ["claude"],
        extraFiles: [
          { relativePath: "Scripts/run.sh", content: "echo 1" },
          { relativePath: "scripts/run.sh", content: "echo 2" },
        ],
      },
      { home },
    );
    expect(duplicateCase.ok).toBe(false);
    if (!duplicateCase.ok) expect(duplicateCase.code).toBe("invalid_input");

    const oversizedContent = createSkillInProviders(
      {
        slug: "valid-slug",
        content: "a".repeat(MAX_SKILL_CONTENT_BYTES + 1),
        targetProviders: ["claude"],
      },
      { home },
    );
    expect(oversizedContent.ok).toBe(false);
    if (!oversizedContent.ok) expect(oversizedContent.code).toBe("invalid_input");

    const tooManyExtras = createSkillInProviders(
      {
        slug: "valid-slug",
        content: validContent,
        targetProviders: ["claude"],
        extraFiles: Array.from({ length: MAX_EXTRA_FILES + 1 }, (_, i) => ({
          relativePath: `files/f-${i}.txt`,
          content: "ok",
        })),
      },
      { home },
    );
    expect(tooManyExtras.ok).toBe(false);
    if (!tooManyExtras.ok) expect(tooManyExtras.code).toBe("invalid_input");

    const oversizedExtra = createSkillInProviders(
      {
        slug: "valid-slug",
        content: validContent,
        targetProviders: ["claude"],
        extraFiles: [
          {
            relativePath: "files/big.txt",
            content: "x".repeat(MAX_EXTRA_FILE_BYTES + 1),
          },
        ],
      },
      { home },
    );
    expect(oversizedExtra.ok).toBe(false);
    if (!oversizedExtra.ok) expect(oversizedExtra.code).toBe("invalid_input");

    const oversizedTotal = createSkillInProviders(
      {
        slug: "valid-slug",
        content: validContent,
        targetProviders: ["claude"],
        extraFiles: Array.from({ length: 9 }, (_, i) => ({
          relativePath: `files/part-${i}.txt`,
          content: "x".repeat(MAX_EXTRA_FILE_BYTES),
        })),
      },
      { home },
    );
    expect(9 * MAX_EXTRA_FILE_BYTES).toBeGreaterThan(MAX_TOTAL_SKILL_BYTES);
    expect(oversizedTotal.ok).toBe(false);
    if (!oversizedTotal.ok) expect(oversizedTotal.code).toBe("invalid_input");
  });

  it("refuses symlinked skills roots and symlinked target skill directories (live or dangling)", () => {
    tempRoot = mkdtempSync(join(tmpdir(), "hx-skill-create-symlink-"));
    const home = join(tempRoot, "home");
    const outsideDir = join(tempRoot, "outside");
    const linkType = process.platform === "win32" ? "junction" : "dir";

    mkdirSync(outsideDir, { recursive: true });
    mkdirSync(join(home, ".claude"), { recursive: true });
    symlinkSync(outsideDir, join(home, ".claude", "skills"), linkType);

    const codexRoot = join(home, ".codex", "skills");
    const realInsideDir = join(home, "shared-target");
    mkdirSync(codexRoot, { recursive: true });
    mkdirSync(realInsideDir, { recursive: true });
    writeFileSync(
      join(realInsideDir, "SKILL.md"),
      "---\nname: target-skill\ndescription: Shared\n---\n# Keep\n",
    );
    symlinkSync(realInsideDir, join(codexRoot, "target-skill"), linkType);

    const cursorRoot = join(home, ".cursor", "skills");
    const goneDir = join(tempRoot, "deleted-dir");
    mkdirSync(cursorRoot, { recursive: true });
    mkdirSync(goneDir, { recursive: true });
    symlinkSync(goneDir, join(cursorRoot, "target-skill"), linkType);
    rmSync(goneDir, { recursive: true, force: true });

    // Symlinked ancestor provider directory escaping home (~/.agents -> outside)
    const outsideAgents = join(tempRoot, "outside-agents");
    mkdirSync(outsideAgents, { recursive: true });
    symlinkSync(outsideAgents, join(home, ".agents"), linkType);

    // Real target directory whose only SKILL.md is a symlink must not be overwritten
    const opencodeTarget = join(home, ".config", "opencode", "skills", "target-skill");
    const realSkillMd = join(home, "external-skill.md");
    mkdirSync(opencodeTarget, { recursive: true });
    writeFileSync(realSkillMd, "---\nname: target-skill\ndescription: Linked\n---\n");
    symlinkSync(realSkillMd, join(opencodeTarget, "SKILL.md"));

    const res = createSkillInProviders(
      {
        slug: "target-skill",
        content: "---\nname: target-skill\ndescription: Attempt\n---\n# Attempt\n",
        targetProviders: ["claude", "codex", "cursor", "agents", "opencode"],
        overwrite: true,
      },
      { home },
    );

    expect(res.ok).toBe(true);
    if (!res.ok) return;

    expect(res.created).toEqual([]);
    expect(res.skipped).toEqual([]);
    expect(res.errors).toHaveLength(5);
    for (const err of res.errors) {
      expect(err.code).toBe("invalid_target");
    }

    expect(existsSync(join(outsideDir, "target-skill"))).toBe(false);
    expect(existsSync(join(outsideAgents, "skills", "target-skill"))).toBe(false);
    expect(lstatSync(join(opencodeTarget, "SKILL.md")).isSymbolicLink()).toBe(true);
    expect(lstatSync(join(codexRoot, "target-skill")).isSymbolicLink()).toBe(true);
    expect(readFileSync(join(realInsideDir, "SKILL.md"), "utf8")).toContain("# Keep");
    expect(lstatSync(join(cursorRoot, "target-skill")).isSymbolicLink()).toBe(true);
  });

  it("computes frontmatter lints, token estimates, and YAML block scalar fields cleanly", () => {
    tempRoot = mkdtempSync(join(tmpdir(), "hx-skill-create-lint-"));
    const home = join(tempRoot, "home");

    const foldedContent = [
      "---",
      "name: Folded Skill!",
      "description: >-",
      "  Multi-line folded",
      "  description text.",
      "---",
      "# Body",
      "",
    ].join("\n");

    expect(parseSkillFrontmatter(foldedContent, "fallback")).toEqual({
      name: "Folded Skill!",
      description: "Multi-line folded description text.",
    });

    const foldedRes = createSkillInProviders(
      {
        slug: "folded-skill",
        content: foldedContent,
        targetProviders: ["claude"],
      },
      { home },
    );
    expect(foldedRes.ok).toBe(true);
    if (foldedRes.ok) {
      expect(foldedRes.skillId).toBe("folded-skill-");
      expect(foldedRes.frontmatterIssues).toEqual([]);
      expect(foldedRes.estimatedTokens).toBe(Math.ceil(foldedContent.length / 4));
    }

    const hugeInvalid = `---\nname: huge-incomplete\n---\n${"x".repeat(16_005)}`;
    const lintRes = createSkillInProviders(
      {
        slug: "huge-incomplete",
        content: hugeInvalid,
        targetProviders: ["codex"],
      },
      { home },
    );
    expect(lintRes.ok).toBe(true);
    if (lintRes.ok) {
      expect(lintRes.frontmatterIssues).toHaveLength(2);
      expect(lintRes.frontmatterIssues[0]).toContain("Missing 'description'");
      expect(lintRes.frontmatterIssues[1]).toContain("4000");
    }
  });

  it("integrates with discoverLocalSkills() after creation", () => {
    tempRoot = mkdtempSync(join(tmpdir(), "hx-skill-create-discover-"));
    const home = join(tempRoot, "home");
    const cwd = join(tempRoot, "repo");

    const content = [
      "---",
      "name: release-check",
      "description: >-",
      "  Verify build, lint, and tests",
      "  before tagging a release.",
      "---",
      "",
      "# Release Check",
      "",
    ].join("\n");

    const createdRes = createSkillInProviders(
      {
        slug: "release-check",
        content,
        targetProviders: ["claude", "codex"],
        extraFiles: [
          {
            relativePath: "scripts/verify.sh",
            content: "#!/usr/bin/env bash\necho verified\n",
          },
        ],
      },
      { home },
    );

    expect(createdRes.ok).toBe(true);
    if (!createdRes.ok) return;

    const discovery = discoverLocalSkills({ home, cwd });
    const found = discovery.skills.find((s) => s.id === createdRes.skillId);

    expect(found).toBeDefined();
    expect(found?.name).toBe("release-check");
    expect(found?.description).toBe(
      "Verify build, lint, and tests before tagging a release.",
    );
    expect(found?.hasDrift).toBe(false);
    expect(found?.installedCount).toBe(2);
    expect(found?.estimatedTokens).toBe(createdRes.estimatedTokens);
    expect(found?.frontmatterIssues).toEqual([]);
    expect(found?.providers.claude.installed).toBe(true);
    expect(found?.providers.codex.installed).toBe(true);
    expect(realpathSync(found!.providers.claude.sourcePath!)).toBe(
      join(createdRes.created[0].targetPath, "SKILL.md"),
    );
  });
});
