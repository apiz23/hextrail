/**
 * Strict parser and validator for `t3pair://v1` pairing URIs and SPKI fingerprints.
 * Matches `@hextrail/crypto` contract in docs/agent-monitor-phase2-contract.md.
 */

export interface PairingPayload {
  tsUrl: string;
  lanUrl?: string;
  spkiFp: string;
  pairToken: string;
}

export const SPKI_FINGERPRINT_REGEX = /^sha256:[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/;
const PAIR_TOKEN_REGEX = /^[A-Za-z0-9_-]{32,256}$/;

/**
 * Returns true iff `value` strictly matches canonical `sha256:<base64url(32 bytes)>`.
 */
export function isValidSpkiFingerprint(value: unknown): value is string {
  return typeof value === 'string' && SPKI_FINGERPRINT_REGEX.test(value);
}

/**
 * Constant-time comparison of two canonical `sha256:<base64url>` SPKI fingerprints.
 * Returns `false` (never throws) if either value is malformed or they differ.
 */
export function compareSpkiFingerprint(actual: string, expected: string): boolean {
  if (!isValidSpkiFingerprint(actual) || !isValidSpkiFingerprint(expected)) {
    return false;
  }
  if (actual.length !== expected.length) {
    return false;
  }
  let diff = 0;
  for (let i = 0; i < actual.length; i += 1) {
    diff |= actual.charCodeAt(i) ^ expected.charCodeAt(i);
  }
  return diff === 0;
}

function assertHttpsUrl(value: string, field: string): void {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error(`Invalid pairing URI: "${field}" is not a valid URL`);
  }
  if (parsed.protocol !== 'https:') {
    throw new Error(`Invalid pairing URI: "${field}" must use https:`);
  }
  if (!parsed.hostname) {
    throw new Error(`Invalid pairing URI: "${field}" is missing a hostname`);
  }
  if (parsed.username !== '' || parsed.password !== '') {
    throw new Error(`Invalid pairing URI: "${field}" must not include credentials`);
  }
}

/**
 * Parse and strictly validate `t3pair://v1?ts=<https>&lan=<optional https>&fp=sha256:<base64url>&tok=<token>`.
 * Throws `Error` on any invalid scheme, host, path, non-https URL, malformed fingerprint, or bad token.
 */
export function parsePairingUri(uri: string): PairingPayload {
  if (typeof uri !== 'string' || uri.length === 0) {
    throw new Error('Invalid pairing URI: empty input');
  }
  if (uri !== uri.trim()) {
    throw new Error('Invalid pairing URI: unexpected leading or trailing whitespace');
  }

  let parsed: URL;
  try {
    parsed = new URL(uri);
  } catch {
    throw new Error('Invalid pairing URI: malformed URL');
  }

  if (parsed.protocol !== 't3pair:') {
    throw new Error('Invalid pairing URI: scheme must be t3pair:');
  }
  if (parsed.host !== 'v1') {
    throw new Error('Invalid pairing URI: host must be v1');
  }
  if (parsed.pathname !== '' && parsed.pathname !== '/') {
    throw new Error('Invalid pairing URI: unexpected path');
  }
  if (parsed.hash !== '') {
    throw new Error('Invalid pairing URI: unexpected fragment');
  }

  const tsUrl = parsed.searchParams.get('ts');
  if (!tsUrl) {
    throw new Error('Invalid pairing URI: missing "ts" endpoint');
  }
  assertHttpsUrl(tsUrl, 'ts');

  const hasLan = parsed.searchParams.has('lan');
  const lanUrl = parsed.searchParams.get('lan');
  if (hasLan) {
    if (!lanUrl) {
      throw new Error('Invalid pairing URI: empty "lan" endpoint');
    }
    assertHttpsUrl(lanUrl, 'lan');
  }

  const fp = parsed.searchParams.get('fp');
  if (!fp || !isValidSpkiFingerprint(fp)) {
    throw new Error('Invalid pairing URI: malformed "fp" SPKI fingerprint');
  }

  const tok = parsed.searchParams.get('tok');
  if (!tok || !PAIR_TOKEN_REGEX.test(tok)) {
    throw new Error('Invalid pairing URI: missing or invalid "tok"');
  }

  const result: PairingPayload = {
    tsUrl,
    spkiFp: fp,
    pairToken: tok,
  };
  if (hasLan && lanUrl) {
    result.lanUrl = lanUrl;
  }
  return result;
}

/**
 * Alias matching `@hextrail/crypto` naming.
 */
export const parsePairingPayload = parsePairingUri;

/**
 * Encode a validated pairing payload into a canonical `t3pair://v1?...` URI.
 */
export function encodePairingUri(payload: PairingPayload): string {
  assertHttpsUrl(payload.tsUrl, 'ts');
  if (payload.lanUrl !== undefined) {
    assertHttpsUrl(payload.lanUrl, 'lan');
  }
  if (!isValidSpkiFingerprint(payload.spkiFp)) {
    throw new Error('Invalid pairing payload: malformed SPKI fingerprint');
  }
  if (!PAIR_TOKEN_REGEX.test(payload.pairToken)) {
    throw new Error('Invalid pairing payload: invalid pairToken');
  }

  const params = new URLSearchParams();
  params.set('ts', payload.tsUrl);
  if (payload.lanUrl !== undefined) {
    params.set('lan', payload.lanUrl);
  }
  params.set('fp', payload.spkiFp);
  params.set('tok', payload.pairToken);
  return `t3pair://v1?${params.toString()}`;
}
