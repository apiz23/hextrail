/**
 * @hextrail/crypto — pinned Phase 2 contract API.
 * See docs/agent-monitor-phase2-contract.md.
 *
 * Skeleton ships working minimal implementations so apps/daemon is unblocked.
 * Agent A: harden internals, add edge-case handling and tests, keep these names.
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

/* ---------- Pairing tokens & SAS ---------- */

export interface PairTokenRecord {
  token: string;
  tokenHash: string;
}

export function hashPairToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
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

const FP_RE = /^sha256:[A-Za-z0-9_-]{43}$/;
const TOKEN_RE = /^[A-Za-z0-9_-]{32,256}$/;

function requireHttpsUrl(value: string, field: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`Invalid ${field}: not a URL`);
  }
  if (url.protocol !== 'https:') throw new Error(`Invalid ${field}: https required`);
  if (url.username || url.password) throw new Error(`Invalid ${field}: userinfo forbidden`);
  return value.replace(/\/$/, '');
}

export function buildPairingQrUrl(input: PairingQrInput): string {
  const ts = requireHttpsUrl(input.tailscaleUrl, 'tailscaleUrl');
  if (!FP_RE.test(input.spkiFingerprint)) throw new Error('Invalid spkiFingerprint');
  if (!TOKEN_RE.test(input.pairToken)) throw new Error('Invalid pairToken');
  const params = new URLSearchParams();
  params.set('ts', ts);
  if (input.lanUrl) params.set('lan', requireHttpsUrl(input.lanUrl, 'lanUrl'));
  params.set('fp', input.spkiFingerprint);
  params.set('tok', input.pairToken);
  return `t3pair://v1?${params.toString()}`;
}

export function parsePairingQrUrl(qr: string): PairingQrPayload {
  let url: URL;
  try {
    url = new URL(qr);
  } catch {
    throw new Error('Invalid pairing QR: not a URL');
  }
  if (url.protocol !== 't3pair:' || url.hostname !== 'v1') {
    throw new Error('Invalid pairing QR: unsupported scheme or version');
  }
  const ts = url.searchParams.get('ts');
  const lan = url.searchParams.get('lan');
  const fp = url.searchParams.get('fp');
  const tok = url.searchParams.get('tok');
  if (!ts) throw new Error('Invalid pairing QR: missing ts');
  if (!fp || !FP_RE.test(fp)) throw new Error('Invalid pairing QR: bad fp');
  if (!tok || !TOKEN_RE.test(tok)) throw new Error('Invalid pairing QR: bad tok');
  return {
    ts: requireHttpsUrl(ts, 'ts'),
    lan: lan ? requireHttpsUrl(lan, 'lan') : null,
    fp,
    tok,
  };
}

/* ---------- SPKI pinning ---------- */

export function computeSpkiFingerprint(certPem: string | Buffer): string {
  const cert = new X509Certificate(certPem);
  const der = cert.publicKey.export({ type: 'spki', format: 'der' });
  return `sha256:${createHash('sha256').update(der).digest('base64url')}`;
}

