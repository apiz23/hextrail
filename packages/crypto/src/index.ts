/**
 * @hextrail/crypto — pairing tokens, QR payloads, SPKI fingerprint pinning,
 * DPoP-style ECDSA P-256 request signing, and self-signed TLS material.
 *
 * See docs/agent-monitor-phase2-contract.md ("Pinned public API — @hextrail/crypto").
 *
 * Pure Node built-ins only (node:crypto). No external openssl subprocess, so the
 * TLS material generator works cross-platform on Node 22.5+.
 */

import {
  X509Certificate,
  createHash,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  randomBytes,
  randomInt,
  sign,
  timingSafeEqual,
  verify,
} from 'node:crypto';
import type { JsonWebKey } from 'node:crypto';
import type { DevicePublicKey } from '@hextrail/protocol';

/* ------------------------------------------------------------------ */
/* Pairing payload                                                     */
/* ------------------------------------------------------------------ */

export interface PairingPayload {
  tsUrl: string; // https://...
  lanUrl?: string; // https://...
  spkiFp: string; // "sha256:<64 lowercase hex>"
  pairToken: string; // base64url, no padding
}

const SPKI_FP_RE = /^sha256:[0-9a-f]{64}$/;
const BASE64URL_64_BYTES_RE = /^[A-Za-z0-9_-]{86}$/;
const DECIMAL_NON_NEG_INT_RE = /^(?:0|[1-9]\d*)$/;
const ASCII_DNS_RE = /^[\x21-\x7e]+$/;

/** 32 random bytes, base64url without padding. */
export function generatePairToken(): string {
  return randomBytes(32).toString('base64url');
}

/** SHA-256 of the pairing token, hex (lowercase). */
export function hashPairToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

/** 4 decimal digits, zero-padded ("0000"–"9999"). */
export function generateSasCode(): string {
  return String(randomInt(0, 10000)).padStart(4, '0');
}

/** 32 random bytes, base64url without padding (used as the poll secret). */
export function generatePollSecret(): string {
  return randomBytes(32).toString('base64url');
}

function assertHttpsUrl(value: string, field: string): void {
  if (typeof value !== 'string' || value.length === 0) {
    throw new Error(`invalid pairing URI: ${field} is not a valid URL`);
  }
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error(`invalid pairing URI: ${field} is not a valid URL`);
  }
  if (parsed.protocol !== 'https:') {
    throw new Error(`invalid pairing URI: ${field} must be an https: URL`);
  }
  if (!parsed.hostname) {
    throw new Error(`invalid pairing URI: ${field} has no host`);
  }
  if (parsed.username !== '' || parsed.password !== '') {
    throw new Error(`invalid pairing URI: ${field} must not contain credentials`);
  }
}

function assertPairingPayload(payload: PairingPayload): void {
  assertHttpsUrl(payload.tsUrl, 'ts');
  if (payload.lanUrl !== undefined) {
    assertHttpsUrl(payload.lanUrl, 'lan');
  }
  if (typeof payload.spkiFp !== 'string' || !SPKI_FP_RE.test(payload.spkiFp)) {
    throw new Error('invalid pairing URI: bad fingerprint');
  }
  if (
    typeof payload.pairToken !== 'string' ||
    payload.pairToken.length === 0 ||
    /\s/.test(payload.pairToken)
  ) {
    throw new Error('invalid pairing URI: missing tok');
  }
}

/**
 * Encode a pairing payload into the QR URI:
 * `t3pair://v1?ts=<https>&lan=<https>&fp=sha256:<hex>&tok=<token>`.
 * Validates all fields strictly (fail closed).
 */
export function encodePairingPayload(payload: PairingPayload): string {
  assertPairingPayload(payload);
  const params = new URLSearchParams();
  params.set('ts', payload.tsUrl);
  if (payload.lanUrl !== undefined) {
    params.set('lan', payload.lanUrl);
  }
  params.set('fp', payload.spkiFp);
  params.set('tok', payload.pairToken);
  return `t3pair://v1?${params.toString()}`;
}

