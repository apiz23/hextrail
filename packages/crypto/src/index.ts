/**
 * @hextrail/crypto — pinned Phase 2 contract API.
 * See docs/agent-monitor-phase2-contract.md.
 */
import {
  createHash,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  randomBytes,
  randomInt,
  randomUUID,
  sign,
  timingSafeEqual,
  verify,
  X509Certificate,
  type JsonWebKey,
  type KeyObject,
} from 'node:crypto';

/* ---------- Limits & shared validation helpers ---------- */

const MAX_QR_URL_LENGTH = 2048;
const MAX_ENDPOINT_URL_LENGTH = 512;
const MAX_CERT_BYTES = 64 * 1024;
const MAX_JWK_JSON_LENGTH = 4096;
const MAX_DPOP_PROOF_LENGTH = 4096;
const MAX_DPOP_SEGMENT_BYTES = 2048;
const MAX_JTI_LENGTH = 256;
const MIN_JTI_LENGTH = 8;
const DEFAULT_MAX_SKEW_MS = 60_000;
const DEFAULT_REPLAY_CACHE_MAX_ENTRIES = 10_000;

const CONTROL_OR_SPACE_RE = /[\u0000-\u001f\u007f\s]/;
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;
const B64URL_RE = /^[A-Za-z0-9_-]+$/;
const TOKEN_RE = /^[A-Za-z0-9_-]{32,256}$/;
const HTTP_METHOD_RE = /^[A-Za-z]{1,16}$/;
const HTTPS_ORIGIN_RAW_RE = /^https:\/\/[^/?#@\\\s\u0000-\u001f\u007f]+(?:\/)?$/;
const FORBIDDEN_PROTO_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const ALLOWED_QR_PARAMS = new Set(['ts', 'lan', 'fp', 'tok']);

function decodeCanonicalBase64Url(input: string, expectedBytes?: number): Buffer | null {
  if (typeof input !== 'string' || input.length === 0 || !B64URL_RE.test(input)) {
    return null;
  }
  if (input.length % 4 === 1) {
    return null;
  }
  const buf = Buffer.from(input, 'base64url');
  if (expectedBytes !== undefined && buf.length !== expectedBytes) {
    return null;
  }
  if (buf.toString('base64url') !== input) {
    return null;
  }
  return buf;
}

function isCanonicalSpkiFingerprint(value: unknown): value is string {
  if (typeof value !== 'string' || !value.startsWith('sha256:')) {
    return false;
  }
  const digestPart = value.slice('sha256:'.length);
  return digestPart.length === 43 && decodeCanonicalBase64Url(digestPart, 32) !== null;
}

function timingSafeStringEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) {
    return false;
  }
  return timingSafeEqual(bufA, bufB);
}

function hasForbiddenProtoKey(obj: Record<string, unknown>): boolean {
  for (const key of Object.keys(obj)) {
    if (FORBIDDEN_PROTO_KEYS.has(key)) {
      return true;
    }
  }
  return false;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const proto: unknown = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) {
    return false;
  }
  return !hasForbiddenProtoKey(value as Record<string, unknown>);
}

function parseJsonObjectSafe(raw: string, errorMessage: string): Record<string, unknown> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error(errorMessage);
  }
  if (!isPlainRecord(parsed)) {
    throw new Error(errorMessage);
  }
  return parsed;
}

function requireSafeHtu(htu: string): string {
  if (
    typeof htu !== 'string' ||
    htu.length === 0 ||
    htu.length > MAX_ENDPOINT_URL_LENGTH ||
    !htu.startsWith('/') ||
    htu.includes('?') ||
    htu.includes('#') ||
    htu.includes('\\') ||
    CONTROL_OR_SPACE_RE.test(htu)
  ) {
    throw new Error('Invalid htu: pathname starting with "/" required');
  }
  return htu;
}

/* ---------- Pairing tokens & SAS ---------- */

export interface PairTokenRecord {
  token: string;
  tokenHash: string;
}

