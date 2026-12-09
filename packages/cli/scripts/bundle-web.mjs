#!/usr/bin/env node
/**
 * Bundles Next.js standalone build output into `packages/cli/dist/web` so the
 * `hextrail` npm package is completely self-contained.
 */

import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
} from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const CLI_ROOT = resolve(HERE, "..");
const REPO_ROOT = resolve(CLI_ROOT, "..", "..");
const WEB_ROOT = join(REPO_ROOT, "apps", "web");
const NEXT_DIR = join(WEB_ROOT, ".next");
const STANDALONE_DIR = join(NEXT_DIR, "standalone");
const STATIC_DIR = join(NEXT_DIR, "static");
const PUBLIC_DIR = join(WEB_ROOT, "public");
const DIST_WEB_DIR = join(CLI_ROOT, "dist", "web");

function hasForbiddenSegmentOrDbExt(baseDir, srcPath) {
  const rel = relative(baseDir, srcPath);
  if (!rel || rel === ".") return false;
  const segments = rel.split(/[\\/]+/);
  if (segments.includes(".hextrail") || segments.includes("node_modules")) {
    return true;
  }
  const lower = basename(srcPath).toLowerCase();
  return (
    lower.endsWith(".db") ||
    lower.endsWith(".db-wal") ||
    lower.endsWith(".db-shm")
  );
}

function isDir(p) {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
}

function isInsideDir(root, candidate) {
  const rel = relative(resolve(root), resolve(candidate));
  return rel === "" || (!rel.startsWith("..") && !rel.includes(":"));
}

function copyPackageToRuntime(pkgName, pkgSrc, runtimeModulesDir, overwrite = false) {
  const destDir = join(runtimeModulesDir, ...pkgName.split("/"));
  if (!overwrite && existsSync(destDir)) return;
  if (!isDir(pkgSrc)) return;

  mkdirSync(dirname(destDir), { recursive: true });
  cpSync(pkgSrc, destDir, {
    recursive: true,
    dereference: true,
    force: true,
    filter: (src) => !hasForbiddenSegmentOrDbExt(pkgSrc, src),
  });
}

function collectScopedOrUnscoped(nodeModulesDir, onPackage) {
  if (!existsSync(nodeModulesDir) || !isDir(nodeModulesDir)) return;
  for (const entry of readdirSync(nodeModulesDir)) {
    if (entry === ".pnpm" || entry === ".bin" || entry.startsWith(".")) continue;
    const entryPath = join(nodeModulesDir, entry);
    if (entry.startsWith("@")) {
      if (!isDir(entryPath)) continue;
      for (const sub of readdirSync(entryPath)) {
        if (sub.startsWith(".")) continue;
        onPackage(`${entry}/${sub}`, join(entryPath, sub));
      }
    } else {
      onPackage(entry, entryPath);
    }
  }
}

function assertCleanBundle(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isSymbolicLink()) {
      throw new Error(`Symbolic link leaked into bundle: ${full}`);
    }
    if (entry.name === "node_modules") {
      throw new Error(`Forbidden node_modules directory found in bundle: ${full}`);
    }
    if (entry.name === ".hextrail") {
      throw new Error(`Forbidden .hextrail directory found in bundle: ${full}`);
    }
    if (entry.isDirectory()) {
      assertCleanBundle(full);
    } else {
      const lower = entry.name.toLowerCase();
      if (
        lower.endsWith(".db") ||
        lower.endsWith(".db-wal") ||
        lower.endsWith(".db-shm")
      ) {
        throw new Error(`Forbidden SQLite file leaked into bundle: ${full}`);
      }
    }
  }
}

if (!existsSync(STANDALONE_DIR)) {
  console.error(
    `Missing Next.js standalone output at ${STANDALONE_DIR}.\nRun \`pnpm build\` (or \`pnpm --filter @hextrail/web build\`) first.`,
  );
  process.exit(1);
}

if (!existsSync(STATIC_DIR)) {
  console.error(
    `Missing Next.js static assets at ${STATIC_DIR}.\nRun \`pnpm build\` first.`,
  );
  process.exit(1);
}

rmSync(DIST_WEB_DIR, { recursive: true, force: true });
mkdirSync(DIST_WEB_DIR, { recursive: true });

// 1. Copy standalone app files WITHOUT node_modules, .hextrail, or *.db* files.
cpSync(STANDALONE_DIR, DIST_WEB_DIR, {
  recursive: true,
  dereference: true,
  filter: (src) => !hasForbiddenSegmentOrDbExt(STANDALONE_DIR, src),
});

const monorepoAppDir = join(DIST_WEB_DIR, "apps", "web");
const targetAppDir = existsSync(join(monorepoAppDir, "server.js"))
  ? monorepoAppDir
  : DIST_WEB_DIR;

const serverEntry = join(targetAppDir, "server.js");
if (!existsSync(serverEntry)) {
  console.error(
    `Expected standalone server.js at ${serverEntry}, but it was not found.`,
  );
  process.exit(1);
}

// 2. Hoist all traced runtime packages into ONE flat, symlink-free `_node_modules`
//    directory (renamed away from `node_modules` so `npm pack` preserves it).
const runtimeModulesDir = join(targetAppDir, "_node_modules");
mkdirSync(runtimeModulesDir, { recursive: true });

