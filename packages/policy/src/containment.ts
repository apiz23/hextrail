import fs from 'node:fs';
import path from 'node:path';

const IS_WIN32 = process.platform === 'win32';
const MAX_SYMLINK_HOPS = 40;
const MAX_WALK_STEPS = 2048;

interface ParsedPath {
  anchor: string;
  segments: string[];
  isUnc: boolean;
  uncShareKey: string | null;
}

/**
 * Strips safe Windows extended-length prefixes (`\\?\C:\...`, `\\?\UNC\server\share\...`,
 * `\??\C:\...`, `\??\UNC\...`) while rejecting raw NT device paths (`\\.\...`,
 * `\\?\GLOBALROOT\...`, `\\?\Volume{...}`).
 */
function normalizeExtendedPrefix(raw: string): string | null {
  if (!IS_WIN32) return raw;
  const s = raw.replace(/\//g, '\\');

  if (s.startsWith('\\\\.\\')) {
    return null;
  }

  if (s.startsWith('\\\\?\\') || s.startsWith('\\??\\')) {
    const rest = s.slice(4);
    if (rest.toUpperCase().startsWith('UNC\\')) {
      return `\\\\${rest.slice(4)}`;
    }
    if (/^[A-Za-z]:\\/.test(rest)) {
      return rest;
    }
    return null;
  }

  return s;
}

/**
 * Extracts `\\server\share` (lowercased) from a Windows UNC path, or null if not UNC.
 */
function getUncShareKey(normalizedWinPath: string): string | null {
  const match = /^\\\\([^\\]+)\\([^\\]+)(?:\\|$)/.exec(normalizedWinPath);
  if (!match || !match[1] || !match[2]) return null;
  return `\\\\${match[1].toLowerCase()}\\${match[2].toLowerCase()}`;
}

function parseAbsoluteOrRelative(
  raw: string,
  baseAnchorPath: string | null,
): ParsedPath | null {
  const normalized = normalizeExtendedPrefix(raw);
  if (normalized === null || normalized.length === 0) return null;

  if (IS_WIN32) {
    // UNC path: \\server\share\...
    if (normalized.startsWith('\\\\')) {
      const match = /^\\\\([^\\]+)\\([^\\]+)(?:\\(.*))?$/.exec(normalized);
      if (!match || !match[1] || !match[2]) {
        // Incomplete UNC such as "\\" or "\\server"
        return null;
      }
      const anchor = `\\\\${match[1]}\\${match[2]}\\`;
      const rest = match[3] ?? '';
      return {
        anchor,
        segments: rest.length > 0 ? rest.split('\\').filter(Boolean) : [],
        isUnc: true,
        uncShareKey: `\\\\${match[1].toLowerCase()}\\${match[2].toLowerCase()}`,
      };
    }

    // Drive-anchored path: C:\...
    const driveAbs = /^([A-Za-z]:)\\(.*)$/.exec(normalized);
    if (driveAbs && driveAbs[1]) {
      const anchor = `${driveAbs[1].toUpperCase()}\\`;
      const rest = driveAbs[2] ?? '';
      return {
        anchor,
        segments: rest.length > 0 ? rest.split('\\').filter(Boolean) : [],
        isUnc: false,
        uncShareKey: null,
      };
    }

    // Drive-relative path: C:foo\bar (resolve against that drive's cwd via path.resolve)
    if (/^[A-Za-z]:/.test(normalized)) {
      const resolved = path.win32.resolve(normalized);
      return parseAbsoluteOrRelative(resolved, null);
    }

    // Root-relative path: \foo\bar -> anchored to base drive root
    if (normalized.startsWith('\\')) {
      const fallbackBase = baseAnchorPath ?? process.cwd();
      const baseRoot = path.win32.parse(fallbackBase).root;
      if (!baseRoot) return null;
      const isUnc = baseRoot.startsWith('\\\\');
      const anchor = baseRoot.endsWith('\\') ? baseRoot : `${baseRoot}\\`;
      return {
        anchor,
        segments: normalized.slice(1).split('\\').filter(Boolean),
        isUnc,
        uncShareKey: isUnc ? getUncShareKey(anchor) : null,
      };
    }

    // Relative path: resolve starting from baseAnchorPath (or process.cwd())
    const base = baseAnchorPath ?? path.win32.resolve('.');
    return {
      anchor: base,
      segments: normalized.split('\\').filter(Boolean),
      isUnc: base.startsWith('\\\\'),
      uncShareKey: base.startsWith('\\\\') ? getUncShareKey(base) : null,
    };
  }

  // POSIX
  if (normalized.startsWith('/')) {
    return {
      anchor: '/',
      segments: normalized.slice(1).split('/').filter(Boolean),
      isUnc: false,
      uncShareKey: null,
    };
  }

  const base = baseAnchorPath ?? path.posix.resolve('.');
  return {
    anchor: base,
    segments: normalized.split('/').filter(Boolean),
    isUnc: false,
    uncShareKey: null,
  };
}

function tryNativeRealpath(p: string): string | null {
  try {
    const rp =
      typeof fs.realpathSync.native === 'function'
        ? fs.realpathSync.native(p)
        : fs.realpathSync(p);
    return normalizeExtendedPrefix(rp);
  } catch {
    try {
      const rp = fs.realpathSync(p);
      return normalizeExtendedPrefix(rp);
    } catch {
      return null;
    }
  }
}

function parentOf(p: string): string {
  if (IS_WIN32) {
    // Ensure UNC root \\server\share\ does not escape above the share
    const uncShare = getUncShareKey(p);
    if (uncShare) {
      const trimmed = p.endsWith('\\') ? p.slice(0, -1) : p;
      if (trimmed.toLowerCase() === uncShare) {
        return `${trimmed}\\`;
      }
      const parent = path.win32.dirname(trimmed);
      if (parent.toLowerCase() === uncShare || parent.toLowerCase() === `${uncShare}\\`) {
        return parent.endsWith('\\') ? parent : `${parent}\\`;
      }
      return parent;
    }
    return path.win32.dirname(p);
  }
  return path.posix.dirname(p);
}

function joinSegment(base: string, seg: string): string {
  if (IS_WIN32) {
    return base.endsWith('\\') ? `${base}${seg}` : `${base}\\${seg}`;
  }
  return base.endsWith('/') ? `${base}${seg}` : `${base}/${seg}`;
}

/**
 * Resolves a path left-to-right (matching OS kernel path lookup semantics):
 * - Resolves symlinks and Windows junctions at every segment, including dangling
 *   symlinks and symlinks followed by `..` (e.g. `link/../secret`).
 * - Handles ENOENT gracefully on nonexistent trailing components.
 * - Fails closed (returns null) on null bytes, device paths, symlink loops, or
 *   unexpected FS errors (EACCES/EPERM/EINVAL).
 * - When `allowedUncShareKey` is provided on Windows, refuses to issue FS calls
 *   against a different UNC share (preventing SMB hangs and NTLM credential leaks).
 */
export function resolveContainmentPath(
  rawPath: string,
  options?: { baseDir?: string; allowedUncShareKey?: string | null; skipUncFs?: boolean },
): string | null {
  if (typeof rawPath !== 'string' || rawPath.length === 0 || rawPath.includes('\0')) {
    return null;
  }

  const parsed = parseAbsoluteOrRelative(rawPath, options?.baseDir ?? null);
  if (!parsed) return null;

  if (IS_WIN32 && parsed.isUnc && options && 'allowedUncShareKey' in options) {
    if (options.allowedUncShareKey !== parsed.uncShareKey) {
      return null;
    }
  }

  let current = parsed.anchor;
  const queue = [...parsed.segments];
  let hops = 0;
  let steps = 0;

  // Canonicalize initial anchor if it exists (e.g. /var -> /private/var or drive case)
  let skipFs = Boolean(IS_WIN32 && parsed.isUnc && options?.skipUncFs);
  if (!skipFs) {
    const realAnchor = tryNativeRealpath(current);
    if (realAnchor) {
      current = realAnchor;
    } else if (IS_WIN32 && parsed.isUnc) {
      // Unreachable/nonexistent UNC share: skip further SMB lstat calls on this share
      // to avoid multi-second SMB timeouts and UNKNOWN/ENETUNREACH errors while still
      // enforcing lexical normalization and share containment.
      skipFs = true;
    }
  }

  while (queue.length > 0) {
    if (++steps > MAX_WALK_STEPS) {
      return null;
    }

    const seg = queue.shift()!;
    if (seg === '' || seg === '.') {
      continue;
    }

    if (seg === '..') {
      current = parentOf(current);
      continue;
    }

    const next = joinSegment(current, seg);
    const currentIsUnc = IS_WIN32 && next.startsWith('\\\\');

    if (currentIsUnc && options && 'allowedUncShareKey' in options) {
      if (getUncShareKey(next) !== options.allowedUncShareKey) {
        return null;
      }
    }

    if (currentIsUnc && skipFs) {
      current = next;
      continue;
    }

    let stat: fs.Stats;
    try {
      stat = fs.lstatSync(next);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException | null)?.code;
      if (code === 'ENOENT' || code === 'ENOTDIR') {
        // Nonexistent component: keep lexically and continue processing remaining segments
        current = next;
        continue;
      }
      // Fail closed on EACCES, EPERM, EINVAL, ELOOP, etc.
      return null;
    }

    if (stat.isSymbolicLink()) {
      if (++hops > MAX_SYMLINK_HOPS) {
        return null;
      }

      let rawLinkTarget: string;
      try {
        rawLinkTarget = fs.readlinkSync(next);
      } catch {
        return null;
      }

      const normLink = normalizeExtendedPrefix(rawLinkTarget);
      if (normLink === null || normLink.length === 0 || normLink.includes('\0')) {
        return null;
      }

      const parsedLink = parseAbsoluteOrRelative(normLink, current);
      if (!parsedLink) return null;

      if (IS_WIN32 && parsedLink.isUnc && options && 'allowedUncShareKey' in options) {
        if (options.allowedUncShareKey !== parsedLink.uncShareKey) {
          return null;
        }
      }

      // If the symlink target is absolute/root-relative, reset anchor;
      // if relative, parsedLink.anchor is already `current` (the symlink's parent dir).
      current = parsedLink.anchor;
      if (parsedLink.segments.length > 0) {
        queue.unshift(...parsedLink.segments);
      }
      continue;
    }

    // Existing non-symlink entry: resolve canonical casing / 8.3 short names / mount points.
    const realNext = tryNativeRealpath(next);
    current = realNext ?? next;
  }

  return normalizeForComparison(current);
}

