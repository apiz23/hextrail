import {
  createHash,
  createPublicKey,
  generateKeyPairSync,
  sign as nodeSign,
  verify as nodeVerify,
} from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  base64UrlToBytes,
  bytesToBase64Url,
  createDpopHeader,
  generateDeviceKeyPair,
  parseDpopProof,
  sha256Hex,
  verifyDpopProof,
  type DpopReplayCache,
} from './dpop.js';

describe('dpop crypto (Ed25519 compact JWS)', () => {
  it('computes SHA-256 identically to node:crypto across empty, short, UTF-8, and multi-block inputs', () => {
    const samples = [
      '',
      'abc',
      'hello world',
      '{"pairToken":"abc","emoji":"🔐"}',
      'x'.repeat(55),
      'x'.repeat(56),
      'x'.repeat(64),
      'x'.repeat(257),
    ];

    for (const s of samples) {
      const expected = createHash('sha256').update(s, 'utf8').digest('hex');
      expect(sha256Hex(s)).toBe(expected);
    }
  });

  it('generates Ed25519 OKP JWK keys with 32-byte x and d encodings', () => {
    const kp = generateDeviceKeyPair();
    expect(kp.publicKey.kty).toBe('OKP');
    expect(kp.publicKey.crv).toBe('Ed25519');
    expect(kp.publicKey.x).toHaveLength(43);
    expect(kp.privateKeyJwk.d).toHaveLength(43);
    expect(base64UrlToBytes(kp.publicKey.x)).toHaveLength(32);
    expect(base64UrlToBytes(kp.privateKeyJwk.d)).toHaveLength(32);
    expect(kp.privateKeyJwk.x).toBe(kp.publicKey.x);

    const other = generateDeviceKeyPair();
    expect(other.publicKey.x).not.toBe(kp.publicKey.x);
  });

  it('creates and verifies compact JWS DPoP proofs with path/token binding', () => {
    const kp = generateDeviceKeyPair();
    const proof = createDpopHeader({
      method: 'POST',
      path: '/api/threads',
      accessToken: 'secret_bearer',
      privateKey: kp.privateKeyJwk,
      timestampMs: 1_730_000_001_111,
      nonce: 'nonce_12345',
    });

    expect(proof.split('.')).toHaveLength(3);
    const parsed = parseDpopProof(proof);
    expect(parsed).not.toBeNull();
    expect(parsed!.header).toEqual({
      typ: 'dpop+jwt',
      alg: 'EdDSA',
      jwk: kp.publicKey,
    });
    expect(parsed!.payload).toMatchObject({
      jti: 'nonce_12345',
      htm: 'POST',
      htu: '/api/threads',
      iat: 1_730_000_001_111,
    });
    expect(parsed!.payload.ath).toBe(
      bytesToBase64Url(createHash('sha256').update('secret_bearer', 'utf8').digest()),
    );

    const base = {
      proof,
      publicJwk: kp.publicKey,
      htm: 'POST',
      htu: '/api/threads',
      accessToken: 'secret_bearer',
      now: 1_730_000_001_111,
    };
    expect(verifyDpopProof(base)).toBe(true);
    expect(verifyDpopProof({ ...base, htm: 'GET' })).toBe(false);
    expect(verifyDpopProof({ ...base, htu: '/api/stats' })).toBe(false);
    expect(verifyDpopProof({ ...base, accessToken: 'other' })).toBe(false);
    expect(verifyDpopProof({ ...base, now: 1_730_000_300_000 })).toBe(false);
    expect(verifyDpopProof({ ...base, publicJwk: generateDeviceKeyPair().publicKey })).toBe(false);

    // Tampered signature fails
    const parts = proof.split('.');
    const badSig = `${parts[0]}.${parts[1]}.${bytesToBase64Url(new Uint8Array(64))}`;
    expect(verifyDpopProof({ ...base, proof: badSig })).toBe(false);
    expect(verifyDpopProof({ ...base, proof: `${proof}x` })).toBe(false);
    expect(parseDpopProof('not-a-jws')).toBeNull();
    expect(parseDpopProof(`${proof}.extra`)).toBeNull();
  });

  it('enforces replay cache on jti', () => {
    const kp = generateDeviceKeyPair();
    const proof = createDpopHeader({
      method: 'GET',
      path: '/api/stats',
      accessToken: 'tok',
      privateKey: kp.privateKeyJwk,
      timestampMs: 1_730_000_001_111,
      nonce: 'replay_jti_1',
    });
    const seen = new Set<string>();
    const replayCache: DpopReplayCache = {
      checkAndRemember(jti) {
        if (seen.has(jti)) return false;
        seen.add(jti);
        return true;
      },
    };
    const base = {
      proof,
      publicJwk: kp.publicKey,
      htm: 'GET',
      htu: '/api/stats',
      accessToken: 'tok',
      now: 1_730_000_001_111,
      replayCache,
    };
    expect(verifyDpopProof(base)).toBe(true);
    expect(verifyDpopProof(base)).toBe(false);
  });

  it('interoperates bidirectionally with Node crypto Ed25519', () => {
    // 1. Mobile signs -> Node verifies the compact JWS signature
    const mobileKp = generateDeviceKeyPair();
    const proof = createDpopHeader({
      method: 'GET',
      path: '/ws',
      accessToken: 'bearer_interop',
      privateKey: mobileKp.privateKeyJwk,
      timestampMs: 1_730_000_002_222,
      nonce: 'interop_jti_01',
    });
    const parsed = parseDpopProof(proof)!;
    const sigBytes = Buffer.from(parsed.signature, 'base64url');
    expect(sigBytes).toHaveLength(64);
    const nodePub = createPublicKey({
      key: mobileKp.publicKey as unknown as import('node:crypto').JsonWebKey,
      format: 'jwk',
    });
    expect(
      nodeVerify(
        null,
        Buffer.from(parsed.signingInput, 'utf8'),
        nodePub,
        sigBytes,
      ),
    ).toBe(true);

    // 2. Node signs a JWS -> Mobile verifies
    const { publicKey, privateKey } = generateKeyPairSync('ed25519');
    const nodePubJwk = publicKey.export({ format: 'jwk' }) as {
      kty: 'OKP';
      crv: 'Ed25519';
      x: string;
    };
    const header = { typ: 'dpop+jwt', alg: 'EdDSA', jwk: nodePubJwk };
    const payload = {
      jti: 'node_jti_0001',
      htm: 'GET',
      htu: '/api/summary',
      iat: 1_730_000_003_333,
      ath: bytesToBase64Url(createHash('sha256').update('node_token', 'utf8').digest()),
    };
    const signingInput = `${bytesToBase64Url(
      new TextEncoder().encode(JSON.stringify(header)),
    )}.${bytesToBase64Url(new TextEncoder().encode(JSON.stringify(payload)))}`;
    const nodeSig = nodeSign(null, Buffer.from(signingInput, 'utf8'), privateKey).toString(
      'base64url',
    );
    const nodeProof = `${signingInput}.${nodeSig}`;
    expect(
      verifyDpopProof({
        proof: nodeProof,
        publicJwk: { kty: 'OKP', crv: 'Ed25519', x: nodePubJwk.x },
        htm: 'GET',
        htu: '/api/summary',
        accessToken: 'node_token',
        now: 1_730_000_003_333,
      }),
    ).toBe(true);
  });

  it('rejects malformed creation inputs', () => {
    const kp = generateDeviceKeyPair();
    expect(() =>
      createDpopHeader({
        method: 'GET',
        path: '/api/stats?days=7',
        accessToken: 'tok',
        privateKey: kp.privateKeyJwk,
      }),
    ).toThrow(/htu/);
    expect(() =>
      createDpopHeader({
        method: 'GET',
        path: '/api/stats',
        accessToken: '',
        privateKey: kp.privateKeyJwk,
      }),
    ).toThrow(/accessToken/);
  });
});