/**
 * Parse and validate a `t3pair://v1?...` URI. Throws `Error` on any invalid
 * scheme, host, https URL, fingerprint format, or empty token (fail closed).
 */
export function parsePairingPayload(uri: string): PairingPayload {
  if (typeof uri !== 'string' || uri.length === 0) {
    throw new Error('invalid pairing URI: malformed URL');
  }
  let url: URL;
  try {
    url = new URL(uri);
  } catch {
    throw new Error('invalid pairing URI: malformed URL');
  }

  if (url.protocol !== 't3pair:') {
    throw new Error('invalid pairing URI: bad scheme (expected t3pair:)');
  }
  if (url.host !== 'v1') {
    throw new Error('invalid pairing URI: bad host (expected v1)');
  }
  if (url.username !== '' || url.password !== '') {
    throw new Error('invalid pairing URI: unexpected credentials');
  }
  if (url.pathname !== '' && url.pathname !== '/') {
    throw new Error('invalid pairing URI: unexpected path');
  }
  if (url.hash !== '') {
    throw new Error('invalid pairing URI: unexpected fragment');
  }

  for (const key of ['ts', 'lan', 'fp', 'tok'] as const) {
    if (url.searchParams.getAll(key).length > 1) {
      throw new Error(`invalid pairing URI: duplicate parameter ${key}`);
    }
  }

  const tsUrl = url.searchParams.get('ts');
  if (!tsUrl) {
    throw new Error('invalid pairing URI: missing ts');
  }
  assertHttpsUrl(tsUrl, 'ts');

  const lanUrl = url.searchParams.get('lan');
  if (lanUrl !== null) {
    assertHttpsUrl(lanUrl, 'lan');
  }

  const fp = url.searchParams.get('fp');
  if (!fp || !SPKI_FP_RE.test(fp)) {
    throw new Error('invalid pairing URI: bad fingerprint');
  }

  const tok = url.searchParams.get('tok');
  if (!tok || /\s/.test(tok)) {
    throw new Error('invalid pairing URI: missing tok');
  }

  const result: PairingPayload = { tsUrl, spkiFp: fp, pairToken: tok };
  if (lanUrl !== null) {
    result.lanUrl = lanUrl;
  }
  return result;
}

/* ------------------------------------------------------------------ */
/* SPKI fingerprint                                                    */
/* ------------------------------------------------------------------ */

/**
 * `sha256:<hex>` of the DER SubjectPublicKeyInfo of the certificate's public
 * key. Extracted via Node's `X509Certificate`.
 */
export function computeSpkiFingerprint(certPem: string): string {
  const cert = new X509Certificate(certPem);
  const spki = cert.publicKey.export({ format: 'der', type: 'spki' }) as Buffer;
  const hex = createHash('sha256').update(spki).digest('hex');
  return `sha256:${hex}`;
}

/**
 * Constant-time compare of the certificate's SPKI fingerprint against an
 * expected `sha256:<hex>` value. Returns `false` (never throws) on any
 * malformed input.
 */
export function verifySpkiFingerprint(certPem: string, expected: string): boolean {
  try {
    if (
      typeof certPem !== 'string' ||
      typeof expected !== 'string' ||
      !SPKI_FP_RE.test(expected)
    ) {
      return false;
    }
    const cert = new X509Certificate(certPem);
    const spki = cert.publicKey.export({ format: 'der', type: 'spki' }) as Buffer;
    const actual = createHash('sha256').update(spki).digest();
    const expectedBytes = Buffer.from(expected.slice('sha256:'.length), 'hex');
    if (actual.length !== expectedBytes.length) {
      return false;
    }
    return timingSafeEqual(actual, expectedBytes);
  } catch {
    return false;
  }
}