/**
 * Normalizes a resolved path for prefix comparison:
 * - Uniform separators (`\` on win32, `/` on POSIX)
 * - Trims trailing separator except on drive roots (`C:\`), POSIX root (`/`),
 *   and UNC share roots (`\\server\share\`)
 * - Lowercases on Windows (case-insensitive filesystem + drive letters + UNC host/share)
 */
function normalizeForComparison(p: string): string {
  const sep = IS_WIN32 ? '\\' : '/';
  let out = IS_WIN32 ? p.replace(/\//g, '\\') : p;

  if (IS_WIN32) {
    // Drive root: C:\
    if (/^[A-Za-z]:\\?$/.test(out)) {
      return `${out.slice(0, 2).toLowerCase()}\\`;
    }
    // UNC share root: \\server\share or \\server\share\
    const uncRoot = /^\\\\([^\\]+)\\([^\\]+)\\?$/.exec(out);
    if (uncRoot && uncRoot[1] && uncRoot[2]) {
      return `\\\\${uncRoot[1].toLowerCase()}\\${uncRoot[2].toLowerCase()}\\`;
    }
    while (out.length > 3 && out.endsWith(sep)) {
      out = out.slice(0, -1);
    }
    return out.toLowerCase();
  }

  if (out === '/') return '/';
  while (out.length > 1 && out.endsWith('/')) {
    out = out.slice(0, -1);
  }
  return out;
}

function isComparableWithin(normRoot: string, normTarget: string): boolean {
  if (normTarget === normRoot) return true;
  const sep = IS_WIN32 ? '\\' : '/';
  const rootWithSep = normRoot.endsWith(sep) ? normRoot : `${normRoot}${sep}`;
  return normTarget.startsWith(rootWithSep);
}

/**
 * Strict realpath-safe workspace containment check.
 *
 * Returns `true` iff `target` resolves to `root` itself or a descendant of `root`:
 * - Resolves symlinks and Windows junctions at every path segment (including
 *   dangling symlinks and `symlink/..` traversals) with graceful ENOENT handling
 *   for nonexistent trailing segments.
 * - Handles Windows drive letters, case-insensitive comparison, mixed slashes,
 *   UNC paths, and extended-length `\\?\` prefixes.
 * - Fails closed (`false`) on empty inputs, null bytes, device paths, symlink
 *   loops, or permission errors.
 */
export function isWithin(root: string, target: string): boolean {
  if (
    typeof root !== 'string' ||
    typeof target !== 'string' ||
    root.length === 0 ||
    target.length === 0 ||
    root.includes('\0') ||
    target.includes('\0')
  ) {
    return false;
  }

  const normRootInput = normalizeExtendedPrefix(root);
  if (normRootInput === null) return false;
  const rootUncShareKey = IS_WIN32 && normRootInput.startsWith('\\\\') ? getUncShareKey(normRootInput) : null;
  const skipUncFs = rootUncShareKey !== null && tryNativeRealpath(`${rootUncShareKey}\\`) === null;

  const resolvedRoot = resolveContainmentPath(root, { skipUncFs });
  if (resolvedRoot === null) return false;

  const resolvedTarget = resolveContainmentPath(target, {
    baseDir: resolvedRoot,
    allowedUncShareKey: rootUncShareKey,
    skipUncFs,
  });
  if (resolvedTarget === null) return false;

  return isComparableWithin(resolvedRoot, resolvedTarget);
}

/**
 * Checks whether `target` (resolved relative to `baseDir` if relative) is contained
 * within at least one configured workspace root.
 */
export function isWithinAnyFromBase(
  target: string,
  workspaceRoots: readonly string[],
  baseDir?: string,
): boolean {
  if (!Array.isArray(workspaceRoots) || workspaceRoots.length === 0) {
    return false;
  }
  if (typeof target !== 'string' || target.length === 0 || target.includes('\0')) {
    return false;
  }

  const resolvedBase = baseDir ? resolveContainmentPath(baseDir) : null;
  if (baseDir && resolvedBase === null) {
    return false;
  }

  for (const root of workspaceRoots) {
    if (typeof root !== 'string' || root.length === 0 || root.includes('\0')) {
      continue;
    }
    const normRootInput = normalizeExtendedPrefix(root);
    if (normRootInput === null) continue;
    const rootUncShareKey =
      IS_WIN32 && normRootInput.startsWith('\\\\') ? getUncShareKey(normRootInput) : null;
    const skipUncFs = rootUncShareKey !== null && tryNativeRealpath(`${rootUncShareKey}\\`) === null;

    const resolvedRoot = resolveContainmentPath(root, { skipUncFs });
    if (resolvedRoot === null) continue;

    const resolvedTarget = resolveContainmentPath(target, {
      baseDir: resolvedBase ?? resolvedRoot,
      allowedUncShareKey: rootUncShareKey,
      skipUncFs,
    });
    if (resolvedTarget !== null && isComparableWithin(resolvedRoot, resolvedTarget)) {
      return true;
    }
  }

  return false;
}