export function verifySpkiFingerprint(certPem: string | Buffer, expected: string): boolean {
  try {
    const actual = Buffer.from(computeSpkiFingerprint(certPem));
    const wanted = Buffer.from(expected);
    return actual.length === wanted.length && timingSafeEqual(actual, wanted);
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
  const parsed: unknown = typeof input === 'string' ? JSON.parse(input) : input;
  if (!parsed || typeof parsed !== 'object') throw new Error('Invalid public JWK');
  const jwk = parsed as Record<string, unknown>;
  if (jwk.kty !== 'OKP' || jwk.crv !== 'Ed25519') throw new Error('Only Ed25519 OKP keys allowed');
  if (typeof jwk.x !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(jwk.x)) {
    throw new Error('Invalid Ed25519 public key x');
  }
  return { kty: 'OKP', crv: 'Ed25519', x: jwk.x };
}

export function importPublicJwk(jwk: string | JsonWebKey): KeyObject {
  const normalized = normalizePublicJwk(jwk);
  return createPublicKey({ key: normalized as unknown as JsonWebKey, format: 'jwk' });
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
  return Buffer.from(JSON.stringify(value)).toString('base64url');
}

function accessTokenHash(accessToken: string): string {
  return createHash('sha256').update(accessToken).digest('base64url');
}

export function signDpopProof(input: DpopProofInput): string {
  const publicJwk = normalizePublicJwk(input.publicJwk);
  const header = { typ: 'dpop+jwt', alg: 'EdDSA', jwk: publicJwk };
  const payload = {
    jti: input.jti ?? randomUUID(),
    htm: input.htm.toUpperCase(),
    htu: input.htu,
    iat: input.iat ?? Date.now(),
    ath: accessTokenHash(input.accessToken),
  };
  const signingInput = `${b64urlJson(header)}.${b64urlJson(payload)}`;
  const privateKey = createPrivateKey({
    key: input.privateJwk as unknown as JsonWebKey,
    format: 'jwk',
  });
  const signature = sign(null, Buffer.from(signingInput), privateKey).toString('base64url');
  return `${signingInput}.${signature}`;
}

export function createDpopReplayCache(nowFn: () => number = Date.now): DpopReplayCache {
  const seen = new Map<string, number>();
  return {
    checkAndRemember(jti: string, expiresAt: number): boolean {
      const now = nowFn();
      for (const [key, exp] of seen) {
        if (exp <= now) seen.delete(key);
      }
      if (seen.has(jti)) return false;
      seen.set(jti, expiresAt);
      if (seen.size > 10_000) {
        const oldest = seen.keys().next().value;
        if (oldest !== undefined) seen.delete(oldest);
      }
      return true;
    },
  };
}

export function verifyDpopProof(input: DpopVerifyInput): DpopVerifyResult {
  try {
    const parts = input.proof.split('.');
    if (parts.length !== 3) return { ok: false, reason: 'malformed' };
    const [headerB64, payloadB64, sigB64] = parts as [string, string, string];
    const header = JSON.parse(Buffer.from(headerB64, 'base64url').toString('utf8')) as Record<
      string,
      unknown
    >;
    const payload = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8')) as Record<
      string,
      unknown
    >;
    if (header.typ !== 'dpop+jwt' || header.alg !== 'EdDSA') {
      return { ok: false, reason: 'bad_header' };
    }
    const headerJwk = normalizePublicJwk(header.jwk as JsonWebKey);
    const storedJwk = normalizePublicJwk(input.publicJwk);
    const headerKey = importPublicJwk(headerJwk);
    const storedKey = importPublicJwk(storedJwk);
    const headerDer = headerKey.export({ type: 'spki', format: 'der' });
    const storedDer = storedKey.export({ type: 'spki', format: 'der' });
    if (!Buffer.from(headerDer).equals(Buffer.from(storedDer))) {
      return { ok: false, reason: 'key_mismatch' };
    }
    const signature = Buffer.from(sigB64, 'base64url');
    const valid = verify(
      null,
      Buffer.from(`${headerB64}.${payloadB64}`),
      storedKey,
      signature,
    );
    if (!valid) return { ok: false, reason: 'bad_signature' };

    if (typeof payload.htm !== 'string' || payload.htm.toUpperCase() !== input.htm.toUpperCase()) {
      return { ok: false, reason: 'htm_mismatch' };
    }
    if (payload.htu !== input.htu) return { ok: false, reason: 'htu_mismatch' };
    if (payload.ath !== accessTokenHash(input.accessToken)) {
      return { ok: false, reason: 'ath_mismatch' };
    }
    if (typeof payload.iat !== 'number' || !Number.isFinite(payload.iat)) {
      return { ok: false, reason: 'bad_iat' };
    }
    if (typeof payload.jti !== 'string' || payload.jti.length < 8) {
      return { ok: false, reason: 'bad_jti' };
    }
    const now = input.now ?? Date.now();
    const maxSkew = input.maxSkewMs ?? 60_000;
    if (Math.abs(now - payload.iat) > maxSkew) return { ok: false, reason: 'expired' };
    if (input.replayCache && !input.replayCache.checkAndRemember(payload.jti, payload.iat + maxSkew)) {
      return { ok: false, reason: 'replay' };
    }
    return { ok: true, jti: payload.jti, iat: payload.iat };
  } catch {
    return { ok: false, reason: 'malformed' };
  }
}
