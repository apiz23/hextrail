/**
 * Linear-time secret redaction for outbound WS payloads, summaries, and logs.
 *
 * Security invariants:
 * - Never throws on any input (binary, null bytes, unpaired surrogates, non-string).
 * - Strictly O(n) linear time with no backtracking regexes.
 * - Caps work on oversized inputs (> MAX_REDACT_INPUT_CHARS) and fails closed by
 *   truncating the unscanned tail rather than emitting raw unredacted data.
 */

const MAX_REDACT_INPUT_CHARS = 2 * 1024 * 1024; // 2 MiB characters
const MAX_PEM_BLOCK_CHARS = 32 * 1024; // 32 KiB per PEM private key block
const PEM_BEGIN_PREFIX = '-----BEGIN ';
const PEM_LABEL_RE = /^[A-Z0-9 ]{0,40}PRIVATE KEY(?: BLOCK)?$/;

/**
 * Single-pass O(n) PEM private key redactor.
 *
 * Scans disjoint intervals bounded by the next `-----BEGIN ` marker and
 * `MAX_PEM_BLOCK_CHARS`, eliminating quadratic scans even on adversarial inputs
 * with thousands of unclosed `-----BEGIN PRIVATE KEY-----` headers.
 */
function redactPemPrivateKeys(input: string): string {
  if (!input.includes(PEM_BEGIN_PREFIX)) {
    return input;
  }

  const out: string[] = [];
  let cursor = 0;

  while (cursor < input.length) {
    const beginIdx = input.indexOf(PEM_BEGIN_PREFIX, cursor);
    if (beginIdx === -1) {
      out.push(input.slice(cursor));
      break;
    }

    const labelStart = beginIdx + PEM_BEGIN_PREFIX.length;
    const headerClose = input.indexOf('-----', labelStart);
    if (headerClose === -1 || headerClose - labelStart > 64) {
      out.push(input.slice(cursor, labelStart));
      cursor = labelStart;
      continue;
    }

    const label = input.slice(labelStart, headerClose);
    if (!PEM_LABEL_RE.test(label)) {
      out.push(input.slice(cursor, headerClose + 5));
      cursor = headerClose + 5;
      continue;
    }

    // Emit text preceding this private key block
    out.push(input.slice(cursor, beginIdx));
    out.push('[REDACTED:private-key]');

    const bodyStart = headerClose + 5;
    const nextBegin = input.indexOf(PEM_BEGIN_PREFIX, bodyStart);
    const windowEnd = Math.min(
      input.length,
      bodyStart + MAX_PEM_BLOCK_CHARS,
      nextBegin === -1 ? input.length : nextBegin,
    );

    const endMarker = `-----END ${label}-----`;
    const bodyWindow = input.slice(bodyStart, windowEnd);
    const relEnd = bodyWindow.indexOf(endMarker);

    if (relEnd !== -1) {
      cursor = bodyStart + relEnd + endMarker.length;
    } else {
      // Unclosed/truncated private key block: swallow contiguous PEM body lines
      // (base64, PEM headers like Proc-Type/DEK-Info, whitespace) up to blank line or next BEGIN.
      let pos = bodyStart;
      while (pos < windowEnd) {
        const nl = input.indexOf('\n', pos);
        const lineEnd = nl === -1 || nl >= windowEnd ? windowEnd : nl + 1;
        const line = input.slice(pos, lineEnd).trim();
        if (line === '') {
          // Stop at blank line (leave trailing newline/content after blank line intact)
          if (pos > bodyStart) break;
          pos = lineEnd;
          continue;
        }
        if (/^[A-Za-z0-9+/=_-]+$/.test(line) || /^(?:Proc-Type|DEK-Info|Version|Comment):/i.test(line)) {
          pos = lineEnd;
          continue;
        }
        break;
      }
      cursor = pos;
    }
  }

  return out.join('');
}