export function hashPairToken(token: string): string {
  if (typeof token !== 'string') {
    throw new TypeError('Invalid pair token: expected string');
  }
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

export function generatePairToken(): PairTokenRecord {
  const token = randomBytes(32).toString('base64url');
  return { token, tokenHash: hashPairToken(token) };
}

export function generateSasCode(): string {
  return randomInt(0, 10_000).toString().padStart(4, '0');
}

/* ---------- QR payload ---------- */

export interface PairingQrInput {
  tailscaleUrl: string;
  lanUrl?: string;
  spkiFingerprint: string;
  pairToken: string;
}

export interface PairingQrPayload {
  ts: string;
  lan: string | null;
  fp: string;
  tok: string;
}

function requireHttpsUrl(value: string, field: string): string {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.length > MAX_ENDPOINT_URL_LENGTH ||
    CONTROL_OR_SPACE_RE.test(value)
  ) {
    throw new Error(`Invalid ${field}: malformed URL`);
  }
  if (!HTTPS_ORIGIN_RAW_RE.test(value)) {
    // Distinguish specific failure reasons without echoing input
    if (!value.startsWith('https://')) {
      throw new Error(`Invalid ${field}: https required`);
    }
    if (value.includes('@')) {
      throw new Error(`Invalid ${field}: userinfo forbidden`);
    }
    throw new Error(`Invalid ${field}: origin-only https URL required`);
  }
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`Invalid ${field}: not a URL`);
  }
  if (url.protocol !== 'https:') {
    throw new Error(`Invalid ${field}: https required`);
  }
  if (url.username || url.password) {
    throw new Error(`Invalid ${field}: userinfo forbidden`);
  }
  if (
    url.hostname.length === 0 ||
    url.hostname === '0.0.0.0' ||
    url.hostname === '[::]' ||
    url.hostname === '::'
  ) {
    throw new Error(`Invalid ${field}: invalid host`);
  }
  if (url.pathname !== '/' || url.search !== '' || url.hash !== '') {
    throw new Error(`Invalid ${field}: origin-only https URL required`);
  }
  return value.replace(/\/$/, '');
}

export function buildPairingQrUrl(input: PairingQrInput): string {
  if (!input || typeof input !== 'object') {
    throw new Error('Invalid pairing QR input');
  }
  const ts = requireHttpsUrl(input.tailscaleUrl, 'tailscaleUrl');
  const lan =
    input.lanUrl !== undefined ? requireHttpsUrl(input.lanUrl, 'lanUrl') : undefined;
  if (!isCanonicalSpkiFingerprint(input.spkiFingerprint)) {
    throw new Error('Invalid spkiFingerprint');
  }
  if (typeof input.pairToken !== 'string' || !TOKEN_RE.test(input.pairToken)) {
    throw new Error('Invalid pairToken');
  }
  const params = new URLSearchParams();
  params.set('ts', ts);
  if (lan !== undefined) params.set('lan', lan);
  params.set('fp', input.spkiFingerprint);
  params.set('tok', input.pairToken);
  const result = `t3pair://v1?${params.toString()}`;
  if (result.length > MAX_QR_URL_LENGTH) {
    throw new Error('Pairing QR URL exceeds maximum length');
  }
  return result;
}

export function parsePairingQrUrl(qr: string): PairingQrPayload {
  if (
    typeof qr !== 'string' ||
    qr.length === 0 ||
    qr.length > MAX_QR_URL_LENGTH ||
    CONTROL_OR_SPACE_RE.test(qr) ||
    qr.includes('\\')
  ) {
    throw new Error('Invalid pairing QR: malformed input');
  }
  if (!qr.startsWith('t3pair://v1?')) {
    throw new Error('Invalid pairing QR: unsupported scheme or version');
  }
  let url: URL;
  try {
    url = new URL(qr);
  } catch {
    throw new Error('Invalid pairing QR: not a URL');
  }
  if (
    url.protocol !== 't3pair:' ||
    url.hostname !== 'v1' ||
    url.host !== 'v1' ||
    url.port !== '' ||
    url.username !== '' ||
    url.password !== '' ||
    url.pathname !== '' ||
    url.hash !== ''
  ) {
    throw new Error('Invalid pairing QR: unsupported scheme or version');
  }

  const seenKeys = new Set<string>();
  for (const key of url.searchParams.keys()) {
    if (!ALLOWED_QR_PARAMS.has(key)) {
      throw new Error('Invalid pairing QR: unexpected parameter');
    }
    if (seenKeys.has(key)) {
      throw new Error('Invalid pairing QR: duplicate parameter');
    }
    seenKeys.add(key);
  }

  const ts = url.searchParams.get('ts');
  const hasLan = url.searchParams.has('lan');
  const lan = url.searchParams.get('lan');
  const fp = url.searchParams.get('fp');
  const tok = url.searchParams.get('tok');

  if (!ts) throw new Error('Invalid pairing QR: missing ts');
  if (!fp || !isCanonicalSpkiFingerprint(fp)) throw new Error('Invalid pairing QR: bad fp');
  if (!tok || !TOKEN_RE.test(tok)) throw new Error('Invalid pairing QR: bad tok');

  return {
    ts: requireHttpsUrl(ts, 'ts'),
    lan: hasLan ? requireHttpsUrl(lan ?? '', 'lan') : null,
    fp,
    tok,
  };
}

