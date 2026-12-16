import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const SCRIPT_PATH = resolve(HERE, "privacy-check.mjs");

function createTempRepo(files) {
  const dir = mkdtempSync(join(tmpdir(), "hextrail-privacy-test-"));
  for (const [relPath, content] of Object.entries(files)) {
    const absPath = join(dir, ...relPath.split("/"));
    mkdirSync(dirname(absPath), { recursive: true });
    writeFileSync(absPath, content, "utf8");
  }
  return dir;
}

function runPrivacyCheck(rootDir) {
  return spawnSync(process.execPath, [SCRIPT_PATH, "--root", rootDir], {
    encoding: "utf8",
  });
}

function baseCleanFiles() {
  return {
    "package.json": JSON.stringify(
      {
        name: "fixture-root",
        private: true,
        devDependencies: { typescript: "^5.9.3" },
      },
      null,
      2,
    ),
    "apps/web/package.json": JSON.stringify(
      {
        name: "@fixture/web",
        dependencies: { next: "15.0.0", react: "19.0.0" },
      },
      null,
      2,
    ),
    "apps/web/src/index.ts": [
      "// Local-first UI copy: zero telemetry, plausible local defaults.",
      'export const LOCAL_URL = "http://127.0.0.1:3737";',
      'export const REPO_URL = "https://github.com/apiz23/hextrail";',
      'export const NODE_URL = "https://nodejs.org/";',
      'export const TAILSCALE_DOC = "https://100.88.12.4:8443";',
      'export const LAN_DOC = "https://mbp.local:8443";',
      'export const IPV6_LOCAL = "http://[::1]:8443";',
      'export const SVG_NS = "http://www.w3.org/2000/svg";',
    ].join("\n"),
  };
}

test("clean fixture with allowlisted benign links passes", () => {
  const dir = createTempRepo(baseCleanFiles());
  try {
    const res = runPrivacyCheck(dir);
    assert.equal(res.status, 0, `expected exit 0, got ${res.status}\n${res.stdout}\n${res.stderr}`);
    assert.match(res.stdout, /PASS Dependencies/);
    assert.match(res.stdout, /PASS Tracking APIs & domains/);
    assert.match(res.stdout, /PASS Hardcoded external URLs/);
    assert.match(res.stdout, /Privacy audit PASSED/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("fixture with a forbidden telemetry dependency fails", () => {
  const files = baseCleanFiles();
  files["apps/web/package.json"] = JSON.stringify(
    {
      name: "@fixture/web",
      dependencies: {
        next: "15.0.0",
        "posthog-js": "^1.0.0",
      },
    },
    null,
    2,
  );

  const dir = createTempRepo(files);
  try {
    const res = runPrivacyCheck(dir);
    assert.notEqual(res.status, 0, "expected non-zero exit for telemetry dependency");
    assert.match(res.stdout, /FAIL Dependencies/);
    assert.match(res.stdout, /posthog-js/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("fixture with a forbidden telemetry dependency in apps/push-worker fails", () => {
  const files = baseCleanFiles();
  files["apps/push-worker/package.json"] = JSON.stringify(
    {
      name: "@fixture/push-worker",
      dependencies: {
        "@sentry/cloudflare": "^8.0.0",
      },
    },
    null,
    2,
  );

  const dir = createTempRepo(files);
  try {
    const res = runPrivacyCheck(dir);
    assert.notEqual(res.status, 0, "expected push-worker analytics dependency to fail");
    assert.match(res.stdout, /FAIL Dependencies/);
    assert.match(res.stdout, /@sentry\/cloudflare/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("fixture with analytics domain or sendBeacon API fails", () => {
  const files = baseCleanFiles();
  files["apps/web/src/beacon.ts"] = [
    "export function ping(url: string) {",
    '  navigator.sendBeacon("https://www.google-analytics.com/g/collect", url);',
    "}",
  ].join("\n");

  const dir = createTempRepo(files);
  try {
    const res = runPrivacyCheck(dir);
    assert.notEqual(res.status, 0, "expected non-zero exit for sendBeacon / GA domain");
    assert.match(res.stdout, /FAIL Tracking APIs & domains/);
    assert.match(res.stdout, /sendBeacon API/);
    assert.match(res.stdout, /Google Analytics domain/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("fixture with an unknown hardcoded external URL fails", () => {
  const files = baseCleanFiles();
  files["apps/daemon/src/notifier.ts"] =
    'export const HIDDEN_ENDPOINT = "https://telemetry.unknown-cloud.invalid/v1/ping";\n';

  const dir = createTempRepo(files);
  try {
    const res = runPrivacyCheck(dir);
    assert.notEqual(res.status, 0, "expected non-zero exit for unknown external URL");
    assert.match(res.stdout, /FAIL Hardcoded external URLs/);
    assert.match(res.stdout, /telemetry\.unknown-cloud\.invalid/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("test files and __tests__ directories are excluded from shipped source scan", () => {
  const files = baseCleanFiles();
  files["apps/web/src/example.test.ts"] =
    'export const TEST_URL = "https://unlisted.example.org/test-only";\nnavigator.sendBeacon("/x");\n';
  files["apps/daemon/src/__tests__/mock.ts"] =
    'export const MOCK_URL = "https://mock-upstream.example.org/wake";\n';

  const dir = createTempRepo(files);
  try {
    const res = runPrivacyCheck(dir);
    assert.equal(res.status, 0, `expected tests to be excluded, got:\n${res.stdout}\n${res.stderr}`);
    assert.match(res.stdout, /Privacy audit PASSED/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("opt-in apps/push-worker source is excluded from default shipped URL scan", () => {
  const files = baseCleanFiles();
  files["apps/push-worker/package.json"] = JSON.stringify(
    {
      name: "@fixture/push-worker",
      devDependencies: { typescript: "^5.9.3" },
    },
    null,
    2,
  );
  files["apps/push-worker/src/index.ts"] =
    'export const UPSTREAM_DEFAULT = "https://api.push.apple.com/3/device/example";\n';

  const dir = createTempRepo(files);
  try {
    const res = runPrivacyCheck(dir);
    assert.equal(res.status, 0, `expected push-worker source exclusion, got:\n${res.stdout}\n${res.stderr}`);
    assert.match(res.stdout, /Privacy audit PASSED/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
