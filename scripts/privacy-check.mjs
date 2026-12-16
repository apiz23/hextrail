#!/usr/bin/env node
/**
 * Static zero-egress & privacy audit for Hextrail.
 *
 * Enforces Hextrail's local-first privacy invariants across the monorepo:
 *   1. No analytics, telemetry, session-replay, or crash-reporting packages in
 *      any workspace `package.json` (including `apps/push-worker`).
 *   2. No tracking APIs (`navigator.sendBeacon`, `gtag(`, `dataLayer`,
 *      `analytics.track`, etc.) or known analytics/telemetry domains in shipped
 *      source files.
 *   3. No unexpected hardcoded external `http://` / `https://` URLs in default
 *      shipped source files outside an explicit, code-reviewed allowlist.
 *
 * Opt-in exclusion rationale:
 *   `apps/push-worker` source files are intentionally excluded from the default
 *   shipped URL scan because the worker is an optional, user-deployed
 *   Cloudflare Worker that forwards content-free `{"wake":true}` signals to a
 *   user-configured upstream push endpoint. Its `package.json` IS still audited
 *   for forbidden analytics/telemetry dependencies.
 *
 * Usage:
 *   node scripts/privacy-check.mjs [--root <repo-path>]
 *
 * Exit code 0 = PASS. Non-zero = FAIL.
 */

