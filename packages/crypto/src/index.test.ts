import { createHash, generateKeyPairSync, type JsonWebKey } from 'node:crypto';
import { generate as generateSelfSigned } from 'selfsigned';
import { describe, expect, it } from 'vitest';
import {
  buildPairingQrUrl,
  computeSpkiFingerprint,
  createDpopReplayCache,
  generateDeviceKeyPair,
  generatePairToken,
  generateSasCode,
  hashPairToken,
  importPublicJwk,
  normalizePublicJwk,
  parsePairingQrUrl,
  signDpopProof,
  verifyDpopProof,
  verifySpkiFingerprint,
} from './index.js';

function b64url(value: unknown): string {
  return Buffer.from(JSON.stringify(value), 'utf8').toString('base64url');
}

function makeNonCanonical32ByteB64url(valid43: string): string {
  // Flip the lowest bit of the 43rd base64url character (which is unused for 32 bytes).
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  const last = valid43.slice(-1);
  const idx = alphabet.indexOf(last);
  const mutated = alphabet[idx ^ 1]!;
  return valid43.slice(0, -1) + mutated;
}

describe('pairing tokens and SAS codes', () => {
  it('generates 256-bit base64url tokens with matching sha256 hex hashes', () => {
    const tokens = new Set<string>();
    const hashes = new Set<string>();

    for (let i = 0; i < 64; i++) {
      const rec = generatePairToken();
      expect(rec.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
      const raw = Buffer.from(rec.token, 'base64url');
      expect(raw.length).toBe(32);
      expect(raw.toString('base64url')).toBe(rec.token);

      expect(rec.tokenHash).toMatch(/^[0-9a-f]{64}$/);
      expect(rec.tokenHash).toBe(hashPairToken(rec.token));
      expect(rec.tokenHash).toBe(createHash('sha256').update(rec.token, 'utf8').digest('hex'));

      tokens.add(rec.token);
      hashes.add(rec.tokenHash);
    }

    expect(tokens.size).toBe(64);
    expect(hashes.size).toBe(64);
  });

  it('rejects non-string inputs to hashPairToken without leaking values', () => {
    expect(() => hashPairToken(null as unknown as string)).toThrow(TypeError);
    expect(() => hashPairToken(12345 as unknown as string)).toThrow(TypeError);
  });

  it('generates 4-digit SAS codes in 0000..9999 with reasonable spread', () => {
    const seen = new Set<string>();
    for (let i = 0; i < 200; i++) {
      const code = generateSasCode();
      expect(code).toMatch(/^\d{4}$/);
      const num = Number(code);
      expect(num).toBeGreaterThanOrEqual(0);
      expect(num).toBeLessThanOrEqual(9999);
      seen.add(code);
    }
    expect(seen.size).toBeGreaterThan(150);
  });
});

describe('SPKI pinning (real self-signed certificates)', () => {
  it('computes and verifies SPKI fingerprints for PEM and DER Buffer inputs', async () => {
    const pems1 = await generateSelfSigned([{ name: 'commonName', value: 'agentd-host-1' }], {
      keySize: 2048,
      algorithm: 'sha256',
      extensions: [
        {
          name: 'subjectAltName',
          altNames: [
            { type: 2, value: 'localhost' },
            { type: 7, ip: '127.0.0.1' },
          ],
        },
      ],
    });
    const pems2 = await generateSelfSigned([{ name: 'commonName', value: 'agentd-host-2' }], {
      keySize: 2048,
      algorithm: 'sha256',
    });

    const fp1 = computeSpkiFingerprint(pems1.cert);
    const fp1Buf = computeSpkiFingerprint(Buffer.from(pems1.cert, 'utf8'));
    const fp2 = computeSpkiFingerprint(pems2.cert);

    expect(fp1).toMatch(/^sha256:[A-Za-z0-9_-]{43}$/);
    expect(fp1Buf).toBe(fp1);
    expect(fp2).not.toBe(fp1);

    // DER-encoded cert body extracted from PEM
    const derBody = Buffer.from(
      pems1.cert
        .replace(/-----BEGIN CERTIFICATE-----/, '')
        .replace(/-----END CERTIFICATE-----/, '')
        .replace(/\s+/g, ''),
      'base64',
    );
    expect(computeSpkiFingerprint(derBody)).toBe(fp1);

    // Verification matrix
    expect(verifySpkiFingerprint(pems1.cert, fp1)).toBe(true);
    expect(verifySpkiFingerprint(derBody, fp1)).toBe(true);
    expect(verifySpkiFingerprint(pems1.cert, fp2)).toBe(false);
    expect(verifySpkiFingerprint(pems2.cert, fp1)).toBe(false);
    expect(verifySpkiFingerprint(pems1.cert, '')).toBe(false);
    expect(verifySpkiFingerprint(pems1.cert, 'md5:' + fp1.slice(7))).toBe(false);
    expect(verifySpkiFingerprint(pems1.cert, fp1 + 'extra')).toBe(false);

    // Non-canonical base64url trailing bits must fail even if decoded bytes match
    const nonCanonicalFp = 'sha256:' + makeNonCanonical32ByteB64url(fp1.slice('sha256:'.length));
    expect(nonCanonicalFp).not.toBe(fp1);
    expect(verifySpkiFingerprint(pems1.cert, nonCanonicalFp)).toBe(false);
  });

  it('rejects malformed or oversized certificate inputs safely', () => {
    const fakeSecret = 'SECRET_CERT_MATERIAL_DO_NOT_LEAK_999';
    expect(() => computeSpkiFingerprint(fakeSecret)).toThrow();
    try {
      computeSpkiFingerprint(fakeSecret);
    } catch (err) {
      expect((err as Error).message).not.toContain(fakeSecret);
    }

    expect(() => computeSpkiFingerprint('')).toThrow();
    expect(() => computeSpkiFingerprint(Buffer.alloc(0))).toThrow();
    expect(() => computeSpkiFingerprint('A'.repeat(70_000))).toThrow();
    expect(() => computeSpkiFingerprint(Buffer.alloc(70_000, 0x41))).toThrow();

    expect(verifySpkiFingerprint('not-a-cert', 'sha256:' + 'A'.repeat(43))).toBe(false);
    expect(verifySpkiFingerprint(Buffer.from('bad'), 'sha256:' + 'A'.repeat(43))).toBe(false);
    expect(
      verifySpkiFingerprint(null as unknown as string, 'sha256:' + 'A'.repeat(43)),
    ).toBe(false);
  });
});

describe('QR pairing URL build and parse', () => {
  const validFp = `sha256:${createHash('sha256').update('spki-sample').digest('base64url')}`;
  const validTok = generatePairToken().token;

  it('round-trips valid QR URLs with and without lanUrl (including IPv6 and trailing slashes)', () => {
    const qrWithLan = buildPairingQrUrl({
      tailscaleUrl: 'https://100.88.12.4:8443/',
      lanUrl: 'https://mbp.local:8443',
      spkiFingerprint: validFp,
      pairToken: validTok,
    });
    expect(qrWithLan.startsWith('t3pair://v1?')).toBe(true);
    expect(parsePairingQrUrl(qrWithLan)).toEqual({
      ts: 'https://100.88.12.4:8443',
      lan: 'https://mbp.local:8443',
      fp: validFp,
      tok: validTok,
    });

    const qrNoLan = buildPairingQrUrl({
      tailscaleUrl: 'https://[::1]:8443',
      spkiFingerprint: validFp,
      pairToken: validTok,
    });
    expect(parsePairingQrUrl(qrNoLan)).toEqual({
      ts: 'https://[::1]:8443',
      lan: null,
      fp: validFp,
      tok: validTok,
    });

    // Unencoded query form from design doc §6
    const rawDocQr = `t3pair://v1?ts=https://100.88.12.4:8443&lan=https://mbp.local:8443&fp=${validFp}&tok=${validTok}`;
    expect(parsePairingQrUrl(rawDocQr)).toEqual({
      ts: 'https://100.88.12.4:8443',
      lan: 'https://mbp.local:8443',
      fp: validFp,
      tok: validTok,
    });
  });

  it('rejects insecure URLs, userinfo, bad scheme/version, missing fields, malformed fp/tok, oversized inputs, and smuggling', () => {
    const nonCanonicalFp = 'sha256:' + makeNonCanonical32ByteB64url(validFp.slice('sha256:'.length));

    // Build rejections
    const badBuildInputs = [
      { tailscaleUrl: 'http://100.88.12.4:8443', spkiFingerprint: validFp, pairToken: validTok },
      { tailscaleUrl: 'javascript:alert(1)', spkiFingerprint: validFp, pairToken: validTok },
      { tailscaleUrl: 'https:100.88.12.4:8443', spkiFingerprint: validFp, pairToken: validTok },
      { tailscaleUrl: 'https:///100.88.12.4:8443', spkiFingerprint: validFp, pairToken: validTok },
      { tailscaleUrl: 'https://user:pass@100.88.12.4:8443', spkiFingerprint: validFp, pairToken: validTok },
      { tailscaleUrl: 'https://@100.88.12.4:8443', spkiFingerprint: validFp, pairToken: validTok },
      { tailscaleUrl: 'https://0.0.0.0:8443', spkiFingerprint: validFp, pairToken: validTok },
      { tailscaleUrl: 'https://[::]:8443', spkiFingerprint: validFp, pairToken: validTok },
      { tailscaleUrl: 'https://100.88.12.4:8443/api', spkiFingerprint: validFp, pairToken: validTok },
      { tailscaleUrl: 'https://100.88.12.4:8443?x=1', spkiFingerprint: validFp, pairToken: validTok },
      { tailscaleUrl: 'https://100.88.12.4:8443#frag', spkiFingerprint: validFp, pairToken: validTok },
      { tailscaleUrl: 'https://good.local\\@evil.com', spkiFingerprint: validFp, pairToken: validTok },
      {
        tailscaleUrl: 'https://100.88.12.4:8443',
        lanUrl: 'http://mbp.local:8443',
        spkiFingerprint: validFp,
        pairToken: validTok,
      },
      {
        tailscaleUrl: 'https://100.88.12.4:8443',
        lanUrl: '',
        spkiFingerprint: validFp,
        pairToken: validTok,
      },
      { tailscaleUrl: 'https://100.88.12.4:8443', spkiFingerprint: 'sha256:short', pairToken: validTok },
      { tailscaleUrl: 'https://100.88.12.4:8443', spkiFingerprint: nonCanonicalFp, pairToken: validTok },
      { tailscaleUrl: 'https://100.88.12.4:8443', spkiFingerprint: validFp, pairToken: 'tooshort' },
      { tailscaleUrl: 'https://100.88.12.4:8443', spkiFingerprint: validFp, pairToken: 'a'.repeat(257) },
      {
        tailscaleUrl: `https://${'a'.repeat(600)}.local:8443`,
        spkiFingerprint: validFp,
        pairToken: validTok,
      },
    ];
    for (const bad of badBuildInputs) {
      expect(() => buildPairingQrUrl(bad)).toThrow();
    }

    // Parse rejections
    const badQrStrings = [
      '',
      'not-a-url',
      `https://v1?ts=https://100.88.12.4:8443&fp=${validFp}&tok=${validTok}`,
      `t3pair://v2?ts=https://100.88.12.4:8443&fp=${validFp}&tok=${validTok}`,
      `t3pair://v1:443?ts=https://100.88.12.4:8443&fp=${validFp}&tok=${validTok}`,
      `t3pair://user@v1?ts=https://100.88.12.4:8443&fp=${validFp}&tok=${validTok}`,
      `t3pair://v1/extra?ts=https://100.88.12.4:8443&fp=${validFp}&tok=${validTok}`,
      `t3pair://v1?ts=https://100.88.12.4:8443&fp=${validFp}&tok=${validTok}#fragment`,
      `t3pair://v1?fp=${validFp}&tok=${validTok}`, // missing ts
      `t3pair://v1?ts=https://100.88.12.4:8443&tok=${validTok}`, // missing fp
      `t3pair://v1?ts=https://100.88.12.4:8443&fp=${validFp}`, // missing tok
      `t3pair://v1?ts=http://100.88.12.4:8443&fp=${validFp}&tok=${validTok}`, // non-https
      `t3pair://v1?ts=https://user:pw@100.88.12.4:8443&fp=${validFp}&tok=${validTok}`, // userinfo
      `t3pair://v1?ts=https://100.88.12.4:8443&lan=&fp=${validFp}&tok=${validTok}`, // empty lan
      `t3pair://v1?ts=https://100.88.12.4:8443&lan=http://lan:8443&fp=${validFp}&tok=${validTok}`,
      `t3pair://v1?ts=https://100.88.12.4:8443&fp=${nonCanonicalFp}&tok=${validTok}`,
      `t3pair://v1?ts=https://100.88.12.4:8443&fp=${validFp}&tok=bad!token`,
      // Duplicate parameter smuggling (HPP)
      `t3pair://v1?ts=https://100.88.12.4:8443&ts=https://evil.example:8443&fp=${validFp}&tok=${validTok}`,
      // Unexpected extra parameter
      `t3pair://v1?ts=https://100.88.12.4:8443&fp=${validFp}&tok=${validTok}&evil=1`,
      // Control chars / whitespace / CRLF / tab smuggling
      `t3pair://v1?ts=ht\ttps://100.88.12.4:8443&fp=${validFp}&tok=${validTok}`,
      `t3pair://v1?ts=https://100.88.12.4:8443%0d%0a&fp=${validFp}&tok=${validTok}`,
      ` t3pair://v1?ts=https://100.88.12.4:8443&fp=${validFp}&tok=${validTok}`,
      `t3pair://v1?ts=https://good.local%5C@evil.com&fp=${validFp}&tok=${validTok}`,
      // Oversized input
      `t3pair://v1?ts=https://100.88.12.4:8443&fp=${validFp}&tok=${'a'.repeat(3000)}`,
    ];

    for (const bad of badQrStrings) {
      expect(() => parsePairingQrUrl(bad)).toThrow();
    }
  });

  it('does not leak pair tokens in thrown QR error messages', () => {
    const secretTok = 'SUPER_SECRET_PAIR_TOKEN_9876543210ABCDEF';
    try {
      parsePairingQrUrl(`t3pair://v2?ts=https://100.88.12.4:8443&fp=${validFp}&tok=${secretTok}`);
      expect.unreachable('should throw');
    } catch (err) {
      expect((err as Error).message).not.toContain(secretTok);
    }

    try {
      buildPairingQrUrl({
        tailscaleUrl: 'http://insecure.local',
        spkiFingerprint: validFp,
        pairToken: secretTok,
      });
      expect.unreachable('should throw');
    } catch (err) {
      expect((err as Error).message).not.toContain(secretTok);
    }
  });
});

describe('Ed25519 device keys (normalizePublicJwk / importPublicJwk)', () => {
  it('generates, normalizes, and imports Ed25519 OKP public keys from objects and JSON strings', () => {
    const pair = generateDeviceKeyPair();
    expect(pair.publicJwk).toMatchObject({ kty: 'OKP', crv: 'Ed25519' });
    expect(typeof pair.publicJwk.x).toBe('string');
    expect(pair.publicJwk.d).toBeUndefined();
    expect(typeof pair.privateJwk.d).toBe('string');

    // Strips benign metadata like ext/key_ops/kid/alg:EdDSA
    const normalized = normalizePublicJwk({
      ...pair.publicJwk,
      kid: 'device-1',
      ext: true,
      key_ops: ['verify'],
      alg: 'EdDSA',
    } as JsonWebKey);
    expect(normalized).toEqual({ kty: 'OKP', crv: 'Ed25519', x: pair.publicJwk.x });

    const fromJson = normalizePublicJwk(JSON.stringify(pair.publicJwk));
    expect(fromJson).toEqual(pair.publicJwk);

    const keyObj = importPublicJwk(JSON.stringify(pair.publicJwk));
    expect(keyObj.type).toBe('public');
    expect(keyObj.asymmetricKeyType).toBe('ed25519');
  });

  it('rejects wrong kty/crv/alg/x, private key material, malformed JSON, prototype pollution, and huge inputs', () => {
    const pair = generateDeviceKeyPair();
    const { publicKey: ecPub } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
    const ecJwk = ecPub.export({ format: 'jwk' }) as JsonWebKey;
    const nonCanonicalX = makeNonCanonical32ByteB64url(pair.publicJwk.x!);

    const invalidInputs: unknown[] = [
      null,
      undefined,
      42,
      [],
      '',
      '{not-json',
      '[]',
      'null',
      '"string"',
      ecJwk,
      { kty: 'RSA', n: 'abc', e: 'AQAB' },
      { kty: 'OKP', crv: 'X25519', x: pair.publicJwk.x },
      { kty: 'OKP', crv: 'Ed448', x: pair.publicJwk.x },
      { kty: 'OKP', crv: 'Ed25519', x: 'short' },
      { kty: 'OKP', crv: 'Ed25519', x: pair.publicJwk.x + '=' },
      { kty: 'OKP', crv: 'Ed25519', x: nonCanonicalX },
      { kty: 'OKP', crv: 'Ed25519', x: pair.publicJwk.x, alg: 'RS256' },
      // Private key material forbidden in public JWK
      pair.privateJwk,
      JSON.stringify(pair.privateJwk),
      // Prototype pollution payloads
      `{"__proto__":{"polluted":true},"kty":"OKP","crv":"Ed25519","x":"${pair.publicJwk.x}"}`,
      `{"constructor":{"prototype":{"polluted":true}},"kty":"OKP","crv":"Ed25519","x":"${pair.publicJwk.x}"}`,
      // Huge JSON input
      `{"kty":"OKP","crv":"Ed25519","x":"${pair.publicJwk.x}","pad":"${'A'.repeat(5000)}"}`,
    ];

    for (const bad of invalidInputs) {
      expect(() => normalizePublicJwk(bad as JsonWebKey)).toThrow();
      expect(() => importPublicJwk(bad as JsonWebKey)).toThrow();
    }

    // Verify Object.prototype was not polluted
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();

    // Ensure malformed JSON error does not leak secret material
    const secretJson = '{"d":"PRIVATE_KEY_SECRET_DO_NOT_LEAK", broken';
    try {
      normalizePublicJwk(secretJson);
      expect.unreachable('should throw');
    } catch (err) {
      expect((err as Error).message).not.toContain('PRIVATE_KEY_SECRET_DO_NOT_LEAK');
    }
  });
});

describe('DPoP request signing and verification', () => {
  const accessToken = 'bearer_token_256bit_example_value_0123456789';

  it('signs and verifies valid proofs across HTTP and WS routes', () => {
    const pair = generateDeviceKeyPair();
    const now = 1_700_000_000_000;
    const proof = signDpopProof({
      privateJwk: pair.privateJwk,
      publicJwk: pair.publicJwk,
      htm: 'post',
      htu: '/api/threads',
      accessToken,
      iat: now,
      jti: 'jti-12345678',
    });

    const result = verifyDpopProof({
      proof,
      publicJwk: pair.publicJwk,
      htm: 'POST',
      htu: '/api/threads',
      accessToken,
      now: now + 5_000,
    });
    expect(result).toEqual({ ok: true, jti: 'jti-12345678', iat: now });

    // Also works when stored publicJwk is a JSON string
    const fromJson = verifyDpopProof({
      proof,
      publicJwk: JSON.stringify(pair.publicJwk),
      htm: 'POST',
      htu: '/api/threads',
      accessToken,
      now,
    });
    expect(fromJson).toEqual({ ok: true, jti: 'jti-12345678', iat: now });
  });

  it('rejects tampered header, payload, signature, wrong key, and key mismatch', () => {
    const pairA = generateDeviceKeyPair();
    const pairB = generateDeviceKeyPair();
    const now = 1_700_000_000_000;

    const validProof = signDpopProof({
      privateJwk: pairA.privateJwk,
      publicJwk: pairA.publicJwk,
      htm: 'GET',
      htu: '/api/summary',
      accessToken,
      iat: now,
    });
    const [hB64, pB64, sB64] = validProof.split('.') as [string, string, string];

    // 1. Tamper header (change alg or add field)
    const tamperedHeader = b64url({ typ: 'dpop+jwt', alg: 'EdDSA', jwk: pairA.publicJwk, x: 1 });
    expect(
      verifyDpopProof({
        proof: `${tamperedHeader}.${pB64}.${sB64}`,
        publicJwk: pairA.publicJwk,
        htm: 'GET',
        htu: '/api/summary',
        accessToken,
        now,
      }),
    ).toEqual({ ok: false, reason: 'bad_signature' });

    // 2. Tamper payload
    const tamperedPayload = b64url({
      jti: 'tampered-jti-1234',
      htm: 'GET',
      htu: '/api/summary',
      iat: now,
      ath: createHash('sha256').update(accessToken).digest('base64url'),
    });
    expect(
      verifyDpopProof({
        proof: `${hB64}.${tamperedPayload}.${sB64}`,
        publicJwk: pairA.publicJwk,
        htm: 'GET',
        htu: '/api/summary',
        accessToken,
        now,
      }),
    ).toEqual({ ok: false, reason: 'bad_signature' });

    // 3. Tamper signature (flip first byte while keeping canonical base64url)
    const sigBytes = Buffer.from(sB64, 'base64url');
    sigBytes[0] = (sigBytes[0]! ^ 0xff) & 0xff;
    expect(
      verifyDpopProof({
        proof: `${hB64}.${pB64}.${sigBytes.toString('base64url')}`,
        publicJwk: pairA.publicJwk,
        htm: 'GET',
        htu: '/api/summary',
        accessToken,
        now,
      }),
    ).toEqual({ ok: false, reason: 'bad_signature' });

    // 4. Non-canonical signature base64url trailing bits
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
    const nonCanonSig = sB64.slice(0, -1) + alphabet[alphabet.indexOf(sB64.slice(-1)) ^ 1]!;
    expect(
      verifyDpopProof({
        proof: `${hB64}.${pB64}.${nonCanonSig}`,
        publicJwk: pairA.publicJwk,
        htm: 'GET',
        htu: '/api/summary',
        accessToken,
        now,
      }),
    ).toEqual({ ok: false, reason: 'malformed' });

    // 5. Wrong stored public key (key_mismatch)
    expect(
      verifyDpopProof({
        proof: validProof,
        publicJwk: pairB.publicJwk,
        htm: 'GET',
        htu: '/api/summary',
        accessToken,
        now,
      }),
    ).toEqual({ ok: false, reason: 'key_mismatch' });

    // 6. Signed by pairA's private key but header claims pairB's public key
    const forgedProof = signDpopProof({
      privateJwk: pairA.privateJwk,
      publicJwk: pairB.publicJwk,
      htm: 'GET',
      htu: '/api/summary',
      accessToken,
      iat: now,
    });
    expect(
      verifyDpopProof({
        proof: forgedProof,
        publicJwk: pairB.publicJwk,
        htm: 'GET',
        htu: '/api/summary',
        accessToken,
        now,
      }),
    ).toEqual({ ok: false, reason: 'bad_signature' });

    // 7. Header includes private key material `d` -> rejected as bad_header
    const privHeader = b64url({ typ: 'dpop+jwt', alg: 'EdDSA', jwk: pairA.privateJwk });
    expect(
      verifyDpopProof({
        proof: `${privHeader}.${pB64}.${sB64}`,
        publicJwk: pairA.publicJwk,
        htm: 'GET',
        htu: '/api/summary',
        accessToken,
        now,
      }),
    ).toEqual({ ok: false, reason: 'bad_header' });

    // 8. Wrong typ / alg
    const badTypHeader = b64url({ typ: 'JWT', alg: 'EdDSA', jwk: pairA.publicJwk });
    expect(
      verifyDpopProof({
        proof: `${badTypHeader}.${pB64}.${sB64}`,
        publicJwk: pairA.publicJwk,
        htm: 'GET',
        htu: '/api/summary',
        accessToken,
        now,
      }),
    ).toEqual({ ok: false, reason: 'bad_header' });
  });

  it('rejects htm, htu, ath mismatches and iat skew/expiry', () => {
    const pair = generateDeviceKeyPair();
    const now = 1_700_000_000_000;
    const proof = signDpopProof({
      privateJwk: pair.privateJwk,
      publicJwk: pair.publicJwk,
      htm: 'GET',
      htu: '/ws',
      accessToken,
      iat: now,
    });

    expect(
      verifyDpopProof({
        proof,
        publicJwk: pair.publicJwk,
        htm: 'POST',
        htu: '/ws',
        accessToken,
        now,
      }),
    ).toEqual({ ok: false, reason: 'htm_mismatch' });

    expect(
      verifyDpopProof({
        proof,
        publicJwk: pair.publicJwk,
        htm: 'GET',
        htu: '/api/summary',
        accessToken,
        now,
      }),
    ).toEqual({ ok: false, reason: 'htu_mismatch' });

    expect(
      verifyDpopProof({
        proof,
        publicJwk: pair.publicJwk,
        htm: 'GET',
        htu: '/ws',
        accessToken: 'different_bearer_token',
        now,
      }),
    ).toEqual({ ok: false, reason: 'ath_mismatch' });

    // Exact maxSkew boundary is accepted
    expect(
      verifyDpopProof({
        proof,
        publicJwk: pair.publicJwk,
        htm: 'GET',
        htu: '/ws',
        accessToken,
        now: now + 60_000,
      }).ok,
    ).toBe(true);
    expect(
      verifyDpopProof({
        proof,
        publicJwk: pair.publicJwk,
        htm: 'GET',
        htu: '/ws',
        accessToken,
        now: now - 60_000,
      }).ok,
    ).toBe(true);

    // Past maxSkew (old or future) rejected
    expect(
      verifyDpopProof({
        proof,
        publicJwk: pair.publicJwk,
        htm: 'GET',
        htu: '/ws',
        accessToken,
        now: now + 60_001,
      }),
    ).toEqual({ ok: false, reason: 'expired' });
    expect(
      verifyDpopProof({
        proof,
        publicJwk: pair.publicJwk,
        htm: 'GET',
        htu: '/ws',
        accessToken,
        now: now - 60_001,
      }),
    ).toEqual({ ok: false, reason: 'expired' });

    // Custom maxSkewMs
    expect(
      verifyDpopProof({
        proof,
        publicJwk: pair.publicJwk,
        htm: 'GET',
        htu: '/ws',
        accessToken,
        now: now + 5_001,
        maxSkewMs: 5_000,
      }),
    ).toEqual({ ok: false, reason: 'expired' });
  });

  it('enforces jti replay cache (accept once, reject replay including exact boundary, prune expired, bounded)', () => {
    const pair = generateDeviceKeyPair();
    let clock = 1_700_000_000_000;
    const cache = createDpopReplayCache(() => clock);

    const proof = signDpopProof({
      privateJwk: pair.privateJwk,
      publicJwk: pair.publicJwk,
      htm: 'GET',
      htu: '/api/summary',
      accessToken,
      iat: clock,
      jti: 'unique-jti-0001',
    });

    // Accept at exact expiry boundary and reject immediate replay at same timestamp
    const boundaryNow = clock + 60_000;
    clock = boundaryNow;
    expect(
      verifyDpopProof({
        proof,
        publicJwk: pair.publicJwk,
        htm: 'GET',
        htu: '/api/summary',
        accessToken,
        now: boundaryNow,
        replayCache: cache,
      }).ok,
    ).toBe(true);
    expect(
      verifyDpopProof({
        proof,
        publicJwk: pair.publicJwk,
        htm: 'GET',
        htu: '/api/summary',
        accessToken,
        now: boundaryNow,
        replayCache: cache,
      }),
    ).toEqual({ ok: false, reason: 'replay' });

    // Direct cache unit behavior: prune expired entries
    let directClock = 10_000;
    const directCache = createDpopReplayCache(() => directClock, 3);
    expect(directCache.checkAndRemember('jti-a', 15_000)).toBe(true);
    expect(directCache.checkAndRemember('jti-a', 15_000)).toBe(false);

    directClock = 15_000; // expired -> pruned
    expect(directCache.checkAndRemember('jti-a', 20_000)).toBe(true);
    expect(directCache.checkAndRemember('jti-a', 20_000)).toBe(false);

    // Bounded capacity evicts oldest when full
    expect(directCache.checkAndRemember('jti-b', 25_000)).toBe(true);
    expect(directCache.checkAndRemember('jti-c', 25_000)).toBe(true);
    // Adding 4th entry evicts oldest ('jti-a')
    expect(directCache.checkAndRemember('jti-d', 25_000)).toBe(true);
    expect(directCache.checkAndRemember('jti-b', 25_000)).toBe(false);
    expect(directCache.checkAndRemember('jti-c', 25_000)).toBe(false);
    expect(directCache.checkAndRemember('jti-d', 25_000)).toBe(false);
    // 'jti-a' was evicted so it's accepted again
    expect(directCache.checkAndRemember('jti-a', 25_000)).toBe(true);
  });

  it('never throws on malformed, prototype-polluting, or oversized proofs', () => {
    const pair = generateDeviceKeyPair();
    const huge = 'a'.repeat(50_000);

    const badProofs: unknown[] = [
      '',
      null,
      undefined,
      123,
      'only.two',
      'a.b.c.d',
      '...',
      'not+b64url.not/b64url.not=b64url',
      ` ${b64url({})}.${b64url({})}.${'A'.repeat(86)}`,
      `${huge}.${huge}.${'A'.repeat(86)}`,
      `${b64url({ __proto__: { hacked: true }, typ: 'dpop+jwt', alg: 'EdDSA' })}.${b64url({})}.${'A'.repeat(86)}`,
      `${Buffer.from('{"__proto__":{"polluted":1}}').toString('base64url')}.${b64url({})}.${'A'.repeat(86)}`,
    ];

    for (const proof of badProofs) {
      const res = verifyDpopProof({
        proof: proof as string,
        publicJwk: pair.publicJwk,
        htm: 'GET',
        htu: '/api/summary',
        accessToken,
      });
      expect(res.ok).toBe(false);
    }

    // Bad stored publicJwk also returns {ok:false} instead of throwing
    const validProof = signDpopProof({
      privateJwk: pair.privateJwk,
      publicJwk: pair.publicJwk,
      htm: 'GET',
      htu: '/api/summary',
      accessToken,
    });
    expect(
      verifyDpopProof({
        proof: validProof,
        publicJwk: '{bad-json',
        htm: 'GET',
        htu: '/api/summary',
        accessToken,
      }),
    ).toEqual({ ok: false, reason: 'bad_public_key' });

    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(({} as Record<string, unknown>).hacked).toBeUndefined();
  });

  it('validates signDpopProof inputs and never leaks private keys in errors', () => {
    const pair = generateDeviceKeyPair();
    expect(() =>
      signDpopProof({
        privateJwk: pair.privateJwk,
        publicJwk: pair.publicJwk,
        htm: 'GET\r\nEvil',
        htu: '/ws',
        accessToken,
      }),
    ).toThrow();
    expect(() =>
      signDpopProof({
        privateJwk: pair.privateJwk,
        publicJwk: pair.publicJwk,
        htm: 'GET',
        htu: '/ws?leak=1',
        accessToken,
      }),
    ).toThrow();
    expect(() =>
      signDpopProof({
        privateJwk: pair.privateJwk,
        publicJwk: pair.publicJwk,
        htm: 'GET',
        htu: '/ws',
        accessToken,
        jti: 'short',
      }),
    ).toThrow();

    const badPriv: JsonWebKey = {
      kty: 'OKP',
      crv: 'Ed25519',
      d: 'SECRET_PRIVATE_KEY_SHOULD_NOT_APPEAR_IN_ERR',
    };
    try {
      signDpopProof({
        privateJwk: badPriv,
        publicJwk: pair.publicJwk,
        htm: 'GET',
        htu: '/ws',
        accessToken,
      });
      expect.unreachable('should throw');
    } catch (err) {
      expect((err as Error).message).not.toContain('SECRET_PRIVATE_KEY');
    }
  });
});
