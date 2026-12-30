/**
 * Unified diff parser and event-stream diff extractor for mobile thread views.
 */

import type { ServerEventFrame } from '@hextrail/protocol';

export type DiffLineKind = 'meta' | 'hunk' | 'add' | 'del' | 'context';

export interface DiffLine {
  kind: DiffLineKind;
  text: string;
  oldLineNumber?: number;
  newLineNumber?: number;
}

export interface DiffFile {
  path: string;
  oldPath?: string;
  newPath?: string;
  additions: number;
  deletions: number;
  lines: DiffLine[];
  eventSeq?: number;
}

const DIFF_GIT_RE = /^diff --git a\/(.+?) b\/(.+)$/;
const HUNK_HEADER_RE = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/;

function stripDiffPrefix(rawPath: string): string {
  const cleaned = rawPath.trim().split('\t')[0] ?? rawPath.trim();
  if (cleaned === '/dev/null') return '/dev/null';
  if (cleaned.startsWith('a/') || cleaned.startsWith('b/')) {
    return cleaned.slice(2);
  }
  return cleaned;
}

function finalizeFilePath(file: DiffFile, fallbackPath: string): void {
  if (file.newPath && file.newPath !== '/dev/null') {
    file.path = file.newPath;
  } else if (file.oldPath && file.oldPath !== '/dev/null') {
    file.path = file.oldPath;
  } else if (!file.path) {
    file.path = fallbackPath;
  }
}

/**
 * Parse a unified diff string (single-file or multi-file `git diff`) into
 * structured file diffs with line kinds and old/new line numbers.
 */