/* ---------- SPKI pinning ---------- */

export function computeSpkiFingerprint(certPem: string | Buffer): string {
  if (typeof certPem === 'string') {
    if (certPem.length === 0 || Buffer.byteLength(certPem, 'utf8') > MAX_CERT_BYTES) {
      throw new Error('Invalid X.509 certificate');
    }
  } else if (Buffer.isBuffer(certPem)) {
    if (certPem.length === 0 || certPem.length > MAX_CERT_BYTES) {
      throw new Error('Invalid X.509 certificate');
    }
  } else {
    throw new Error('Invalid X.509 certificate');
  }

  let cert: X509Certificate;
  try {
    cert = new X509Certificate(certPem);
  } catch {
    throw new Error('Invalid X.509 certificate');
  }
  const der = cert.publicKey.export({ type: 'spki', format: 'der' });
  return `sha256:${createHash('sha256').update(der).digest('base64url')}`;
}

export function verifySpkiFingerprint(certPem: string | Buffer, expected: string): boolean {
  try {
    if (!isCanonicalSpkiFingerprint(expected)) {
      return false;
    }
    const actual = computeSpkiFingerprint(certPem);
    return timingSafeStringEqual(actual, expected);
  } catch {
    return false;
  }
}

/* ---------- Device keys (Ed25519 / OKP) ---------- */

export interface DeviceKeyPair {
  publicJwk: JsonWebKey;
  privateJwk: JsonWebKey;
}

export function normalizePublicJwk(input: string | JsonWebKey): JsonWebKey {
  let jwk: Record<string, unknown>;
  if (typeof input === 'string') {
    if (input.length === 0 || input.length > MAX_JWK_JSON_LENGTH) {
      throw new Error('Invalid public JWK');
    }
    jwk = parseJsonObjectSafe(input, 'Invalid public JWK');
  } else if (isPlainRecord(input)) {
    jwk = input;
  } else {
    throw new Error('Invalid public JWK');
  }

  if (Object.prototype.hasOwnProperty.call(jwk, 'd') && jwk.d !== undefined) {
    throw new Error('Private key material forbidden in public JWK');
  }
  if (jwk.kty !== 'OKP' || jwk.crv !== 'Ed25519') {
    throw new Error('Only Ed25519 OKP keys allowed');
  }
  if (
    Object.prototype.hasOwnProperty.call(jwk, 'alg') &&
    jwk.alg !== undefined &&
    jwk.alg !== 'EdDSA'
  ) {
    throw new Error('Only EdDSA algorithm allowed');
  }
  if (
    typeof jwk.x !== 'string' ||
    jwk.x.length !== 43 ||
    decodeCanonicalBase64Url(jwk.x, 32) === null
  ) {
    throw new Error('Invalid Ed25519 public key x');
  }

  return { kty: 'OKP', crv: 'Ed25519', x: jwk.x };
}

export function importPublicJwk(jwk: string | JsonWebKey): KeyObject {
  const normalized = normalizePublicJwk(jwk);
  try {
    return createPublicKey({ key: normalized as unknown as JsonWebKey, format: 'jwk' });
  } catch {
    throw new Error('Invalid Ed25519 public key');
  }
}

export function generateDeviceKeyPair(): DeviceKeyPair {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const publicJwk = normalizePublicJwk(publicKey.export({ format: 'jwk' }) as JsonWebKey);
  const privateJwk = privateKey.export({ format: 'jwk' }) as JsonWebKey;
  return { publicJwk, privateJwk };
}

/* ---------- DPoP-style request signing ---------- */

export interface DpopProofInput {
  privateJwk: JsonWebKey;
  publicJwk: JsonWebKey;
  /** HTTP method, e.g. GET / POST */
  htm: string;
  /** Request pathname only, e.g. /ws or /api/summary */
  htu: string;
  /** Raw bearer token being bound to the proof */
  accessToken: string;
  iat?: number;
  jti?: string;
}

export interface DpopVerifyInput {
  proof: string;
  publicJwk: string | JsonWebKey;
  htm: string;
  htu: string;
  accessToken: string;
  now?: number;
  maxSkewMs?: number;
  replayCache?: DpopReplayCache;
}

export type DpopVerifyResult =
  | { ok: true; jti: string; iat: number }
  | { ok: false; reason: string };

export interface DpopReplayCache {
  /** Returns true if jti is fresh (and records it), false if replayed. */
  checkAndRemember(jti: string, expiresAt: number): boolean;
}

function b64urlJson(value: unknown): string {
  return Buffer.from(JSON.stringify(value), 'utf8').toString('base64url');
}

