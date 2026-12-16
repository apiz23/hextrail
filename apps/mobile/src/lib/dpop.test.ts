import {
  createHash,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  sign as nodeSign,
  verify as nodeVerify,
} from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  base64UrlToBytes,
  buildDpopHeader,
  canonicalRequestString,
  createDpopHeader,
  generateDeviceKeyPair,
  parseDpopHeader,
  sha256Hex,
  signRequest,
  verifyRequestSignature,
} from './dpop.js';

describe('dpop crypto', () => {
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

  it('builds the exact 5-line canonical request string without trailing newline', () => {
    const emptySha256 = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';
    const canonicalEmpty = canonicalRequestString({
      method: 'get',
      path: '/ws',
      timestampMs: 1730000000123,
      nonce: 'nonce_abc123',
    });

    expect(canonicalEmpty).toBe(
      `GET\n/ws\n1730000000123\nnonce_abc123\n${emptySha256}`,
    );
    expect(canonicalEmpty.split('\n')).toHaveLength(5);
    expect(canonicalEmpty.endsWith('\n')).toBe(false);

    const body = '{"text":"run tests"}';
    const bodyHash = createHash('sha256').update(body, 'utf8').digest('hex');
    const canonicalBody = canonicalRequestString({
      method: 'post',
      path: '/api/threads?limit=10',
      timestampMs: 1730000000456,
      nonce: 'n2',
      body,
    });
    expect(canonicalBody).toBe(
      `POST\n/api/threads?limit=10\n1730000000456\nn2\n${bodyHash}`,
    );
  });

  it('generates valid P-256 JWK, signs raw 64-byte base64url r||s, and verifies with @noble/curves', () => {
    const kp = generateDeviceKeyPair();
    expect(kp.publicKey.kty).toBe('EC');
    expect(kp.publicKey.crv).toBe('P-256');
    expect(base64UrlToBytes(kp.publicKey.x)).toHaveLength(32);
    expect(base64UrlToBytes(kp.publicKey.y)).toHaveLength(32);
    expect(base64UrlToBytes(kp.privateKeyJwk.d)).toHaveLength(32);

    const req = {
      method: 'GET',
      path: '/ws',
      timestampMs: 1730000000999,
      nonce: 'abc123XYZ',
      body: '',
    };

    const sig = signRequest({ ...req, privateKey: kp.privateKeyJwk });
    expect(sig).not.toContain('=');
    expect(base64UrlToBytes(sig)).toHaveLength(64);

    expect(verifyRequestSignature({ ...req, signature: sig, publicKey: kp.publicKey })).toBe(true);
    expect(
      verifyRequestSignature({ ...req, path: '/ws?tamper=1', signature: sig, publicKey: kp.publicKey }),
    ).toBe(false);
    expect(
      verifyRequestSignature({ ...req, nonce: 'other', signature: sig, publicKey: kp.publicKey }),
    ).toBe(false);

    const otherKp = generateDeviceKeyPair();
    expect(
      verifyRequestSignature({ ...req, signature: sig, publicKey: otherKp.publicKey }),
    ).toBe(false);
  });

  it('interoperates bidirectionally with Node crypto ieee-p1363 (@hextrail/crypto contract)', () => {
    // 1. Mobile signs -> Node verifies
    const mobileKp = generateDeviceKeyPair();
    const req = {
      method: 'POST',
      path: '/api/threads',
      timestampMs: 1730000011111,
      nonce: 'interop_nonce_1',
      body: '{"title":"test"}',
    };
    const mobileSig = signRequest({ ...req, privateKey: mobileKp.privateKeyJwk });
    const canonical = canonicalRequestString(req);

    const nodePub = createPublicKey({ key: mobileKp.publicKey, format: 'jwk' });
    const verifiedByNode = nodeVerify(
      'sha256',
      Buffer.from(canonical, 'utf8'),
      { key: nodePub, dsaEncoding: 'ieee-p1363' },
      Buffer.from(mobileSig, 'base64url'),
    );
    expect(verifiedByNode).toBe(true);

    // 2. Node signs -> Mobile verifies
    const nodePair = generateKeyPairSync('ec', { namedCurve: 'P-256' });
    const nodePubJwk = nodePair.publicKey.export({ format: 'jwk' }) as {
      kty: 'EC';
      crv: 'P-256';
      x: string;
      y: string;
    };
    const nodePrivJwk = nodePair.privateKey.export({ format: 'jwk' });
    const nodeSig = nodeSign('sha256', Buffer.from(canonical, 'utf8'), {
      key: createPrivateKey({ key: nodePrivJwk, format: 'jwk' }),
      dsaEncoding: 'ieee-p1363',
    }).toString('base64url');

    expect(
      verifyRequestSignature({
        ...req,
        signature: nodeSig,
        publicKey: { kty: 'EC', crv: 'P-256', x: nodePubJwk.x, y: nodePubJwk.y },
      }),
    ).toBe(true);
  });

  it('builds and parses DPoP header v1.<deviceId>.<timestampMs>.<nonce>.<signature>', () => {
    const kp = generateDeviceKeyPair();
    const header = createDpopHeader({
      deviceId: 'dev_123',
      method: 'GET',
      path: '/ws',
      body: '',
      privateKey: kp.privateKeyJwk,
      timestampMs: 1730000022222,
      nonce: 'nonce_42',
    });

    const parsed = parseDpopHeader(header);
    expect(parsed).not.toBeNull();
    expect(parsed!.version).toBe('v1');
    expect(parsed!.deviceId).toBe('dev_123');
    expect(parsed!.timestampMs).toBe(1730000022222);
    expect(parsed!.nonce).toBe('nonce_42');
    expect(
      verifyRequestSignature({
        method: 'GET',
        path: '/ws',
        timestampMs: parsed!.timestampMs,
        nonce: parsed!.nonce,
        body: '',
        signature: parsed!.signature,
        publicKey: kp.publicKey,
      }),
    ).toBe(true);

    expect(buildDpopHeader(parsed!)).toBe(header);
    expect(parseDpopHeader('v2.dev.123.n.sig')).toBeNull();
    expect(parseDpopHeader('v1.dev.notanumber.n.sig')).toBeNull();
    expect(parseDpopHeader('v1.only.three')).toBeNull();
  });
});