const pnpmStoreDir = join(STANDALONE_DIR, "node_modules", ".pnpm");
if (existsSync(pnpmStoreDir) && isDir(pnpmStoreDir)) {
  const pnpmPkgRoots = [];
  for (const storeEntry of readdirSync(pnpmStoreDir)) {
    const nm = join(pnpmStoreDir, storeEntry, "node_modules");
    if (existsSync(nm) && isDir(nm)) {
      pnpmPkgRoots.push(nm);
    }
  }

  // Pass 2a: Copy real package directories from `.pnpm/*/node_modules/`.
  for (const nm of pnpmPkgRoots) {
    collectScopedOrUnscoped(nm, (pkgName, pkgPath) => {
      try {
        const st = lstatSync(pkgPath);
        if (!st.isSymbolicLink() && st.isDirectory()) {
          copyPackageToRuntime(pkgName, pkgPath, runtimeModulesDir, false);
        }
      } catch {
        // Ignore broken entries.
      }
    });
  }

  // Pass 2b: Copy any remaining symlinked entries (e.g. workspace links) not yet present.
  for (const nm of pnpmPkgRoots) {
    collectScopedOrUnscoped(nm, (pkgName, pkgPath) => {
      copyPackageToRuntime(pkgName, pkgPath, runtimeModulesDir, false);
    });
  }
}

// Pass 2c & 2d: Copy direct packages from `STANDALONE_DIR/node_modules/*` and
// `STANDALONE_DIR/apps/web/node_modules/*`, letting app-direct deps win on overlap
// without overwriting trimmed standalone `.pnpm` copies with untrimmed repo copies.
const directRoots = [
  join(STANDALONE_DIR, "node_modules"),
  join(STANDALONE_DIR, "apps", "web", "node_modules"),
];
for (const nm of directRoots) {
  collectScopedOrUnscoped(nm, (pkgName, pkgPath) => {
    const destDir = join(runtimeModulesDir, ...pkgName.split("/"));
    let isExternalSymlink = false;
    try {
      const st = lstatSync(pkgPath);
      if (st.isSymbolicLink()) {
        const resolvedTarget = realpathSync(pkgPath);
        isExternalSymlink = !isInsideDir(STANDALONE_DIR, resolvedTarget);
      }
    } catch {
      return;
    }
    const overwrite = !isExternalSymlink || !existsSync(destDir);
    copyPackageToRuntime(pkgName, pkgPath, runtimeModulesDir, overwrite);
  });
}

// Pass 2e: Include traced workspace packages (e.g. `packages/sdk` -> `@hextrail/sdk`).
const standalonePackagesDir = join(STANDALONE_DIR, "packages");
if (existsSync(standalonePackagesDir) && isDir(standalonePackagesDir)) {
  for (const dirName of readdirSync(standalonePackagesDir)) {
    const pkgDir = join(standalonePackagesDir, dirName);
    const pkgJsonPath = join(pkgDir, "package.json");
    if (!existsSync(pkgJsonPath)) continue;
    try {
      const pkg = JSON.parse(readFileSync(pkgJsonPath, "utf8"));
      if (typeof pkg.name === "string" && pkg.name.trim()) {
        copyPackageToRuntime(pkg.name.trim(), pkgDir, runtimeModulesDir, false);
      }
    } catch {
      // Ignore malformed package.json.
    }
  }
}

// Fallback for workspace `@hextrail/sdk` if not traced into standalone `packages/` or `node_modules/`.
const sdkPkgDest = join(runtimeModulesDir, "@hextrail", "sdk", "package.json");
if (!existsSync(sdkPkgDest)) {
  const webSdk = join(WEB_ROOT, "node_modules", "@hextrail", "sdk");
  if (existsSync(join(webSdk, "package.json"))) {
    copyPackageToRuntime("@hextrail/sdk", webSdk, runtimeModulesDir, false);
  }
}

const targetStaticDir = join(targetAppDir, ".next", "static");
mkdirSync(dirname(targetStaticDir), { recursive: true });
cpSync(STATIC_DIR, targetStaticDir, {
  recursive: true,
  dereference: true,
  filter: (src) => !hasForbiddenSegmentOrDbExt(STATIC_DIR, src),
});

if (existsSync(PUBLIC_DIR)) {
  const targetPublicDir = join(targetAppDir, "public");
  cpSync(PUBLIC_DIR, targetPublicDir, {
    recursive: true,
    dereference: true,
    filter: (src) => !hasForbiddenSegmentOrDbExt(PUBLIC_DIR, src),
  });
}

// 3. Verify critical runtime packages and assert zero leaks or node_modules dirs.
for (const requiredPkg of ["next", "styled-jsx", "@hextrail/sdk"]) {
  const pkgJson = join(runtimeModulesDir, ...requiredPkg.split("/"), "package.json");
  if (!existsSync(pkgJson)) {
    console.error(`Missing required runtime package in bundle: ${pkgJson}`);
    process.exit(1);
  }
}

assertCleanBundle(DIST_WEB_DIR);

console.log(`Bundled Next.js standalone server into ${DIST_WEB_DIR}`);
console.log(`Verified server entry: ${serverEntry}`);
console.log(`Verified runtime modules: ${runtimeModulesDir}`);