export function parseUnifiedDiff(diffText: string, fallbackPath = 'changes.patch'): DiffFile[] {
  if (typeof diffText !== 'string' || diffText.trim().length === 0) {
    return [];
  }

  const rawLines = diffText.replace(/\r\n/g, '\n').split('\n');
  // Remove a single trailing empty line produced by trailing newline
  if (rawLines.length > 0 && rawLines[rawLines.length - 1] === '') {
    rawLines.pop();
  }

  const files: DiffFile[] = [];
  let current: DiffFile | null = null;
  let oldLine = 0;
  let newLine = 0;
  let inHunk = false;
  let sawOldHeader = false;

  const ensureFile = (initialPath?: string): DiffFile => {
    if (!current) {
      current = {
        path: initialPath ?? fallbackPath,
        additions: 0,
        deletions: 0,
        lines: [],
      };
      files.push(current);
      sawOldHeader = false;
    }
    return current;
  };

  for (const line of rawLines) {
    const gitMatch = DIFF_GIT_RE.exec(line);
    if (gitMatch) {
      const oldPath = gitMatch[1]!;
      const newPath = gitMatch[2]!;
      current = {
        path: newPath || oldPath || fallbackPath,
        oldPath,
        newPath,
        additions: 0,
        deletions: 0,
        lines: [{ kind: 'meta', text: line }],
      };
      files.push(current);
      inHunk = false;
      sawOldHeader = false;
      continue;
    }

    if (line.startsWith('--- ')) {
      const oldPath = stripDiffPrefix(line.slice(4));
      // Start a new file if current already saw a `--- ` header or entered a hunk
      if (current && (inHunk || sawOldHeader)) {
        current = null;
      }
      const file = ensureFile(oldPath !== '/dev/null' ? oldPath : fallbackPath);
      file.oldPath = oldPath;
      finalizeFilePath(file, fallbackPath);
      file.lines.push({ kind: 'meta', text: line });
      inHunk = false;
      sawOldHeader = true;
      continue;
    }

    if (line.startsWith('+++ ')) {
      const newPath = stripDiffPrefix(line.slice(4));
      const file = ensureFile(newPath !== '/dev/null' ? newPath : fallbackPath);
      file.newPath = newPath;
      finalizeFilePath(file, fallbackPath);
      file.lines.push({ kind: 'meta', text: line });
      inHunk = false;
      continue;
    }

    const hunkMatch = HUNK_HEADER_RE.exec(line);
    if (hunkMatch) {
      const file = ensureFile(fallbackPath);
      oldLine = Number(hunkMatch[1]);
      newLine = Number(hunkMatch[2]);
      inHunk = true;
      file.lines.push({ kind: 'hunk', text: line });
      continue;
    }

    if (
      !inHunk &&
      (line.startsWith('index ') ||
        line.startsWith('new file mode') ||
        line.startsWith('deleted file mode') ||
        line.startsWith('rename from') ||
        line.startsWith('rename to') ||
        line.startsWith('similarity index') ||
        line.startsWith('Binary files '))
    ) {
      const file = ensureFile(fallbackPath);
      file.lines.push({ kind: 'meta', text: line });
      continue;
    }

    if (line.startsWith('\\ ')) {
      const file = ensureFile(fallbackPath);
      file.lines.push({ kind: 'meta', text: line });
      continue;
    }

    if (line.startsWith('+') && !line.startsWith('+++')) {
      const file = ensureFile(fallbackPath);
      const lineNum = inHunk ? newLine++ : undefined;
      file.additions += 1;
      file.lines.push({
        kind: 'add',
        text: line,
        ...(lineNum !== undefined ? { newLineNumber: lineNum } : {}),
      });
      continue;
    }

    if (line.startsWith('-') && !line.startsWith('---')) {
      const file = ensureFile(fallbackPath);
      const lineNum = inHunk ? oldLine++ : undefined;
      file.deletions += 1;
      file.lines.push({
        kind: 'del',
        text: line,
        ...(lineNum !== undefined ? { oldLineNumber: lineNum } : {}),
      });
      continue;
    }

    if (inHunk || current) {
      const file = ensureFile(fallbackPath);
      const o = inHunk ? oldLine++ : undefined;
      const n = inHunk ? newLine++ : undefined;
      file.lines.push({
        kind: 'context',
        text: line,
        ...(o !== undefined ? { oldLineNumber: o } : {}),
        ...(n !== undefined ? { newLineNumber: n } : {}),
      });
    }
  }

  return files.filter((f) => f.lines.length > 0);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function readOptionalPath(record: Record<string, unknown>): string | undefined {
  for (const key of ['path', 'file', 'filePath', 'filename']) {
    const val = record[key];
    if (typeof val === 'string' && val.trim().length > 0) {
      return val.trim();
    }
  }
  return undefined;
}

function collectRawDiffs(
  data: Record<string, unknown>,
): Array<{ diff: string; fallbackPath?: string }> {
  const out: Array<{ diff: string; fallbackPath?: string }> = [];
  const topPath = readOptionalPath(data);

  for (const key of ['diff', 'patch', 'unifiedDiff']) {
    const val = data[key];
    if (typeof val === 'string' && val.trim().length > 0) {
      out.push({ diff: val, fallbackPath: topPath });
    }
  }

  if (isRecord(data.result)) {
    const nestedPath = readOptionalPath(data.result) ?? topPath;
    for (const key of ['diff', 'patch', 'unifiedDiff']) {
      const val = data.result[key];
      if (typeof val === 'string' && val.trim().length > 0) {
        out.push({ diff: val, fallbackPath: nestedPath });
      }
    }
  }

  if (Array.isArray(data.diffs)) {
    for (const entry of data.diffs) {
      if (typeof entry === 'string' && entry.trim().length > 0) {
        out.push({ diff: entry, fallbackPath: topPath });
      } else if (isRecord(entry)) {
        const entryPath = readOptionalPath(entry) ?? topPath;
        const diffStr =
          typeof entry.diff === 'string'
            ? entry.diff
            : typeof entry.patch === 'string'
              ? entry.patch
              : undefined;
        if (diffStr && diffStr.trim().length > 0) {
          out.push({ diff: diffStr, fallbackPath: entryPath });
        }
      }
    }
  }

  return out;
}

/**
 * Extracts and parses all unified diff files from a thread's event stream.
 * Deduplicates by file path, keeping the latest diff snapshot per file.
 */
export function extractDiffsFromEvents(events: readonly ServerEventFrame[]): DiffFile[] {
  const byPath = new Map<string, DiffFile>();

  for (const event of events) {
    const rawDiffs = collectRawDiffs(event.data);
    for (const item of rawDiffs) {
      const parsed = parseUnifiedDiff(item.diff, item.fallbackPath);
      for (const file of parsed) {
        byPath.set(file.path, {
          ...file,
          eventSeq: event.seq,
        });
      }
    }
  }

  return Array.from(byPath.values());
}

/** Monospace columns a line needs: tabs count as 8, CJK and other wide glyphs as 2. */
export function monoCells(text: string): number {
  let cells = 0;
  for (const char of text) {
    if (char === '\t') cells += 8;
    else cells += (char.codePointAt(0) ?? 0) >= 0x1100 ? 2 : 1;
  }
  return cells;
}