/* ------------------------------------------------------------------ */
/* Device keypair                                                      */
/* ------------------------------------------------------------------ */

export function generateDeviceKeyPair(): {
  publicKey: DevicePublicKey;
  privateKeyJwk: JsonWebKey;
} {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const publicJwk = publicKey.export({ format: 'jwk' }) as JsonWebKey;
  const privateJwk = privateKey.export({ format: 'jwk' }) as JsonWebKey;

  if (!publicJwk.x || !publicJwk.y || !privateJwk.d) {
    throw new Error('failed to export P-256 JWK');
  }

  return {
    publicKey: { kty: 'EC', crv: 'P-256', x: publicJwk.x, y: publicJwk.y },
    privateKeyJwk: privateJwk,
  };
}

/* ------------------------------------------------------------------ */
/* Canonical request + DPoP-style ECDSA P-256 signing                  */
/* ------------------------------------------------------------------ */

export interface CanonicalRequestInput {
  method: string; // uppercased when canonicalized
  path: string; // path + query, e.g. "/ws" or "/api/threads?x=1"
  timestampMs: number;
  nonce: string;
  body?: string | Uint8Array;
}

function bodyBytes(body?: string | Uint8Array): Buffer {
  if (body === undefined) {
    return Buffer.alloc(0);
  }
  if (typeof body === 'string') {
    return Buffer.from(body, 'utf8');
  }
  return Buffer.from(body.buffer, body.byteOffset, body.byteLength);
}

/**
 * Exactly these 5 lines joined by `"\n"` (no trailing newline):
 *
 * ```
 * <METHOD uppercase>
 * <path>
 * <timestampMs decimal>
 * <nonce>
 * <sha256 hex of body bytes (utf8 for string; empty body = sha256 of empty bytes)>
 * ```
 */
export function canonicalRequestString(input: CanonicalRequestInput): string {
  const method = input.method.toUpperCase();
  const timestamp = String(input.timestampMs);
  const bodyHash = createHash('sha256').update(bodyBytes(input.body)).digest('hex');
  return `${method}\n${input.path}\n${timestamp}\n${input.nonce}\n${bodyHash}`;
}

function assertP256JwkShape(jwk: DevicePublicKey | JsonWebKey, requirePrivate: boolean): void {
  if (!jwk || typeof jwk !== 'object') {
    throw new Error('invalid JWK: expected object');
  }
  if (jwk.kty !== 'EC' || jwk.crv !== 'P-256') {
    throw new Error('invalid JWK: expected EC P-256 key');
  }
  if (typeof jwk.x !== 'string' || typeof jwk.y !== 'string') {
    throw new Error('invalid JWK: missing EC coordinates');
  }
  if (requirePrivate && typeof (jwk as JsonWebKey).d !== 'string') {
    throw new Error('invalid JWK: missing private scalar d');
  }
}

function privateKeyFromJwk(jwk: JsonWebKey) {
  assertP256JwkShape(jwk, true);
  const key = createPrivateKey({ key: jwk, format: 'jwk' });
  if (key.asymmetricKeyType !== 'ec' || key.asymmetricKeyDetails?.namedCurve !== 'prime256v1') {
    throw new Error('invalid private key: expected EC P-256');
  }
  return key;
}

function publicKeyFromJwk(jwk: DevicePublicKey | JsonWebKey) {
  assertP256JwkShape(jwk, false);
  const keyObj: JsonWebKey = {
    kty: jwk.kty,
    crv: jwk.crv,
    x: jwk.x,
    y: jwk.y,
  };
  const key = createPublicKey({ key: keyObj, format: 'jwk' });
  if (key.asymmetricKeyType !== 'ec' || key.asymmetricKeyDetails?.namedCurve !== 'prime256v1') {
    throw new Error('invalid public key: expected EC P-256');
  }
  return key;
}

