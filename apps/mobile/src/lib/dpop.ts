/**
 * Device ECDSA P-256 keypair + DPoP-style request signing and verification.
 *
 * Pure TypeScript + `@noble/curves` (no `node:crypto` dependency so it runs
 * identically in React Native Hermes and Vitest/Node).
 *
 * Interoperates byte-for-byte with `@hextrail/crypto` as specified in
 * docs/agent-monitor-phase2-contract.md.
 */

import type { DevicePublicKey } from '@hextrail/protocol';
import { p256 } from '@noble/curves/nist.js';
import { bytesToHex, randomBytes } from '@noble/curves/utils.js';

export interface DevicePrivateKeyJwk extends DevicePublicKey {
  d: string;
}

export interface DeviceKeyPair {
  publicKey: DevicePublicKey;
  privateKeyJwk: DevicePrivateKeyJwk;
  privateKeyBytes: Uint8Array;
}

export interface CanonicalRequestInput {
  method: string;
  path: string;
  timestampMs: number;
  nonce: string;
  body?: string | Uint8Array;
}

export interface DpopHeaderParts {
  version: 'v1';
  deviceId: string;
  timestampMs: number;
  nonce: string;
  signature: string;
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
/* Device P-256 keypair                                                */
/* ------------------------------------------------------------------ */

export function generateDeviceKeyPair(): DeviceKeyPair {
  const { secretKey } = p256.keygen();
  return keyPairFromPrivateKeyBytes(secretKey);
}

export function keyPairFromPrivateKeyBytes(secretKey: Uint8Array): DeviceKeyPair {
  if (secretKey.length !== 32) {
    throw new Error('P-256 private key must be 32 bytes');
  }
  const uncompressed = p256.getPublicKey(secretKey, false);
  if (uncompressed.length !== 65 || uncompressed[0] !== 0x04) {
    throw new Error('Unexpected P-256 uncompressed public key format');
  }
  const x = bytesToBase64Url(uncompressed.subarray(1, 33));
  const y = bytesToBase64Url(uncompressed.subarray(33, 65));
  const d = bytesToBase64Url(secretKey);

  const publicKey: DevicePublicKey = { kty: 'EC', crv: 'P-256', x, y };
  const privateKeyJwk: DevicePrivateKeyJwk = { kty: 'EC', crv: 'P-256', x, y, d };
  return {
    publicKey,
    privateKeyJwk,
    privateKeyBytes: new Uint8Array(secretKey),
  };
}

export function keyPairFromPrivateKeyJwk(jwk: DevicePrivateKeyJwk): DeviceKeyPair {
  if (jwk.kty !== 'EC' || jwk.crv !== 'P-256' || typeof jwk.d !== 'string') {
    throw new Error('Invalid P-256 private JWK');
  }
  const secretKey = base64UrlToBytes(jwk.d);
  return keyPairFromPrivateKeyBytes(secretKey);
}

export function publicKeyJwkToUncompressedBytes(pub: DevicePublicKey): Uint8Array {
  if (pub.kty !== 'EC' || pub.crv !== 'P-256') {
    throw new Error('Unsupported public key type (expected EC P-256)');
  }
  const xBytes = base64UrlToBytes(pub.x);
  const yBytes = base64UrlToBytes(pub.y);
  if (xBytes.length !== 32 || yBytes.length !== 32) {
    throw new Error('Invalid P-256 coordinate length');
  }
  const uncompressed = new Uint8Array(65);
  uncompressed[0] = 0x04;
  uncompressed.set(xBytes, 1);
  uncompressed.set(yBytes, 33);
  return uncompressed;
}

/* ------------------------------------------------------------------ */
/* Canonical request + DPoP ECDSA P-256 signing                        */
/* ------------------------------------------------------------------ */

function bodyToBytes(body?: string | Uint8Array): Uint8Array {
  if (body === undefined) {
    return new Uint8Array(0);
  }
  if (typeof body === 'string') {
    return textEncoder.encode(body);
  }
  return body;
}

/**
 * Exact 5-line canonical request string joined by `\n` (no trailing newline):
 *
 * ```
 * <METHOD uppercase>
 * <path>
 * <timestampMs decimal>
 * <nonce>
 * <sha256 hex of body bytes>
 * ```
 */
export function canonicalRequestString(input: CanonicalRequestInput): string {
  const method = input.method.toUpperCase();
  const timestamp = String(input.timestampMs);
  const bodyHash = sha256Hex(bodyToBytes(input.body));
  return `${method}\n${input.path}\n${timestamp}\n${input.nonce}\n${bodyHash}`;
}

function extractSecretKeyBytes(key: Uint8Array | DevicePrivateKeyJwk): Uint8Array {
  if (key instanceof Uint8Array) {
    if (key.length !== 32) {
      throw new Error('P-256 private key must be 32 bytes');
    }
    return key;
  }
  if (key.kty !== 'EC' || key.crv !== 'P-256' || typeof key.d !== 'string') {
    throw new Error('Invalid P-256 private JWK');
  }
  const bytes = base64UrlToBytes(key.d);
  if (bytes.length !== 32) {
    throw new Error('Invalid P-256 private JWK scalar length');
  }
  return bytes;
}

/**
 * Sign canonical request bytes with ECDSA P-256 SHA-256.
 * Returns raw 64-byte IEEE P1363 `r||s` encoded as base64url without padding.
 */
export function signRequest(
  input: CanonicalRequestInput & { privateKey: Uint8Array | DevicePrivateKeyJwk },
): string {
  const canonical = canonicalRequestString(input);
  const msgBytes = textEncoder.encode(canonical);
  const secretKey = extractSecretKeyBytes(input.privateKey);
  const sig = p256.sign(msgBytes, secretKey, { prehash: true, lowS: true });
  return bytesToBase64Url(sig);
}

/**
 * Verify a raw 64-byte base64url ECDSA P-256 SHA-256 signature over the canonical
 * request bytes. Returns `false` (never throws) on any malformed input or mismatch.
 */
export function verifyRequestSignature(
  input: CanonicalRequestInput & { signature: string; publicKey: DevicePublicKey },
): boolean {
  try {
    const canonical = canonicalRequestString(input);
    const msgBytes = textEncoder.encode(canonical);
    const sigBytes = base64UrlToBytes(input.signature);
    if (sigBytes.length !== 64) {
      return false;
    }
    const pubBytes = publicKeyJwkToUncompressedBytes(input.publicKey);
    return p256.verify(sigBytes, msgBytes, pubBytes, { prehash: true, lowS: false });
  } catch {
    return false;
  }
}

/* ------------------------------------------------------------------ */
/* DPoP header formatting / parsing                                    */
/* ------------------------------------------------------------------ */

export function generateNonce(byteLength = 16): string {
  return bytesToBase64Url(randomBytes(byteLength));
}

/**
 * Formats `v1.<deviceId>.<timestampMs>.<nonce>.<signature>`.
 */
export function buildDpopHeader(input: {
  deviceId: string;
  timestampMs: number;
  nonce: string;
  signature: string;
}): string {
  return `v1.${input.deviceId}.${input.timestampMs}.${input.nonce}.${input.signature}`;
}

export function parseDpopHeader(header: string): DpopHeaderParts | null {
  if (typeof header !== 'string') {
    return null;
  }
  const parts = header.split('.');
  if (parts.length !== 5) {
    return null;
  }
  const [version, deviceId, timestampPart, nonce, signature] = parts;
  if (version !== 'v1' || !deviceId || !timestampPart || !nonce || !signature) {
    return null;
  }
  const timestampMs = Number(timestampPart);
  if (!Number.isSafeInteger(timestampMs) || timestampMs < 0) {
    return null;
  }
  return { version: 'v1', deviceId, timestampMs, nonce, signature };
}

export function createDpopHeader(input: {
  deviceId: string;
  method: string;
  path: string;
  body?: string | Uint8Array;
  privateKey: Uint8Array | DevicePrivateKeyJwk;
  timestampMs?: number;
  nonce?: string;
}): string {
  const timestampMs = input.timestampMs ?? Date.now();
  const nonce = input.nonce ?? generateNonce();
  const signature = signRequest({
    method: input.method,
    path: input.path,
    timestampMs,
    nonce,
    body: input.body,
    privateKey: input.privateKey,
  });
  return buildDpopHeader({
    deviceId: input.deviceId,
    timestampMs,
    nonce,
    signature,
  });
}
