/**
 * Device Ed25519 keypair + DPoP-style compact JWS signing and verification.
 *
 * Pure TypeScript + `@noble/curves` (no `node:crypto` dependency so it runs
 * identically in React Native Hermes and Vitest/Node).
 *
 * Interoperates byte-for-byte with `@hextrail/crypto` (`dpop+jwt` / `EdDSA`).
 */

import type { Ed25519PublicJwk } from '@hextrail/protocol';
import { ed25519 } from '@noble/curves/ed25519.js';
import { bytesToHex, randomBytes } from '@noble/curves/utils.js';

export interface DevicePrivateKeyJwk extends Ed25519PublicJwk {
  d: string;
}

export interface DeviceKeyPair {
  publicKey: Ed25519PublicJwk;
  privateKeyJwk: DevicePrivateKeyJwk;
  privateKeyBytes: Uint8Array;
}

export interface DpopProofHeader {
  typ: 'dpop+jwt';
  alg: 'EdDSA';
  jwk: Ed25519PublicJwk;
}

export interface DpopProofPayload {
  jti: string;
  htm: string;
  htu: string;
  iat: number;
  ath: string;
}

export interface ParsedDpopProof {
  header: DpopProofHeader;
  payload: DpopProofPayload;
  signingInput: string;
  signature: string;
}

export interface DpopReplayCache {
  checkAndRemember(jti: string, expiresAt: number): boolean;
}

/* ------------------------------------------------------------------ */
/* Pure-TS SHA-256 (FIPS 180-4)                                        */
/* ------------------------------------------------------------------ */

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function rotr32(value: number, bits: number): number {
  return (value >>> bits) | (value << (32 - bits));
}