/**
 * ECDSA over P-256 with SHA-256, raw IEEE P1363 `r||s` (64 bytes), base64url
 * without padding.
 */
export function signRequest(
  input: CanonicalRequestInput & { privateKeyJwk: JsonWebKey },
): string {
  const canonical = canonicalRequestString(input);
  const key = privateKeyFromJwk(input.privateKeyJwk);
  const signature = sign('sha256', Buffer.from(canonical, 'utf8'), {
    key,
    dsaEncoding: 'ieee-p1363',
  });
  if (signature.length !== 64) {
    throw new Error(`unexpected P-256 signature length: ${signature.length}`);
  }
  return signature.toString('base64url');
}

/**
 * Verify a DPoP-style P-256 signature over the canonical request bytes.
 * Returns `false` (never throws) on any malformed input or invalid signature.
 */
export function verifyRequestSignature(
  input: CanonicalRequestInput & {
    signature: string;
    publicKey: DevicePublicKey | JsonWebKey;
  },
): boolean {
  try {
    if (typeof input.signature !== 'string' || !BASE64URL_64_BYTES_RE.test(input.signature)) {
      return false;
    }
    const sigBytes = Buffer.from(input.signature, 'base64url');
    if (sigBytes.length !== 64 || sigBytes.toString('base64url') !== input.signature) {
      return false;
    }
    const canonical = canonicalRequestString(input);
    const key = publicKeyFromJwk(input.publicKey);
    return verify(
      'sha256',
      Buffer.from(canonical, 'utf8'),
      { key, dsaEncoding: 'ieee-p1363' },
      sigBytes,
    );
  } catch {
    return false;
  }
}

/* ------------------------------------------------------------------ */
/* DPoP header                                                         */
/* ------------------------------------------------------------------ */

function assertDpopPart(value: string, field: string): void {
  if (typeof value !== 'string' || value.length === 0 || value.includes('.') || /\s/.test(value)) {
    throw new Error(`invalid DPoP ${field}`);
  }
}

/** `v1.<deviceId>.<timestampMs>.<nonce>.<signature>` */
export function buildDpopHeader(input: {
  deviceId: string;
  timestampMs: number;
  nonce: string;
  signature: string;
}): string {
  assertDpopPart(input.deviceId, 'deviceId');
  if (!Number.isSafeInteger(input.timestampMs) || input.timestampMs < 0) {
    throw new Error('invalid DPoP timestampMs');
  }
  assertDpopPart(input.nonce, 'nonce');
  assertDpopPart(input.signature, 'signature');
  return `v1.${input.deviceId}.${input.timestampMs}.${input.nonce}.${input.signature}`;
}

/** Parse a DPoP header. Returns `null` on any malformed input (fail closed). */
export function parseDpopHeader(header: string): {
  version: 'v1';
  deviceId: string;
  timestampMs: number;
  nonce: string;
  signature: string;
} | null {
  if (typeof header !== 'string' || header.length === 0 || /\s/.test(header)) {
    return null;
  }
  const parts = header.split('.');
  if (parts.length !== 5) {
    return null;
  }
  const version = parts[0];
  const deviceId = parts[1];
  const timestampPart = parts[2];
  const nonce = parts[3];
  const signature = parts[4];

  if (version !== 'v1' || !deviceId || !timestampPart || !nonce || !signature) {
    return null;
  }
  if (!DECIMAL_NON_NEG_INT_RE.test(timestampPart)) {
    return null;
  }
  const timestampMs = Number(timestampPart);
  if (!Number.isSafeInteger(timestampMs) || timestampMs < 0) {
    return null;
  }
  return { version: 'v1', deviceId, timestampMs, nonce, signature };
}

/* ------------------------------------------------------------------ */
/* Self-signed X.509 ECDSA P-256 TLS material (pure Node)              */
/* ------------------------------------------------------------------ */