/**
 * Strictly linear-time regex patterns (concrete literal prefixes, disjoint char
 * classes, bounded quantifiers where adjacent). Order matters: more specific
 * prefixes (e.g. `sk-ant-`, JWTs) run before broader rules (e.g. `sk-`, generic
 * Authorization Bearer tokens).
 */
const SECRET_PATTERNS: ReadonlyArray<readonly [RegExp, string]> = [
  // Anthropic API keys
  [/\bsk-ant-[A-Za-z0-9_-]{10,}/g, '[REDACTED:anthropic-key]'],
  // OpenAI API keys (legacy sk-, project sk-proj-, service account sk-svcacct-, etc.)
  [/\bsk-[A-Za-z0-9_-]{10,}/g, '[REDACTED:openai-key]'],
  // GitHub fine-grained PATs
  [/\bgithub_pat_[A-Za-z0-9_]{20,}/g, '[REDACTED:github-token]'],
  // GitHub classic tokens
  [/\bgh[pousr]_[A-Za-z0-9]{20,}/g, '[REDACTED:github-token]'],
  // Slack rotating / enterprise tokens and standard tokens
  [/\bxoxe\.xox[bp]-[A-Za-z0-9-]{10,}/g, '[REDACTED:slack-token]'],
  [/\bxox[baprs]-[A-Za-z0-9-]{10,}/g, '[REDACTED:slack-token]'],
  // Slack incoming webhooks
  [/https:\/\/hooks\.slack\.com\/services\/[A-Za-z0-9/_-]{16,}/g, '[REDACTED:slack-webhook]'],
  // AWS access key IDs
  [/\b(?:AKIA|ASIA|AIDA|AROA|ANPA|ANVA)[0-9A-Z]{16}\b/g, '[REDACTED:aws-key]'],
  // Google API keys
  [/\bAIza[0-9A-Za-z_-]{20,}\b/g, '[REDACTED:google-key]'],
  // JWTs (header.payload.signature)
  [/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g, '[REDACTED:jwt]'],
  // npm access tokens
  [/\bnpm_[A-Za-z0-9]{20,}\b/g, '[REDACTED:npm-token]'],
  // Stripe live keys
  [/\b[sr]k_live_[A-Za-z0-9]{16,}\b/g, '[REDACTED:stripe-key]'],
  // Connection strings with embedded credentials (postgres://user:pass@host, redis://:pass@host, etc.)
  [
    /\b(postgres(?:ql)?|mysql|mariadb|mongodb(?:\+srv)?|rediss?|amqps?|mssql|clickhouse|cockroachdb|https?|s?ftp):\/\/([^\s/@:'"`<>]{0,128}):([^\s/@'"`<>]{1,256})@/gi,
    '$1://$2:[REDACTED:password]@',
  ],
  // Authorization / Proxy-Authorization headers with Bearer, Token, or Basic credentials
  [
    /\b((?:proxy-)?authorization["']?[ \t]{0,4}[:=][ \t]{0,4}["']?[ \t]{0,4})(bearer|token|basic)([ \t]{1,4})([A-Za-z0-9._~+/=-]{16,})/gi,
    '$1$2$3[REDACTED:bearer-token]',
  ],
  // Standalone long Bearer tokens (24+ token chars)
  [/\b(Bearer[ \t]{1,4})([A-Za-z0-9._~+/=-]{24,})/g, '$1[REDACTED:bearer-token]'],
];

export function redactSecrets(text: string): string {
  try {
    if (typeof text !== 'string') {
      return '';
    }
    if (text.length === 0) {
      return '';
    }

    let truncated = false;
    let out = text;
    if (out.length > MAX_REDACT_INPUT_CHARS) {
      out = out.slice(0, MAX_REDACT_INPUT_CHARS);
      truncated = true;
    }

    out = redactPemPrivateKeys(out);
    for (const [re, repl] of SECRET_PATTERNS) {
      out = out.replace(re, repl);
    }

    if (truncated) {
      out += '\n[REDACTED:truncated-oversized-input]';
    }
    return out;
  } catch {
    return '[REDACTED:error]';
  }
}