export function sha256Bytes(input: Uint8Array): Uint8Array {
  const bitLenHi = Math.floor((input.length * 8) / 0x100000000);
  const bitLenLo = (input.length * 8) >>> 0;

  const paddedLen = Math.ceil((input.length + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLen);
  padded.set(input);
  padded[input.length] = 0x80;

  const view = new DataView(padded.buffer);
  view.setUint32(paddedLen - 8, bitLenHi, false);
  view.setUint32(paddedLen - 4, bitLenLo, false);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;

  const w = new Uint32Array(64);

  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i += 1) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i += 1) {
      const w15 = w[i - 15]!;
      const w2 = w[i - 2]!;
      const s0 = rotr32(w15, 7) ^ rotr32(w15, 18) ^ (w15 >>> 3);
      const s1 = rotr32(w2, 17) ^ rotr32(w2, 19) ^ (w2 >>> 10);
      w[i] = (w[i - 16]! + s0 + w[i - 7]! + s1) >>> 0;
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;

    for (let i = 0; i < 64; i += 1) {
      const S1 = rotr32(e, 6) ^ rotr32(e, 11) ^ rotr32(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + SHA256_K[i]! + w[i]!) >>> 0;
      const S0 = rotr32(a, 2) ^ rotr32(a, 13) ^ rotr32(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  const out = new Uint8Array(32);
  const outView = new DataView(out.buffer);
  outView.setUint32(0, h0, false);
  outView.setUint32(4, h1, false);
  outView.setUint32(8, h2, false);
  outView.setUint32(12, h3, false);
  outView.setUint32(16, h4, false);
  outView.setUint32(20, h5, false);
  outView.setUint32(24, h6, false);
  outView.setUint32(28, h7, false);
  return out;
}

const textEncoder = new TextEncoder();

export function sha256Hex(input: string | Uint8Array): string {
  const bytes = typeof input === 'string' ? textEncoder.encode(input) : input;
  return bytesToHex(sha256Bytes(bytes));
}

/* ------------------------------------------------------------------ */
/* Base64url (RFC 4648 §5, no padding)                                 */
/* ------------------------------------------------------------------ */

const B64URL_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
const B64URL_LOOKUP = new Int16Array(128).fill(-1);
for (let i = 0; i < B64URL_ALPHABET.length; i += 1) {
  B64URL_LOOKUP[B64URL_ALPHABET.charCodeAt(i)] = i;
}

export function bytesToBase64Url(bytes: Uint8Array): string {
  let out = '';
  let i = 0;
  for (; i + 2 < bytes.length; i += 3) {
    const n = (bytes[i]! << 16) | (bytes[i + 1]! << 8) | bytes[i + 2]!;
    out +=
      B64URL_ALPHABET[(n >>> 18) & 63]! +
      B64URL_ALPHABET[(n >>> 12) & 63]! +
      B64URL_ALPHABET[(n >>> 6) & 63]! +
      B64URL_ALPHABET[n & 63]!;
  }
  const rem = bytes.length - i;
  if (rem === 1) {
    const n = bytes[i]! << 16;
    out += B64URL_ALPHABET[(n >>> 18) & 63]! + B64URL_ALPHABET[(n >>> 12) & 63]!;
  } else if (rem === 2) {
    const n = (bytes[i]! << 16) | (bytes[i + 1]! << 8);
    out +=
      B64URL_ALPHABET[(n >>> 18) & 63]! +
      B64URL_ALPHABET[(n >>> 12) & 63]! +
      B64URL_ALPHABET[(n >>> 6) & 63]!;
  }
  return out;
}

export function base64UrlToBytes(input: string): Uint8Array {
  if (typeof input !== 'string' || input.length === 0) {
    throw new Error('Invalid base64url string: empty');
  }
  const rem = input.length % 4;
  if (rem === 1) {
    throw new Error('Invalid base64url string: invalid length');
  }

  const outLen = Math.floor((input.length * 3) / 4);
  const out = new Uint8Array(outLen);
  let outOffset = 0;

  let i = 0;
  for (; i + 3 < input.length; i += 4) {
    const c0 = decodeB64UrlChar(input.charCodeAt(i));
    const c1 = decodeB64UrlChar(input.charCodeAt(i + 1));
    const c2 = decodeB64UrlChar(input.charCodeAt(i + 2));
    const c3 = decodeB64UrlChar(input.charCodeAt(i + 3));
    const n = (c0 << 18) | (c1 << 12) | (c2 << 6) | c3;
    out[outOffset++] = (n >>> 16) & 0xff;
    out[outOffset++] = (n >>> 8) & 0xff;
    out[outOffset++] = n & 0xff;
  }

  if (rem === 2) {
    const c0 = decodeB64UrlChar(input.charCodeAt(i));
    const c1 = decodeB64UrlChar(input.charCodeAt(i + 1));
    if ((c1 & 0x0f) !== 0) {
      throw new Error('Invalid base64url string: non-zero trailing bits');
    }
    const n = (c0 << 18) | (c1 << 12);
    out[outOffset++] = (n >>> 16) & 0xff;
  } else if (rem === 3) {
    const c0 = decodeB64UrlChar(input.charCodeAt(i));
    const c1 = decodeB64UrlChar(input.charCodeAt(i + 1));
    const c2 = decodeB64UrlChar(input.charCodeAt(i + 2));
    if ((c2 & 0x03) !== 0) {
      throw new Error('Invalid base64url string: non-zero trailing bits');
    }
    const n = (c0 << 18) | (c1 << 12) | (c2 << 6);
    out[outOffset++] = (n >>> 16) & 0xff;
    out[outOffset++] = (n >>> 8) & 0xff;
  }

  return out;
}

function decodeB64UrlChar(code: number): number {
  const val = code < 128 ? B64URL_LOOKUP[code] : -1;
  if (val === undefined || val < 0) {
    throw new Error('Invalid base64url character');
  }
  return val;
}

/* ------------------------------------------------------------------ */
/* Device Ed25519 keypair                                              */
/* ------------------------------------------------------------------ */

const B64URL_RE = /^[A-Za-z0-9_-]+$/;
const MIN_JTI_LENGTH = 8;
const MAX_JTI_LENGTH = 256;
const DEFAULT_MAX_SKEW_MS = 60_000;

function isValidEd25519PublicJwk(value: unknown): value is Ed25519PublicJwk {
  if (!value || typeof value !== 'object') return false;
  const v = value as Record<string, unknown>;
  if (Object.prototype.hasOwnProperty.call(v, 'd') && v.d !== undefined) return false;
  if (v.kty !== 'OKP' || v.crv !== 'Ed25519' || typeof v.x !== 'string') return false;
  if (v.x.length !== 43 || !B64URL_RE.test(v.x)) return false;
  try {
    return base64UrlToBytes(v.x).length === 32;
  } catch {
    return false;
  }
}

function normalizePublicJwk(jwk: Ed25519PublicJwk): Ed25519PublicJwk {
  if (!isValidEd25519PublicJwk(jwk)) {
    throw new Error('Invalid Ed25519 public JWK');
  }
  return { kty: 'OKP', crv: 'Ed25519', x: jwk.x };
}

export function generateDeviceKeyPair(): DeviceKeyPair {
  const secretKey = randomBytes(32);
  return keyPairFromPrivateKeyBytes(secretKey);
}

export function keyPairFromPrivateKeyBytes(secretKey: Uint8Array): DeviceKeyPair {
  if (secretKey.length !== 32) {
    throw new Error('Ed25519 private key must be 32 bytes');
  }
  const publicKeyBytes = ed25519.getPublicKey(secretKey);
  if (publicKeyBytes.length !== 32) {
    throw new Error('Unexpected Ed25519 public key length');
  }
  const x = bytesToBase64Url(publicKeyBytes);
  const d = bytesToBase64Url(secretKey);
  const publicKey: Ed25519PublicJwk = { kty: 'OKP', crv: 'Ed25519', x };
  const privateKeyJwk: DevicePrivateKeyJwk = { kty: 'OKP', crv: 'Ed25519', x, d };
  return {
    publicKey,
    privateKeyJwk,
    privateKeyBytes: new Uint8Array(secretKey),
  };
}

export function keyPairFromPrivateKeyJwk(jwk: DevicePrivateKeyJwk): DeviceKeyPair {
  if (jwk.kty !== 'OKP' || jwk.crv !== 'Ed25519' || typeof jwk.d !== 'string') {
    throw new Error('Invalid Ed25519 private JWK');
  }
  let secretKey: Uint8Array;
  try {
    secretKey = base64UrlToBytes(jwk.d);
  } catch {
    throw new Error('Invalid Ed25519 private JWK scalar');
  }
  const derived = keyPairFromPrivateKeyBytes(secretKey);
  if (typeof jwk.x !== 'string' || derived.publicKey.x !== jwk.x) {
    throw new Error('Ed25519 private JWK public key mismatch');
  }
  return derived;
}

function extractSecretKeyBytes(key: Uint8Array | DevicePrivateKeyJwk): Uint8Array {
  if (key instanceof Uint8Array) {
    if (key.length !== 32) {
      throw new Error('Ed25519 private key must be 32 bytes');
    }
    return key;
  }
  return keyPairFromPrivateKeyJwk(key).privateKeyBytes;
}

function publicKeyFromPrivateKey(
  key: Uint8Array | DevicePrivateKeyJwk,
): { seed: Uint8Array; publicKey: Ed25519PublicJwk } {
  if (key instanceof Uint8Array) {
    const pair = keyPairFromPrivateKeyBytes(key);
    return { seed: pair.privateKeyBytes, publicKey: pair.publicKey };
  }
  const pair = keyPairFromPrivateKeyJwk(key);
  return { seed: pair.privateKeyBytes, publicKey: pair.publicKey };
}

/* ------------------------------------------------------------------ */
/* DPoP compact JWS (`typ: dpop+jwt`, `alg: EdDSA`)                    */
/* ------------------------------------------------------------------ */

function b64urlJson(value: unknown): string {
  return bytesToBase64Url(textEncoder.encode(JSON.stringify(value)));
}

function accessTokenHash(accessToken: string): string {
  return bytesToBase64Url(sha256Bytes(textEncoder.encode(accessToken)));
}

export function generateNonce(byteLength = 16): string {
  return bytesToBase64Url(randomBytes(byteLength));
}

/**
 * Creates a compact JWS DPoP proof compatible with `@hextrail/crypto` verification.
 * `path` is the request pathname only (no query or fragment), e.g. `/api/stats`.
 */
export function createDpopHeader(input: {
  method: string;
  path: string;
  accessToken: string;
  privateKey: Uint8Array | DevicePrivateKeyJwk;
  timestampMs?: number;
  nonce?: string;
}): string {
  if (typeof input.method !== 'string' || !/^[A-Za-z]{1,16}$/.test(input.method)) {
    throw new Error('Invalid htm');
  }
  if (
    typeof input.path !== 'string' ||
    !input.path.startsWith('/') ||
    input.path.length > 2048 ||
    input.path.includes('?') ||
    input.path.includes('#') ||
    input.path.includes('\\') ||
    /[\u0000-\u001f\u007f\s]/.test(input.path)
  ) {
    throw new Error('Invalid htu: pathname starting with "/" required');
  }
  if (typeof input.accessToken !== 'string' || input.accessToken.length === 0) {
    throw new Error('Invalid accessToken');
  }
  const iat = input.timestampMs ?? Date.now();
  if (typeof iat !== 'number' || !Number.isFinite(iat)) {
    throw new Error('Invalid iat');
  }
  const jti = input.nonce ?? generateNonce();
  if (
    typeof jti !== 'string' ||
    jti.length < MIN_JTI_LENGTH ||
    jti.length > MAX_JTI_LENGTH ||
    /[\u0000-\u001f\u007f]/.test(jti)
  ) {
    throw new Error('Invalid jti');
  }

  const { seed, publicKey } = publicKeyFromPrivateKey(input.privateKey);
  const header: DpopProofHeader = { typ: 'dpop+jwt', alg: 'EdDSA', jwk: publicKey };
  const payload: DpopProofPayload = {
    jti,
    htm: input.method.toUpperCase(),
    htu: input.path,
    iat,
    ath: accessTokenHash(input.accessToken),
  };
  const signingInput = `${b64urlJson(header)}.${b64urlJson(payload)}`;
  const signature = bytesToBase64Url(ed25519.sign(textEncoder.encode(signingInput), seed));
  return `${signingInput}.${signature}`;
}

export function parseDpopProof(proof: string): ParsedDpopProof | null {
  if (typeof proof !== 'string' || proof.length === 0 || proof.length > 8192) return null;
  if (/[\u0000-\u001f\u007f\s]/.test(proof)) return null;
  const parts = proof.split('.');
  if (parts.length !== 3) return null;
  const [headerB64, payloadB64, signature] = parts as [string, string, string];
  if (!headerB64 || !payloadB64 || !signature) return null;
  try {
    const header = JSON.parse(new TextDecoder().decode(base64UrlToBytes(headerB64))) as unknown;
    const payload = JSON.parse(new TextDecoder().decode(base64UrlToBytes(payloadB64))) as unknown;
    if (!header || typeof header !== 'object' || !payload || typeof payload !== 'object') {
      return null;
    }
    const h = header as Record<string, unknown>;
    const p = payload as Record<string, unknown>;
    if (h.typ !== 'dpop+jwt' || h.alg !== 'EdDSA') return null;
    if (!isValidEd25519PublicJwk(h.jwk)) return null;
    if (
      typeof p.jti !== 'string' ||
      p.jti.length < MIN_JTI_LENGTH ||
      p.jti.length > MAX_JTI_LENGTH ||
      typeof p.htm !== 'string' ||
      typeof p.htu !== 'string' ||
      typeof p.iat !== 'number' ||
      !Number.isFinite(p.iat) ||
      typeof p.ath !== 'string'
    ) {
      return null;
    }
    return {
      header: {
        typ: 'dpop+jwt',
        alg: 'EdDSA',
        jwk: { kty: 'OKP', crv: 'Ed25519', x: h.jwk.x },
      },
      payload: {
        jti: p.jti,
        htm: p.htm,
        htu: p.htu,
        iat: p.iat,
        ath: p.ath,
      },
      signingInput: `${headerB64}.${payloadB64}`,
      signature,
    };
  } catch {
    return null;
  }
}

export function verifyDpopProof(input: {
  proof: string;
  publicJwk: Ed25519PublicJwk;
  htm: string;
  htu: string;
  accessToken: string;
  now?: number;
  maxSkewMs?: number;
  replayCache?: DpopReplayCache;
}): boolean {
  try {
    const parsed = parseDpopProof(input.proof);
    if (!parsed) return false;
    const expected = normalizePublicJwk(input.publicJwk);
    if (parsed.header.jwk.x !== expected.x) return false;
    if (parsed.payload.htm !== input.htm.toUpperCase()) return false;
    if (parsed.payload.htu !== input.htu) return false;
    if (parsed.payload.ath !== accessTokenHash(input.accessToken)) return false;
    const now = input.now ?? Date.now();
    const maxSkew = input.maxSkewMs ?? DEFAULT_MAX_SKEW_MS;
    if (!Number.isFinite(now) || Math.abs(now - parsed.payload.iat) > maxSkew) return false;

    const sigBytes = base64UrlToBytes(parsed.signature);
    if (sigBytes.length !== 64) return false;
    const pubBytes = base64UrlToBytes(expected.x);
    if (pubBytes.length !== 32) return false;
    const ok = ed25519.verify(
      sigBytes,
      textEncoder.encode(parsed.signingInput),
      pubBytes,
      { zip215: false },
    );
    if (!ok) return false;
    if (input.replayCache) {
      const expiresAt = parsed.payload.iat + maxSkew;
      if (!input.replayCache.checkAndRemember(parsed.payload.jti, expiresAt)) return false;
    }
    return true;
  } catch {
    return false;
  }
}