const OID_COMMON_NAME = '2.5.4.3';
const OID_ECDSA_WITH_SHA256 = '1.2.840.10045.4.3.2';
const OID_SUBJECT_ALT_NAME = '2.5.29.17';
const OID_BASIC_CONSTRAINTS = '2.5.29.19';
const OID_EXT_KEY_USAGE = '2.5.29.37';
const OID_SERVER_AUTH = '1.3.6.1.5.5.7.3.1';

function derLength(len: number): Buffer {
  if (len < 0x80) {
    return Buffer.from([len]);
  }
  const bytes: number[] = [];
  let value = len;
  while (value > 0) {
    bytes.unshift(value & 0xff);
    value = Math.floor(value / 256);
  }
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}

function derTag(tag: number, content: Buffer): Buffer {
  return Buffer.concat([Buffer.from([tag]), derLength(content.length), content]);
}

function derSequence(children: Buffer[]): Buffer {
  return derTag(0x30, Buffer.concat(children));
}

function derSet(children: Buffer[]): Buffer {
  return derTag(0x31, Buffer.concat(children));
}

function derBoolean(value: boolean): Buffer {
  return derTag(0x01, Buffer.from([value ? 0xff : 0x00]));
}

function derInteger(value: number | Buffer): Buffer {
  let bytes: Buffer;
  if (typeof value === 'number') {
    if (value === 0) {
      bytes = Buffer.from([0]);
    } else {
      const arr: number[] = [];
      let v = value;
      while (v > 0) {
        arr.unshift(v & 0xff);
        v = Math.floor(v / 256);
      }
      bytes = Buffer.from(arr);
    }
  } else {
    bytes = Buffer.from(value);
  }
  let start = 0;
  while (start < bytes.length - 1 && bytes[start] === 0) {
    start += 1;
  }
  bytes = bytes.subarray(start);
  if (bytes.length === 0) {
    bytes = Buffer.from([0]);
  }
  if ((bytes[0] as number) & 0x80) {
    bytes = Buffer.concat([Buffer.from([0]), bytes]);
  }
  return derTag(0x02, bytes);
}

function base128(value: number): Buffer {
  const out: number[] = [value & 0x7f];
  let v = value >>> 7;
  while (v > 0) {
    out.unshift((v & 0x7f) | 0x80);
    v = v >>> 7;
  }
  return Buffer.from(out);
}

function derOid(oid: string): Buffer {
  const parts = oid.split('.').map(Number);
  const first = parts[0]! * 40 + parts[1]!;
  const rest = parts.slice(2);
  const bytes: number[] = [first];
  for (const part of rest) {
    bytes.push(...base128(part));
  }
  return derTag(0x06, Buffer.from(bytes));
}

function derUtf8String(value: string): Buffer {
  return derTag(0x0c, Buffer.from(value, 'utf8'));
}

function derName(commonName: string): Buffer {
  const atv = derSequence([derOid(OID_COMMON_NAME), derUtf8String(commonName)]);
  const rdn = derSet([atv]);
  return derSequence([rdn]);
}

