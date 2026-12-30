import os from 'node:os';
import path from 'node:path';
import { isWithinAnyFromBase } from './containment.js';
import type { PolicyConfig, PolicyOutcome, PolicyRequest } from './types.js';

const READ_ONLY_TOOLS = new Set(['read', 'glob', 'grep', 'ls', 'view']);
const EXEC_TOOLS = new Set(['bash', 'shell', 'exec', 'sh', 'powershell', 'cmd', 'run_command']);

const PATH_KEYS = new Set([
  'path',
  'paths',
  'file',
  'files',
  'filepath',
  'file_path',
  'filename',
  'file_name',
  'target',
  'targetpath',
  'target_path',
  'dir',
  'directory',
  'cwd',
  'workdir',
  'working_dir',
  'working_directory',
  'root',
  'src',
  'source',
  'dest',
  'dst',
  'destination',
  'from',
  'to',
  'output',
  'output_path',
  'out',
  'out_path',
  'input_path',
  'old_path',
  'new_path',
  'link',
  'symlink',
  'folder',
  'base',
  'basedir',
  'base_dir',
  'include_path',
]);

const COMMAND_KEYS = new Set(['cmd', 'command', 'script', 'args', 'argv']);

const HIGH_RISK_EXEC_PATTERNS: readonly RegExp[] = [
  /(?:^|[\s;&|"'`])rm\s+-[a-zA-Z]*[rf][a-zA-Z]*\b/,
  /(?:^|[\s;&|"'`])sudo\b/,
  /(?:^|[\s;&|"'`])mkfs(?:\.[a-z0-9]+)?\b/,
  /(?:^|[\s;&|"'`])dd\s+if=/,
  /(?:^|[\s;&|"'`])chmod\s+(?:-R\s+)?777\b/,
  /(?:^|[\s;&|"'`])git\s+push\b[^\n;|&]*--force(?:-with-lease)?\b/,
  /(?:^|[\s;&|"'`])git\s+reset\s+--hard\b/,
  /(?:^|[\s;&|"'`])(?:curl|wget)\b[^\n|]*\|\s*(?:sh|bash|zsh|pwsh|powershell)\b/,
  /(?:^|[\s;&|"'`])del\s+\/[sqf]/i,
  /(?:^|[\s;&|"'`])remove-item\b[^\n;|&]*-recurse/i,
];

const MAX_JSON_WALK_NODES = 1024;
const MAX_JSON_WALK_DEPTH = 16;

interface ExtractedCandidates {
  explicitPaths: string[];
  commandStrings: string[];
}

function walkJsonForCandidates(
  value: unknown,
  out: ExtractedCandidates,
  state: { visited: number },
  depth: number,
): void {
  if (depth > MAX_JSON_WALK_DEPTH || ++state.visited > MAX_JSON_WALK_NODES) {
    return;
  }

  if (typeof value === 'string') {
    if (depth === 0) {
      out.commandStrings.push(value);
    }
    return;
  }

  if (Array.isArray(value)) {
    for (const item of value) {
      walkJsonForCandidates(item, out, state, depth + 1);
    }
    return;
  }

  if (value && typeof value === 'object') {
    for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
      const keyLow = key.toLowerCase();
      if (PATH_KEYS.has(keyLow)) {
        if (typeof val === 'string') {
          out.explicitPaths.push(val);
        } else if (Array.isArray(val)) {
          for (const entry of val) {
            if (typeof entry === 'string') {
              out.explicitPaths.push(entry);
            }
          }
        }
      } else if (COMMAND_KEYS.has(keyLow)) {
        if (typeof val === 'string') {
          out.commandStrings.push(val);
        } else if (Array.isArray(val)) {
          for (const entry of val) {
            if (typeof entry === 'string') {
              out.commandStrings.push(entry);
            }
          }
        }
      } else if (val && typeof val === 'object') {
        walkJsonForCandidates(val, out, state, depth + 1);
      }
    }
  }
}

function expandHomeCandidate(candidate: string): string | null {
  if (candidate === '~') {
    return os.homedir();
  }
  if (candidate.startsWith('~/') || candidate.startsWith('~\\')) {
    return path.join(os.homedir(), candidate.slice(2));
  }
  if (candidate.startsWith('~')) {
    // `~otheruser/...` targets another user's home directory — fail closed
    return null;
  }
  return candidate;
}

function isUrlToken(token: string): boolean {
  return /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(token);
}

/**
 * Extracts path-like tokens from shell command strings (e.g. `cat ../secret`,
 * `type C:\Windows\win.ini`, `ls ~/docs`, `cat /etc/passwd`, `cat \\srv\share\a`)
 * while ignoring URLs, CLI flags, and git ref specs (`main..HEAD`, `HEAD~1`).
 */
function extractPathTokensFromCommand(cmd: string): string[] {
  const results: string[] = [];
  const rawTokens = cmd.match(/"[^"]*"|'[^']*'|[^\s;|&<>]+/g);
  if (!rawTokens) return results;

  for (const rawToken of rawTokens) {
    const token = rawToken.replace(/^["']|["']$/g, '');
    if (token.length === 0) continue;
    if (isUrlToken(token)) continue;

    // Handle `--flag=value` or `-f=value`
    let candidate = token;
    const eqIdx = token.indexOf('=');
    if (token.startsWith('-') && eqIdx !== -1) {
      candidate = token.slice(eqIdx + 1).replace(/^["']|["']$/g, '');
      if (candidate.length === 0 || isUrlToken(candidate)) continue;
    }

    // Home expansion (~, ~/..., ~\..., ~user/...)
    if (candidate === '~' || /^~(?:[\\/]|[A-Za-z0-9._-]+[\\/])/.test(candidate)) {
      results.push(candidate);
      continue;
    }

    // Parent directory traversal (`..`, `../...`, `..\...`, `foo/../bar`)
    if (/(?:^|[\\/])\.\.(?:$|[\\/])/.test(candidate)) {
      results.push(candidate);
      continue;
    }

    // Windows UNC or device path (`\\server\share`, `\\?\...`, `\\.\...`)
    if (candidate.startsWith('\\\\')) {
      results.push(candidate);
      continue;
    }

    // Windows drive-letter path (`C:\...`, `C:/...`, `C:foo`)
    if (/^[A-Za-z]:[\\/]/.test(candidate)) {
      results.push(candidate);
      continue;
    }

    // POSIX absolute path (skip short Windows cmd switches like `/c` or `/s`)
    if (candidate.startsWith('/')) {
      const hasSecondSlash = candidate.indexOf('/', 1) !== -1;
      const isKnownPosixRoot =
        /^\/(?:etc|var|tmp|usr|bin|sbin|root|home|proc|sys|dev|opt|lib|mnt|media|Users|Volumes|System|Library|private)(?:$|\/)/.test(
          candidate,
        );
      if (hasSecondSlash || isKnownPosixRoot || candidate === '/') {
        results.push(candidate);
      }
      continue;
    }

    // Relative path tokens with separators (e.g. `./symlink/file` or `sub/link/a`)
    // Exclude flags, globs, and Windows-illegal filename meta-chars to avoid false positives.
    if (
      !candidate.startsWith('-') &&
      (candidate.includes('/') || candidate.includes('\\')) &&
      !/[*?<>|:]/.test(candidate)
    ) {
      results.push(candidate);
    }
  }

  return results;
}

function checkInputPathContainment(req: PolicyRequest, cfg: PolicyConfig): PolicyOutcome | null {
  if (req.inputJson.includes('\0')) {
    return {
      decision: 'deny',
      risk: 'high',
      ruleId: 'path-escape',
      reason: 'null byte in tool input',
    };
  }

  const candidates: ExtractedCandidates = {
    explicitPaths: [],
    commandStrings: [],
  };

  let parsed: unknown;
  let parsedOk = false;
  try {
    parsed = JSON.parse(req.inputJson);
    parsedOk = true;
  } catch {
    parsedOk = false;
  }

  if (parsedOk) {
    walkJsonForCandidates(parsed, candidates, { visited: 0 }, 0);
  } else {
    candidates.commandStrings.push(req.inputJson);
  }

  // 1. Validate explicit path arguments (strict: every path must stay within workspaceRoots)
  for (const rawCandidate of candidates.explicitPaths) {
    if (rawCandidate.length === 0) continue;
    const expanded = expandHomeCandidate(rawCandidate);
    if (expanded === null || !isWithinAnyFromBase(expanded, cfg.workspaceRoots, req.cwd)) {
      return {
        decision: 'deny',
        risk: 'high',
        ruleId: 'path-escape',
        reason: 'path escapes workspace root',
      };
    }
  }

  // 2. Validate path-like tokens extracted from shell/command strings or raw inputs
  for (const cmdStr of candidates.commandStrings) {
    const tokens = extractPathTokensFromCommand(cmdStr);
    for (const token of tokens) {
      const expanded = expandHomeCandidate(token);
      if (expanded === null || !isWithinAnyFromBase(expanded, cfg.workspaceRoots, req.cwd)) {
        return {
          decision: 'deny',
          risk: 'high',
          ruleId: 'path-escape',
          reason: 'path escapes workspace root',
        };
      }
    }
  }

  return null;
}

function isHighRiskExec(inputJson: string): boolean {
  for (const pattern of HIGH_RISK_EXEC_PATTERNS) {
    if (pattern.test(inputJson)) {
      return true;
    }
  }
  return false;
}

/**
 * Evaluates a tool invocation request against workspace containment boundaries,
 * explicit user rules (first match wins), and builtin fail-closed defaults.
 *
 * Evaluation order:
 * 1. Strict workspace containment (cwd absolute + within workspaceRoots + input
 *    path arguments/command paths within workspaceRoots) — cannot be bypassed by rules.
 * 2. Explicit `cfg.rules` in order (first match wins; invalid rule regex fails closed).
 * 3. Builtin defaults: read-only tools -> allow, bash/shell/exec -> ask, unknown -> ask.
 */
export function evaluatePolicy(req: PolicyRequest, cfg: PolicyConfig): PolicyOutcome {
  // 1. Strict workspace containment (non-bypassable security boundary)
  if (typeof req.cwd !== 'string' || req.cwd.length === 0 || req.cwd.includes('\0') || !path.isAbsolute(req.cwd)) {
    return {
      decision: 'deny',
      risk: 'high',
      ruleId: 'cwd-not-absolute',
      reason: 'cwd must be absolute',
    };
  }

  if (!Array.isArray(cfg.workspaceRoots) || cfg.workspaceRoots.length === 0) {
    return {
      decision: 'deny',
      risk: 'high',
      ruleId: 'path-escape',
      reason: 'no workspace roots configured',
    };
  }

  if (!isWithinAnyFromBase(req.cwd, cfg.workspaceRoots)) {
    return {
      decision: 'deny',
      risk: 'high',
      ruleId: 'path-escape',
      reason: 'cwd escapes workspace root',
    };
  }

  const inputContainmentDenial = checkInputPathContainment(req, cfg);
  if (inputContainmentDenial) {
    return inputContainmentDenial;
  }

  // 2. Explicit user rules — first match wins
  for (const rule of cfg.rules ?? []) {
    if (rule.tool !== '*' && rule.tool !== req.tool) {
      continue;
    }
    if (rule.match !== undefined && rule.match !== '') {
      let re: RegExp;
      try {
        re = new RegExp(rule.match);
      } catch {
        return {
          decision: 'deny',
          risk: 'high',
          ruleId: rule.id,
          reason: `invalid regex in rule ${rule.id}`,
        };
      }
      if (!re.test(req.inputJson)) {
        continue;
      }
    }
    return {
      decision: rule.decision,
      risk: rule.risk,
      ruleId: rule.id,
      reason: `rule ${rule.id}`,
    };
  }

  // 3. Builtin defaults (fail-closed)
  if (READ_ONLY_TOOLS.has(req.tool)) {
    return {
      decision: 'allow',
      risk: 'low',
      ruleId: 'read-only',
      reason: 'read-only tool',
    };
  }

  if (EXEC_TOOLS.has(req.tool)) {
    return {
      decision: 'ask',
      risk: isHighRiskExec(req.inputJson) ? 'high' : 'medium',
      ruleId: 'exec-ask',
      reason: 'command execution requires approval',
    };
  }

  return {
    decision: 'ask',
    risk: 'medium',
    ruleId: 'default-ask',
    reason: 'default ask',
  };
}