function accessTokenHash(accessToken: string): string {
  return createHash('sha256').update(accessToken, 'utf8').digest('base64url');
}

function importPrivateEd25519Jwk(privateJwk: JsonWebKey): KeyObject {
  if (!isPlainRecord(privateJwk)) {
    throw new Error('Invalid private JWK');
  }
  if (
    privateJwk.kty !== 'OKP' ||
    privateJwk.crv !== 'Ed25519' ||
    typeof privateJwk.d !== 'string' ||
    privateJwk.d.length !== 43 ||
    decodeCanonicalBase64Url(privateJwk.d, 32) === null
  ) {
    throw new Error('Only Ed25519 OKP private keys allowed');
  }
  const cleanKey: JsonWebKey = {
    kty: 'OKP',
    crv: 'Ed25519',
    d: privateJwk.d,
    ...(typeof privateJwk.x === 'string' &&
    privateJwk.x.length === 43 &&
    decodeCanonicalBase64Url(privateJwk.x, 32) !== null
      ? { x: privateJwk.x }
      : {}),
  };
  try {
    return createPrivateKey({ key: cleanKey, format: 'jwk' });
  } catch {
    throw new Error('Invalid Ed25519 private key');
  }
}

export function signDpopProof(input: DpopProofInput): string {
  if (!input || typeof input !== 'object') {
    throw new Error('Invalid DPoP proof input');
  }
  if (typeof input.htm !== 'string' || !HTTP_METHOD_RE.test(input.htm)) {
    throw new Error('Invalid htm');
  }
  const htu = requireSafeHtu(input.htu);
  if (typeof input.accessToken !== 'string' || input.accessToken.length === 0) {
    throw new Error('Invalid accessToken');
  }
  const iat = input.iat ?? Date.now();
  if (typeof iat !== 'number' || !Number.isFinite(iat)) {
    throw new Error('Invalid iat');
  }
  const jti = input.jti ?? randomUUID();
  if (
    typeof jti !== 'string' ||
    jti.length < MIN_JTI_LENGTH ||
    jti.length > MAX_JTI_LENGTH ||
    CONTROL_CHAR_RE.test(jti)
  ) {
    throw new Error('Invalid jti');
  }

  const publicJwk = normalizePublicJwk(input.publicJwk);
  const privateKey = importPrivateEd25519Jwk(input.privateJwk);

  const header = { typ: 'dpop+jwt', alg: 'EdDSA', jwk: publicJwk };
  const payload = {
    jti,
    htm: input.htm.toUpperCase(),
    htu,
    iat,
    ath: accessTokenHash(input.accessToken),
  };
  const signingInput = `${b64urlJson(header)}.${b64urlJson(payload)}`;
  const signature = sign(null, Buffer.from(signingInput, 'ascii'), privateKey).toString(
    'base64url',
  );
  return `${signingInput}.${signature}`;
}

export function createDpopReplayCache(
  nowFn: () => number = Date.now,
  maxEntries: number = DEFAULT_REPLAY_CACHE_MAX_ENTRIES,
): DpopReplayCache {
  const limit =
    Number.isInteger(maxEntries) && maxEntries > 0
      ? maxEntries
      : DEFAULT_REPLAY_CACHE_MAX_ENTRIES;
  const seen = new Map<string, number>();

  return {
    checkAndRemember(jti: string, expiresAt: number): boolean {
      if (
        typeof jti !== 'string' ||
        jti.length === 0 ||
        jti.length > MAX_JTI_LENGTH ||
        typeof expiresAt !== 'number' ||
        !Number.isFinite(expiresAt)
      ) {
        return false;
      }
      const now = nowFn();
      for (const [key, exp] of seen) {
        if (exp <= now) {
          seen.delete(key);
        }
      }
      if (seen.has(jti)) {
        return false;
      }
      if (expiresAt <= now) {
        return true;
      }
      while (seen.size >= limit) {
        const oldest = seen.keys().next().value;
        if (oldest === undefined) break;
        seen.delete(oldest);
      }
      seen.set(jti, expiresAt);
      return true;
    },
  };
}