function derTime(date: Date): Buffer {
  const year = date.getUTCFullYear();
  const mm = String(date.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(date.getUTCDate()).padStart(2, '0');
  const hh = String(date.getUTCHours()).padStart(2, '0');
  const mi = String(date.getUTCMinutes()).padStart(2, '0');
  const ss = String(date.getUTCSeconds()).padStart(2, '0');
  if (year >= 1950 && year < 2050) {
    const yy = String(year % 100).padStart(2, '0');
    return derTag(0x17, Buffer.from(`${yy}${mm}${dd}${hh}${mi}${ss}Z`, 'ascii'));
  }
  const yyyy = String(year).padStart(4, '0');
  return derTag(0x18, Buffer.from(`${yyyy}${mm}${dd}${hh}${mi}${ss}Z`, 'ascii'));
}

function ipAddressToBytes(ip: string): Buffer {
  if (ip.includes(':')) {
    return ipv6ToBytes(ip);
  }
  return ipv4ToBytes(ip);
}

function ipv4ToBytes(ip: string): Buffer {
  const parts = ip.split('.');
  if (parts.length !== 4) {
    throw new Error(`invalid IPv4 address: ${ip}`);
  }
  const out = Buffer.alloc(4);
  for (let i = 0; i < 4; i += 1) {
    const part = parts[i]!;
    if (!/^(?:0|[1-9]\d{0,2})$/.test(part)) {
      throw new Error(`invalid IPv4 address: ${ip}`);
    }
    const value = Number(part);
    if (value < 0 || value > 255) {
      throw new Error(`invalid IPv4 address: ${ip}`);
    }
    out[i] = value;
  }
  return out;
}

function parseHexGroup(group: string): number {
  if (!/^[0-9a-f]{1,4}$/i.test(group)) {
    throw new Error(`invalid IPv6 group: ${group}`);
  }
  return parseInt(group, 16);
}

function ipv6GroupList(str: string, allowEmbeddedIpv4: boolean): number[] {
  if (str === '') {
    return [];
  }
  const parts = str.split(':');
  const out: number[] = [];
  for (let i = 0; i < parts.length; i += 1) {
    const part = parts[i]!;
    if (part.includes('.')) {
      if (!allowEmbeddedIpv4 || i !== parts.length - 1) {
        throw new Error('invalid IPv6: embedded IPv4 must be last');
      }
      const v4 = ipv4ToBytes(part);
      out.push((v4[0]! << 8) | v4[1]!, (v4[2]! << 8) | v4[3]!);
    } else {
      out.push(parseHexGroup(part));
    }
  }
  return out;
}

function ipv6ToBytes(ip: string): Buffer {
  const doubleColon = ip.indexOf('::');
  let head: string;
  let tail: string;
  let compressed = false;
  if (doubleColon !== -1) {
    if (ip.indexOf('::', doubleColon + 2) !== -1) {
      throw new Error(`invalid IPv6 address: ${ip}`);
    }
    head = ip.slice(0, doubleColon);
    tail = ip.slice(doubleColon + 2);
    compressed = true;
  } else {
    head = ip;
    tail = '';
  }

  const headGroups = ipv6GroupList(head, !compressed);
  const tailGroups = compressed ? ipv6GroupList(tail, true) : [];
  const total = headGroups.length + tailGroups.length;

  if (!compressed && total !== 8) {
    throw new Error(`invalid IPv6 address: ${ip}`);
  }
  if (compressed && total >= 8) {
    throw new Error(`invalid IPv6 address: ${ip}`);
  }

  const middle = compressed ? 8 - total : 0;
  const groups = [...headGroups, ...new Array<number>(middle).fill(0), ...tailGroups];
  if (groups.length !== 8) {
    throw new Error(`invalid IPv6 address: ${ip}`);
  }

  const bytes = Buffer.alloc(16);
  groups.forEach((group, i) => {
    bytes.writeUInt16BE(group & 0xffff, i * 2);
  });
  return bytes;
}

function derGeneralNameDns(name: string): Buffer {
  if (typeof name !== 'string' || !ASCII_DNS_RE.test(name)) {
    throw new Error(`invalid DNS SAN entry: ${name}`);
  }
  // [2] IMPLICIT IA5String
  return derTag(0x82, Buffer.from(name, 'ascii'));
}

function derGeneralNameIp(ip: string): Buffer {
  // [7] IMPLICIT OCTET STRING
  return derTag(0x87, ipAddressToBytes(ip));
}

function derExtension(oid: string, valueDer: Buffer, critical = false): Buffer {
  const children = [derOid(oid)];
  if (critical) {
    children.push(derBoolean(true));
  }
  children.push(derTag(0x04, valueDer));
  return derSequence(children);
}

function derBasicConstraints(isCa: boolean): Buffer {
  const value = isCa ? derSequence([derBoolean(true)]) : derSequence([]);
  return derExtension(OID_BASIC_CONSTRAINTS, value, true);
}

function derExtKeyUsageServerAuth(): Buffer {
  return derExtension(OID_EXT_KEY_USAGE, derSequence([derOid(OID_SERVER_AUTH)]), false);
}

function derSubjectAltName(dnsNames: string[], ipAddresses: string[]): Buffer {
  const names: Buffer[] = [];
  for (const name of dnsNames) {
    names.push(derGeneralNameDns(name));
  }
  for (const ip of ipAddresses) {
    names.push(derGeneralNameIp(ip));
  }
  return derExtension(OID_SUBJECT_ALT_NAME, derSequence(names), false);
}

function toPem(der: Buffer, label: string): string {
  const base64 = der.toString('base64');
  const lines = base64.match(/.{1,64}/g) ?? [];
  return `-----BEGIN ${label}-----\n${lines.join('\n')}\n-----END ${label}-----\n`;
}

/**
 * Generate a self-signed ECDSA P-256 TLS certificate + private key entirely in
 * Node (no openssl subprocess). The certificate carries a CN, optional SAN DNS
 * and IP entries, and a validity window, and is accepted by
 * `tls.createSecureContext` and `X509Certificate`.
 */
export function generateTlsMaterial(input: {
  commonName: string;
  dnsNames?: string[];
  ipAddresses?: string[];
  validDays?: number;
}): { certPem: string; keyPem: string; spkiFp: string } {
  const commonName = input.commonName;
  if (typeof commonName !== 'string' || commonName.length === 0) {
    throw new Error('commonName must be a non-empty string');
  }
  const dnsNames = input.dnsNames ?? [];
  const ipAddresses = input.ipAddresses ?? [];
  const validDays = input.validDays ?? 365;
  if (!Number.isFinite(validDays) || validDays <= 0) {
    throw new Error('validDays must be a positive number');
  }

  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const spkiDer = publicKey.export({ format: 'der', type: 'spki' }) as Buffer;

  const serialBytes = randomBytes(16);
  if (serialBytes.every((byte) => byte === 0)) {
    serialBytes[serialBytes.length - 1] = 1;
  }

  const signatureAlgorithm = derSequence([derOid(OID_ECDSA_WITH_SHA256)]);

  const now = Date.now();
  const notBefore = new Date(now - 60_000);
  const notAfter = new Date(now + validDays * 24 * 60 * 60 * 1000);

  const version = derTag(0xa0, derInteger(2)); // [0] EXPLICIT, v3
  const serial = derInteger(serialBytes);
  const issuer = derName(commonName);
  const validity = derSequence([derTime(notBefore), derTime(notAfter)]);
  const subject = derName(commonName);

  const extList: Buffer[] = [derBasicConstraints(false), derExtKeyUsageServerAuth()];
  if (dnsNames.length > 0 || ipAddresses.length > 0) {
    extList.push(derSubjectAltName(dnsNames, ipAddresses));
  }
  const extensions = derTag(0xa3, derSequence(extList)); // [3] EXPLICIT

  const tbsCertificate = derSequence([
    version,
    serial,
    signatureAlgorithm,
    issuer,
    validity,
    subject,
    spkiDer,
    extensions,
  ]);

  const signature = sign('sha256', tbsCertificate, {
    key: privateKey,
    dsaEncoding: 'der',
  });
  const signatureValue = derTag(0x03, Buffer.concat([Buffer.from([0]), signature]));

  const certDer = derSequence([tbsCertificate, signatureAlgorithm, signatureValue]);

  const certPem = toPem(certDer, 'CERTIFICATE');
  const keyPem = privateKey.export({ format: 'pem', type: 'pkcs8' }) as string;

  return { certPem, keyPem, spkiFp: computeSpkiFingerprint(certPem) };
}