import { existsSync, readFileSync, readdirSync } from "node:fs";
import { extname, join, relative, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const DEFAULT_ROOT = resolve(HERE, "..");

/* -------------------------------------------------------------------------- */
/* Configuration: shipped roots, deny lists, and explicit URL allowlist       */
/* -------------------------------------------------------------------------- */

/**
 * Default shipped source roots scanned for tracking APIs, analytics domains,
 * and hardcoded external URLs. `apps/push-worker` is intentionally omitted
 * (see header comment), while its package.json is still audited below.
 */
export const SHIPPED_SOURCE_ROOTS = [
  "apps/web/src",
  "apps/daemon/src",
  "apps/mobile/src",
  "apps/mobile/widgets",
  "packages/protocol/src",
  "packages/policy/src",
  "packages/crypto/src",
  "packages/sdk/src",
  "packages/cli/bin",
  "packages/cli/scripts",
];

const SKIP_DIRS = new Set([
  "node_modules",
  "dist",
  ".next",
  "out",
  "coverage",
  "__tests__",
  "__mocks__",
  ".git",
]);

const SKIP_BINARY_EXTS = new Set([
  ".png",
  ".jpg",
  ".jpeg",
  ".gif",
  ".webp",
  ".ico",
  ".woff",
  ".woff2",
  ".ttf",
  ".otf",
  ".eot",
  ".pdf",
  ".zip",
  ".tgz",
  ".gz",
  ".db",
  ".sqlite",
]);

const COMMENT_STRIP_EXTS = new Set([
  ".ts",
  ".tsx",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
  ".swift",
  ".kt",
  ".kts",
  ".java",
  ".c",
  ".h",
  ".m",
  ".mm",
  ".css",
]);

/**
 * Denied analytics, telemetry, crash-reporting, and session-replay package
 * patterns matched against every workspace `package.json` dependency map.
 */
export const DENIED_PACKAGE_PATTERNS = [
  { name: "Sentry", re: /(?:^@sentry\/|(?:^|\/|-)sentry(?:$|-))/i },
  { name: "PostHog", re: /(?:^@posthog\/|(?:^|\/|-)posthog(?:$|-))/i },
  { name: "Mixpanel", re: /(?:^@mixpanel\/|(?:^|\/|-)mixpanel(?:$|-))/i },
  { name: "Segment", re: /(?:^@segment\/|(?:^|\/)analytics-node(?:$|-)|(?:^|\/)segment-(?:analytics|next|react))/i },
  { name: "Amplitude", re: /(?:^@amplitude\/|(?:^|\/|-)amplitude(?:$|-))/i },
  { name: "Datadog", re: /(?:^@datadog\/|(?:^|\/|-)datadog(?:$|-)|^dd-trace$)/i },
  { name: "New Relic", re: /(?:^@newrelic\/|(?:^|\/|-)newrelic(?:$|-))/i },
  { name: "FullStory", re: /(?:^@fullstory\/|(?:^|\/|-)fullstory(?:$|-))/i },
  { name: "Hotjar", re: /(?:^@hotjar\/|(?:^|\/|-)hotjar(?:$|-))/i },
  { name: "Plausible", re: /(?:^@plausible\/|(?:^|\/|-)plausible(?:-tracker|-analytics|$))/i },
  { name: "Umami", re: /(?:^@umami\/|(?:^|\/|-)umami(?:$|-))/i },
  { name: "Vercel Analytics", re: /^@vercel\/(?:analytics|speed-insights)(?:$|-)/i },
  { name: "Google Analytics", re: /(?:google-analytics|^react-ga4?$|^ga-4-react$|^@next\/third-parties$)/i },
  { name: "Bugsnag", re: /(?:^@bugsnag\/|(?:^|\/|-)bugsnag(?:$|-))/i },
  { name: "Rollbar", re: /(?:^@rollbar\/|(?:^|\/|-)rollbar(?:$|-))/i },
  { name: "LogRocket", re: /(?:^@logrocket\/|(?:^|\/|-)logrocket(?:$|-))/i },
  { name: "Heap Analytics", re: /(?:^@heap\/|heap-analytics)/i },
  { name: "Microsoft Clarity", re: /microsoft-clarity/i },
  { name: "Intercom", re: /(?:^@intercom\/|(?:^|\/)intercom-client$)/i },
  { name: "Matomo", re: /(?:^@matomo\/|(?:^|\/|-)matomo(?:$|-))/i },
  { name: "Fathom Analytics", re: /^fathom-client$/i },
];

/**
 * Tracking APIs and known telemetry/analytics domains forbidden in shipped
 * source code. Patterns are scoped so ordinary English words in UI copy or
 * comments (e.g., "telemetry-free" or "plausible uuid") do not false-positive.
 */
export const FORBIDDEN_TRACKING_PATTERNS = [
  // Browser / client tracking APIs
  { label: "sendBeacon API", re: /\b(?:navigator\.)?sendBeacon\s*\(/ },
  { label: "Google gtag()", re: /\bgtag\s*\(/ },
  { label: "Google dataLayer", re: /\b(?:window\.)?dataLayer\b/ },
  { label: "analytics.track/page/identify", re: /\banalytics\.(?:track|page|identify)\s*\(/ },
  { label: "PostHog client call", re: /\bposthog\.(?:init|capture|identify)\s*\(/i },
  { label: "Sentry client call", re: /\bSentry\.(?:init|captureException|captureMessage)\s*\(/ },
  { label: "Mixpanel client call", re: /\bmixpanel\.(?:init|track|identify)\s*\(/i },
  { label: "Amplitude client call", re: /\bamplitude\.(?:init|track|logEvent)\s*\(/i },
  { label: "Plausible client call", re: /\b(?:window\.)?plausible\s*\(/ },
  { label: "Umami client call", re: /\bumami\.track\s*\(/ },
  { label: "Meta Pixel fbq()", re: /\bfbq\s*\(/ },
  { label: "Legacy GA _gaq", re: /\b_gaq\b/ },

  // Known telemetry / analytics / ad domains
  { label: "Google Analytics domain", re: /\b(?:www\.)?google-analytics\.com\b/i },
  { label: "Google Tag Manager domain", re: /\b(?:www\.)?googletagmanager\.com\b/i },
  { label: "Google Analytics collect domain", re: /\banalytics\.google\.com\b/i },
  { label: "DoubleClick domain", re: /\bdoubleclick\.net\b/i },
  { label: "PostHog domain", re: /\b(?:app\.|us\.|eu\.|i\.)?posthog\.com\b/i },
  { label: "Sentry domain", re: /\b(?:[a-z0-9-]+\.)?sentry\.io\b/i },
  { label: "Mixpanel domain", re: /\b(?:api\.|cdn\.)?mixpanel\.com\b/i },
  { label: "Segment domain", re: /\b(?:api\.segment\.io|cdn\.segment\.com)\b/i },
  { label: "Amplitude domain", re: /\b(?:api2?\.)?amplitude\.com\b/i },
  { label: "Datadog domain", re: /\b(?:[a-z0-9-]+\.)?datadoghq\.com\b/i },
  { label: "New Relic domain", re: /\b(?:bam\.nr-data\.net|js-agent\.newrelic\.com)\b/i },
  { label: "FullStory domain", re: /\b(?:edge\.|rs\.)?fullstory\.com\b/i },
  { label: "Hotjar domain", re: /\b(?:static\.|vars\.)?hotjar\.com\b/i },
  { label: "Plausible domain", re: /\bplausible\.io\b/i },
  { label: "Umami domain", re: /\b(?:analytics\.)?umami\.is\b/i },
  { label: "Vercel Analytics domain", re: /\b(?:vitals\.vercel-insights\.com|va\.vercel-scripts\.com)\b/i },
  { label: "Microsoft Clarity domain", re: /\bclarity\.ms\b/i },
  { label: "Heap Analytics domain", re: /\bheapanalytics\.com\b/i },
  { label: "LogRocket domain", re: /\b(?:cdn\.)?logrocket\.(?:io|com)\b/i },
  { label: "Bugsnag domain", re: /\b(?:notify\.|sessions\.)?bugsnag\.com\b/i },
  { label: "Rollbar domain", re: /\bapi\.rollbar\.com\b/i },
  { label: "Intercom domain", re: /\bwidget\.intercom\.io\b/i },
  { label: "Pendo domain", re: /\bcdn\.pendo\.io\b/i },
];

/**
 * Explicit allowlist for benign hardcoded `http://` / `https://` URLs present
 * in shipped Hextrail source code. Every entry is intentionally narrow and
 * documented; any other hardcoded external URL fails the privacy audit.
 */
export const ALLOWED_URL_RULES = [
  {
    reason: "Loopback address (localhost / 127.0.0.1 / [::1])",
    re: /^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(?:\/|$)/i,
  },
  {
    reason: "Tailscale RFC 6598 CGNAT local transport example (100.64.0.0/10)",
    re: /^https:\/\/100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d{1,3}\.\d{1,3}(?::\d+)?(?:\/|$)/,
  },
  {
    reason: "Local mDNS (.local) LAN transport example",
    re: /^https?:\/\/[a-z0-9-]+\.local(?::\d+)?(?:\/|$)/i,
  },
  {
    reason: "Hextrail GitHub repository & documentation links",
    re: /^https:\/\/github\.com\/apiz23\/hextrail(?:\/|$)/i,
  },
  {
    reason: "Node.js official download link (CLI version check hint)",
    re: /^https:\/\/nodejs\.org(?:\/|$)/i,
  },
  {
    reason: "npm package registry documentation link for Hextrail packages",
    re: /^https:\/\/(?:www\.npmjs\.com\/package\/(?:hextrail|@hextrail\/)|registry\.npmjs\.org(?:\/|$))/i,
  },
  {
    reason: "W3C XML / SVG namespace URI",
    re: /^https?:\/\/www\.w3\.org\/(?:2000\/svg|1999\/xhtml|2001\/XMLSchema)/i,
  },
  {
    reason: "Android XML widget schema namespace URI",
    re: /^http:\/\/schemas\.android\.com\/apk\/res\/android$/i,
  },
  {
    reason: "Apple plist DTD namespace URI",
    re: /^https?:\/\/www\.apple\.com\/DTDs\/PropertyList-1\.0\.dtd$/i,
  },
  {
    reason: "Non-routable placeholder/documentation example URL",
    re: /^https?:\/\/(?:\.\.\.|<[^>]+>?|your-host(?:\/|$)|\$\{)/i,
  },
];

/* -------------------------------------------------------------------------- */
/* Helpers                                                                    */
/* -------------------------------------------------------------------------- */

function parseArgs(argv) {
  let root = DEFAULT_ROOT;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--root") {
      const next = argv[i + 1];
      if (!next) {
        throw new Error("--root requires a directory path");
      }
      root = resolve(next);
      i += 1;
    } else if (arg.startsWith("--root=")) {
      root = resolve(arg.slice("--root=".length));
    } else if (arg === "--help" || arg === "-h") {
      console.log("Usage: node scripts/privacy-check.mjs [--root <repo-path>]");
      process.exit(0);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return { root };
}

function isTestFile(filename) {
  return /\.(?:test|spec)\.[^.]+$/i.test(filename);
}

/**
 * Strips C-style line and block comments while preserving string literals and
 * newline positions so reported line numbers remain exact.
 */
function stripCommentsPreservingLines(source) {
  let out = "";
  let i = 0;
  const len = source.length;
  let quote = null; // "'", '"', or "`"

  while (i < len) {
    const ch = source[i];
    const next = source[i + 1];

    if (quote) {
      out += ch;
      if (ch === "\\" && i + 1 < len) {
        out += next;
        i += 2;
        continue;
      }
      if (ch === quote) {
        quote = null;
      }
      i += 1;
      continue;
    }

    if (ch === "'" || ch === '"' || ch === "`") {
      quote = ch;
      out += ch;
      i += 1;
      continue;
    }

    // Single-line comment `// ...`
    if (ch === "/" && next === "/") {
      i += 2;
      while (i < len && source[i] !== "\n") {
        i += 1;
      }
      continue;
    }

    // Block comment `/* ... */`
    if (ch === "/" && next === "*") {
      i += 2;
      while (i < len && !(source[i] === "*" && source[i + 1] === "/")) {
        if (source[i] === "\n") out += "\n";
        i += 1;
      }
      if (i < len) i += 2; // skip closing */
      continue;
    }

    out += ch;
    i += 1;
  }

  return out;
}

function findWorkspacePackageJsons(root) {
  const results = [];
  const rootPkg = join(root, "package.json");
  if (existsSync(rootPkg)) {
    results.push(rootPkg);
  }
  for (const parent of ["apps", "packages"]) {
    const parentDir = join(root, parent);
    if (!existsSync(parentDir)) continue;
    for (const entry of readdirSync(parentDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const pkgPath = join(parentDir, entry.name, "package.json");
      if (existsSync(pkgPath)) {
        results.push(pkgPath);
      }
    }
  }
  return results.sort();
}

function walkShippedFiles(dir, out = []) {
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue;
      walkShippedFiles(join(dir, entry.name), out);
    } else if (entry.isFile()) {
      if (isTestFile(entry.name)) continue;
      if (SKIP_BINARY_EXTS.has(extname(entry.name).toLowerCase())) continue;
      out.push(join(dir, entry.name));
    }
  }
  return out;
}

function normalizeUrlCandidate(raw) {
  let out = raw.replace(/[,;:!?)'"}]+$/, "");
  // Preserve `https://...` placeholder syntax, while trimming a single trailing sentence period.
  if (out.endsWith(".") && !out.endsWith("...")) {
    out = out.slice(0, -1);
  }
  // Preserve closing `]` on IPv6 literals such as `http://[::1]`.
  if (out.endsWith("]") && !out.includes("[")) {
    out = out.slice(0, -1);
  }
  return out;
}

function isUrlAllowlisted(url) {
  return ALLOWED_URL_RULES.some((rule) => rule.re.test(url));
}

/* -------------------------------------------------------------------------- */
/* Audit runner                                                               */
/* -------------------------------------------------------------------------- */

export function runPrivacyAudit(root) {
  const depFindings = [];
  const trackingFindings = [];
  const urlFindings = [];

  // 1. Audit all workspace package.json dependency maps.
  const pkgFiles = findWorkspacePackageJsons(root);
  const depFields = [
    "dependencies",
    "devDependencies",
    "optionalDependencies",
    "peerDependencies",
  ];

  for (const pkgPath of pkgFiles) {
    const relPath = relative(root, pkgPath).replaceAll("\\", "/");
    let pkg;
    try {
      pkg = JSON.parse(readFileSync(pkgPath, "utf8"));
    } catch (err) {
      depFindings.push({
        file: relPath,
        field: "package.json",
        pkgName: "<parse-error>",
        reason: err instanceof Error ? err.message : String(err),
      });
      continue;
    }

    for (const field of depFields) {
      const map = pkg[field];
      if (!map || typeof map !== "object") continue;
      for (const depName of Object.keys(map)) {
        for (const pattern of DENIED_PACKAGE_PATTERNS) {
          if (pattern.re.test(depName)) {
            depFindings.push({
              file: relPath,
              field,
              pkgName: depName,
              reason: `matches forbidden ${pattern.name} telemetry/analytics package pattern`,
            });
            break;
          }
        }
      }
    }
  }

  // 2. Scan shipped source files (excluding tests, build outputs, and opt-in push-worker).
  const shippedFiles = [];
  for (const relRoot of SHIPPED_SOURCE_ROOTS) {
    walkShippedFiles(join(root, relRoot), shippedFiles);
  }
  shippedFiles.sort();

  const urlRegex = /https?:\/\/[^\s"'`)<>\\]+|https?:\/\/<[^>]+>/g;

  for (const filePath of shippedFiles) {
    const relPath = relative(root, filePath).replaceAll("\\", "/");
    const rawText = readFileSync(filePath, "utf8");
    const ext = extname(filePath).toLowerCase();
    const codeText = COMMENT_STRIP_EXTS.has(ext)
      ? stripCommentsPreservingLines(rawText)
      : rawText;

    const lines = codeText.split(/\r?\n/);

    lines.forEach((line, index) => {
      const lineNumber = index + 1;

      // 2a. Tracking APIs & analytics domains
      for (const pattern of FORBIDDEN_TRACKING_PATTERNS) {
        if (pattern.re.test(line)) {
          trackingFindings.push({
            file: relPath,
            line: lineNumber,
            label: pattern.label,
            snippet: line.trim().slice(0, 120),
          });
        }
      }

      // 2b. Hardcoded external http(s) URLs
      const matches = line.match(urlRegex);
      if (matches) {
        for (const match of matches) {
          const url = normalizeUrlCandidate(match);
          if (!isUrlAllowlisted(url)) {
            urlFindings.push({
              file: relPath,
              line: lineNumber,
              url,
            });
          }
        }
      }
    });
  }

  return {
    root,
    scannedPackages: pkgFiles.length,
    scannedFiles: shippedFiles.length,
    depFindings,
    trackingFindings,
    urlFindings,
    passed:
      depFindings.length === 0 &&
      trackingFindings.length === 0 &&
      urlFindings.length === 0,
  };
}

/* -------------------------------------------------------------------------- */
/* CLI entry point                                                            */
/* -------------------------------------------------------------------------- */

function main() {
  const { root } = parseArgs(process.argv.slice(2));
  const result = runPrivacyAudit(root);

  console.log(`Hextrail zero-egress & privacy audit (${root})`);
  console.log(
    `Scanned ${result.scannedPackages} package.json files and ${result.scannedFiles} shipped source files ` +
      `(opt-in apps/push-worker source excluded; its package.json audited).`,
  );

  if (result.depFindings.length === 0) {
    console.log("PASS Dependencies: zero analytics/telemetry packages found");
  } else {
    console.log(`FAIL Dependencies: ${result.depFindings.length} forbidden package(s) found`);
    for (const f of result.depFindings) {
      console.log(`  - ${f.file} [${f.field}] ${f.pkgName}: ${f.reason}`);
    }
  }

  if (result.trackingFindings.length === 0) {
    console.log("PASS Tracking APIs & domains: zero forbidden patterns found in shipped source");
  } else {
    console.log(`FAIL Tracking APIs & domains: ${result.trackingFindings.length} finding(s)`);
    for (const f of result.trackingFindings) {
      console.log(`  - ${f.file}:${f.line} [${f.label}] ${f.snippet}`);
    }
  }

  if (result.urlFindings.length === 0) {
    console.log("PASS Hardcoded external URLs: all shipped URLs match the explicit allowlist");
  } else {
    console.log(`FAIL Hardcoded external URLs: ${result.urlFindings.length} non-allowlisted URL(s)`);
    for (const f of result.urlFindings) {
      console.log(`  - ${f.file}:${f.line} ${f.url}`);
    }
  }

  if (!result.passed) {
    console.error("\nPrivacy audit FAILED.");
    process.exit(1);
  }

  console.log("\nPrivacy audit PASSED.");
}

const isMain =
  process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  try {
    main();
  } catch (err) {
    console.error(`FAIL Privacy audit error: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}