export function verifyDpopProof(input: DpopVerifyInput): DpopVerifyResult {
  try {
    if (!input || typeof input !== 'object') {
      return { ok: false, reason: 'malformed' };
    }
    if (
      typeof input.proof !== 'string' ||
      input.proof.length === 0 ||
      input.proof.length > MAX_DPOP_PROOF_LENGTH ||
      CONTROL_OR_SPACE_RE.test(input.proof)
    ) {
      return { ok: false, reason: 'malformed' };
    }
    if (typeof input.htm !== 'string' || !HTTP_METHOD_RE.test(input.htm)) {
      return { ok: false, reason: 'htm_mismatch' };
    }
    if (typeof input.htu !== 'string' || input.htu.length === 0) {
      return { ok: false, reason: 'htu_mismatch' };
    }
    if (typeof input.accessToken !== 'string' || input.accessToken.length === 0) {
      return { ok: false, reason: 'ath_mismatch' };
    }

    const parts = input.proof.split('.');
    if (parts.length !== 3) {
      return { ok: false, reason: 'malformed' };
    }
    const [headerB64, payloadB64, sigB64] = parts as [string, string, string];

    const headerBuf = decodeCanonicalBase64Url(headerB64);
    const payloadBuf = decodeCanonicalBase64Url(payloadB64);
    const sigBuf = decodeCanonicalBase64Url(sigB64, 64);
    if (
      headerBuf === null ||
      payloadBuf === null ||
      sigBuf === null ||
      headerBuf.length > MAX_DPOP_SEGMENT_BYTES ||
      payloadBuf.length > MAX_DPOP_SEGMENT_BYTES
    ) {
      return { ok: false, reason: 'malformed' };
    }

    const header = parseJsonObjectSafe(headerBuf.toString('utf8'), 'malformed header');
    const payload = parseJsonObjectSafe(payloadBuf.toString('utf8'), 'malformed payload');

    if (header.typ !== 'dpop+jwt' || header.alg !== 'EdDSA') {
      return { ok: false, reason: 'bad_header' };
    }
    if (!isPlainRecord(header.jwk)) {
      return { ok: false, reason: 'bad_header' };
    }

    let headerJwk: JsonWebKey;
    try {
      headerJwk = normalizePublicJwk(header.jwk as JsonWebKey);
    } catch {
      return { ok: false, reason: 'bad_header' };
    }

    let storedJwk: JsonWebKey;
    try {
      storedJwk = normalizePublicJwk(input.publicJwk);
    } catch {
      return { ok: false, reason: 'bad_public_key' };
    }

    const headerKey = importPublicJwk(headerJwk);
    const storedKey = importPublicJwk(storedJwk);
    const headerDer = Buffer.from(headerKey.export({ type: 'spki', format: 'der' }));
    const storedDer = Buffer.from(storedKey.export({ type: 'spki', format: 'der' }));
    if (headerDer.length !== storedDer.length || !timingSafeEqual(headerDer, storedDer)) {
      return { ok: false, reason: 'key_mismatch' };
    }

    const valid = verify(
      null,
      Buffer.from(`${headerB64}.${payloadB64}`, 'ascii'),
      storedKey,
      sigBuf,
    );
    if (!valid) {
      return { ok: false, reason: 'bad_signature' };
    }

    if (
      typeof payload.htm !== 'string' ||
      !HTTP_METHOD_RE.test(payload.htm) ||
      payload.htm.toUpperCase() !== input.htm.toUpperCase()
    ) {
      return { ok: false, reason: 'htm_mismatch' };
    }
    if (typeof payload.htu !== 'string' || payload.htu !== input.htu) {
      return { ok: false, reason: 'htu_mismatch' };
    }
    if (
      typeof payload.ath !== 'string' ||
      !timingSafeStringEqual(payload.ath, accessTokenHash(input.accessToken))
    ) {
      return { ok: false, reason: 'ath_mismatch' };
    }
    if (typeof payload.iat !== 'number' || !Number.isFinite(payload.iat)) {
      return { ok: false, reason: 'bad_iat' };
    }
    if (
      typeof payload.jti !== 'string' ||
      payload.jti.length < MIN_JTI_LENGTH ||
      payload.jti.length > MAX_JTI_LENGTH ||
      CONTROL_CHAR_RE.test(payload.jti)
    ) {
      return { ok: false, reason: 'bad_jti' };
    }

    const now = input.now ?? Date.now();
    const maxSkew = input.maxSkewMs ?? DEFAULT_MAX_SKEW_MS;
    if (!Number.isFinite(now) || !Number.isFinite(maxSkew) || maxSkew < 0) {
      return { ok: false, reason: 'bad_iat' };
    }
    if (Math.abs(now - payload.iat) > maxSkew) {
      return { ok: false, reason: 'expired' };
    }
    if (
      input.replayCache &&
      !input.replayCache.checkAndRemember(payload.jti, payload.iat + maxSkew + 1)
    ) {
      return { ok: false, reason: 'replay' };
    }
    return { ok: true, jti: payload.jti, iat: payload.iat };
  } catch {
    return { ok: false, reason: 'malformed' };
  }
}
