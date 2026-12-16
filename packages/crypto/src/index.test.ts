import {
  X509Certificate,
  createHash,
  createPrivateKey,
  generateKeyPairSync,
  sign as nodeSign,
} from 'node:crypto';
import tls from 'node:tls';
import { isDevicePublicKey } from '@hextrail/protocol';
import { describe, expect, it } from 'vitest';
import {
  buildDpopHeader,
  canonicalRequestString,
  computeSpkiFingerprint,
  encodePairingPayload,
  generateDeviceKeyPair,
  generatePairToken,
  generatePollSecret,
  generateSasCode,
  generateTlsMaterial,
  hashPairToken,
  parseDpopHeader,
  parsePairingPayload,
  signRequest,
  verifyRequestSignature,
  verifySpkiFingerprint,
} from './index.js';

const BASE64URL_32_BYTES_RE = /^[A-Za-z0-9_-]{43}$/;
const SHA256_HEX_RE = /^[0-9a-f]{64}$/;
const SPKI_FP_RE = /^sha256:[0-9a-f]{64}$/;
const EMPTY_SHA256 = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';

// NIST P-256 curve order n
const P256_ORDER = BigInt('0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551');

describe('pairing helpers', () => {
  it('generates 32-byte unpadded base64url pair tokens and poll secrets', () => {
    const t1 = generatePairToken();
    const t2 = generatePairToken();
    expect(t1).toMatch(BASE64URL_32_BYTES_RE);
    expect(t2).toMatch(BASE64URL_32_BYTES_RE);
    expect(Buffer.from(t1, 'base64url').length).toBe(32);
    expect(t1).not.toBe(t2);

    const p1 = generatePollSecret();
    const p2 = generatePollSecret();
    expect(p1).toMatch(BASE64URL_32_BYTES_RE);
    expect(Buffer.from(p1, 'base64url').length).toBe(32);
    expect(p1).not.toBe(p2);
  });

  it('hashes pair tokens deterministically with lowercase sha256 hex', () => {
    expect(hashPairToken('')).toBe(EMPTY_SHA256);
    const token = generatePairToken();
    const h1 = hashPairToken(token);
    const h2 = hashPairToken(token);
    expect(h1).toMatch(SHA256_HEX_RE);
    expect(h1).toBe(h2);
    expect(h1).toBe(createHash('sha256').update(token, 'utf8').digest('hex'));
  });

  it('generates 4-digit zero-padded SAS codes', () => {
    const codes = new Set<string>();
    for (let i = 0; i < 200; i += 1) {
      const code = generateSasCode();
      expect(code).toMatch(/^\d{4}$/);
      codes.add(code);
    }
    expect(codes.size).toBeGreaterThan(100);
  });
});

describe('QR pairing payload encode & parse', () => {
  const validFp = `sha256:${'a'.repeat(64)}`;
  const validToken = generatePairToken();

  it('round-trips payload with tsUrl and lanUrl', () => {
    const payload = {
      tsUrl: 'https://100.88.12.4:8443',
      lanUrl: 'https://mbp.local:8443',
      spkiFp: validFp,
      pairToken: validToken,
    };
    const uri = encodePairingPayload(payload);
    expect(uri.startsWith('t3pair://v1?')).toBe(true);
    const parsed = parsePairingPayload(uri);
    expect(parsed).toEqual(payload);
  });

  it('round-trips payload without lanUrl', () => {
    const payload = {
      tsUrl: 'https://100.88.12.4:8443',
      spkiFp: validFp,
      pairToken: validToken,
    };
    const uri = encodePairingPayload(payload);
    expect(uri).not.toContain('lan=');
    const parsed = parsePairingPayload(uri);
    expect(parsed).toEqual(payload);
    expect('lanUrl' in parsed).toBe(false);
  });

  it('accepts trailing slash on t3pair://v1/', () => {
    const uri = encodePairingPayload({
      tsUrl: 'https://100.88.12.4:8443',
      spkiFp: validFp,
      pairToken: validToken,
    }).replace('t3pair://v1?', 't3pair://v1/?');
    const parsed = parsePairingPayload(uri);
    expect(parsed.tsUrl).toBe('https://100.88.12.4:8443');
    expect(parsed.spkiFp).toBe(validFp);
    expect(parsed.pairToken).toBe(validToken);
  });

  it('rejects invalid URIs in parsePairingPayload', () => {
    const base = `ts=${encodeURIComponent('https://100.88.12.4:8443')}&fp=${encodeURIComponent(validFp)}&tok=${encodeURIComponent(validToken)}`;
    const invalidUris = [
      '',
      'not a url',
      `https://v1?${base}`,
      `http://v1?${base}`,
      `t3pair://v2?${base}`,
      `t3pair://v1:8443?${base}`,
      `t3pair://user@v1?${base}`,
      `t3pair://v1/extra?${base}`,
      `t3pair://v1?${base}#fragment`,
      // missing or non-https ts
      `t3pair://v1?fp=${encodeURIComponent(validFp)}&tok=${validToken}`,
      `t3pair://v1?ts=${encodeURIComponent('http://100.88.12.4:8443')}&fp=${encodeURIComponent(validFp)}&tok=${validToken}`,
      `t3pair://v1?ts=${encodeURIComponent('javascript:alert(1)')}&fp=${encodeURIComponent(validFp)}&tok=${validToken}`,
      `t3pair://v1?ts=${encodeURIComponent('https://user:pass@100.88.12.4:8443')}&fp=${encodeURIComponent(validFp)}&tok=${validToken}`,
      // invalid lan
      `t3pair://v1?${base}&lan=`,
      `t3pair://v1?${base}&lan=${encodeURIComponent('http://mbp.local:8443')}`,
      `t3pair://v1?${base}&lan=${encodeURIComponent('https://u:p@mbp.local:8443')}`,
      // bad fp
      `t3pair://v1?ts=${encodeURIComponent('https://100.88.12.4:8443')}&tok=${validToken}`,
      `t3pair://v1?ts=${encodeURIComponent('https://100.88.12.4:8443')}&fp=sha256:${'A'.repeat(64)}&tok=${validToken}`,
      `t3pair://v1?ts=${encodeURIComponent('https://100.88.12.4:8443')}&fp=sha256:${'a'.repeat(63)}&tok=${validToken}`,
      `t3pair://v1?ts=${encodeURIComponent('https://100.88.12.4:8443')}&fp=sha512:${'a'.repeat(64)}&tok=${validToken}`,
      // missing/empty/whitespace tok
      `t3pair://v1?ts=${encodeURIComponent('https://100.88.12.4:8443')}&fp=${encodeURIComponent(validFp)}`,
      `t3pair://v1?ts=${encodeURIComponent('https://100.88.12.4:8443')}&fp=${encodeURIComponent(validFp)}&tok=`,
      `t3pair://v1?ts=${encodeURIComponent('https://100.88.12.4:8443')}&fp=${encodeURIComponent(validFp)}&tok=%20`,
      // duplicate parameters
      `t3pair://v1?${base}&ts=${encodeURIComponent('https://evil.example')}`,
      `t3pair://v1?${base}&fp=${encodeURIComponent(validFp)}`,
    ];

    for (const uri of invalidUris) {
      expect(() => parsePairingPayload(uri), `expected throw for: ${uri}`).toThrow(Error);
    }
  });

  it('rejects invalid payloads in encodePairingPayload', () => {
    expect(() =>
      encodePairingPayload({
        tsUrl: 'http://100.88.12.4:8443',
        spkiFp: validFp,
        pairToken: validToken,
      }),
    ).toThrow(Error);

    expect(() =>
      encodePairingPayload({
        tsUrl: 'https://100.88.12.4:8443',
        lanUrl: 'http://mbp.local:8443',
        spkiFp: validFp,
        pairToken: validToken,
      }),
    ).toThrow(Error);

    expect(() =>
      encodePairingPayload({
        tsUrl: 'https://100.88.12.4:8443',
        lanUrl: '',
        spkiFp: validFp,
        pairToken: validToken,
      }),
    ).toThrow(Error);

    expect(() =>
      encodePairingPayload({
        tsUrl: 'https://100.88.12.4:8443',
        spkiFp: 'sha256:nothex',
        pairToken: validToken,
      }),
    ).toThrow(Error);

    expect(() =>
      encodePairingPayload({
        tsUrl: 'https://100.88.12.4:8443',
        spkiFp: validFp,
        pairToken: '',
      }),
    ).toThrow(Error);
  });
});

describe('SPKI fingerprint', () => {
  it('computes and verifies SPKI fingerprint from PEM cert', () => {
    const tlsMat = generateTlsMaterial({ commonName: 'spki-test.local' });
    const fp = computeSpkiFingerprint(tlsMat.certPem);
    expect(fp).toMatch(SPKI_FP_RE);
    expect(fp).toBe(tlsMat.spkiFp);
    expect(verifySpkiFingerprint(tlsMat.certPem, fp)).toBe(true);

    // Flip last hex char
    const lastChar = fp.at(-1) === '0' ? '1' : '0';
    const tamperedFp = `${fp.slice(0, -1)}${lastChar}`;
    expect(verifySpkiFingerprint(tlsMat.certPem, tamperedFp)).toBe(false);

    // Different cert does not match
    const other = generateTlsMaterial({ commonName: 'other.local' });
    expect(verifySpkiFingerprint(other.certPem, fp)).toBe(false);
  });

  it('fails closed on malformed certs or fingerprints', () => {
    const tlsMat = generateTlsMaterial({ commonName: 'spki-fail.local' });
    expect(() => computeSpkiFingerprint('not a pem')).toThrow();
    expect(verifySpkiFingerprint('not a pem', tlsMat.spkiFp)).toBe(false);
    expect(verifySpkiFingerprint(tlsMat.certPem, '')).toBe(false);
    expect(verifySpkiFingerprint(tlsMat.certPem, tlsMat.spkiFp.toUpperCase())).toBe(false);
    expect(verifySpkiFingerprint(tlsMat.certPem, `sha512:${'0'.repeat(64)}`)).toBe(false);
  });
});

describe('device keypair JWK + canonical request + DPoP ECDSA P-256', () => {
  it('generates valid EC P-256 JWK keypairs matching @hextrail/protocol DevicePublicKey', () => {
    const kp1 = generateDeviceKeyPair();
    const kp2 = generateDeviceKeyPair();

    expect(isDevicePublicKey(kp1.publicKey)).toBe(true);
    expect(kp1.publicKey.kty).toBe('EC');
    expect(kp1.publicKey.crv).toBe('P-256');
    expect(kp1.publicKey.x).toMatch(BASE64URL_32_BYTES_RE);
    expect(kp1.publicKey.y).toMatch(BASE64URL_32_BYTES_RE);
    expect('d' in kp1.publicKey).toBe(false);

    expect(kp1.privateKeyJwk.kty).toBe('EC');
    expect(kp1.privateKeyJwk.crv).toBe('P-256');
    expect(kp1.privateKeyJwk.x).toBe(kp1.publicKey.x);
    expect(kp1.privateKeyJwk.y).toBe(kp1.publicKey.y);
    expect(kp1.privateKeyJwk.d).toMatch(BASE64URL_32_BYTES_RE);

    expect(kp1.publicKey.x).not.toBe(kp2.publicKey.x);
  });

  it('builds the exact 5-line canonical request string', () => {
    const canonicalEmpty = canonicalRequestString({
      method: 'get',
      path: '/ws',
      timestampMs: 1700000000123,
      nonce: 'nonce-1',
    });
    expect(canonicalEmpty).toBe(`GET\n/ws\n1700000000123\nnonce-1\n${EMPTY_SHA256}`);
    expect(canonicalEmpty.split('\n')).toHaveLength(5);
    expect(canonicalEmpty.endsWith('\n')).toBe(false);

    const payload = '{"text":"héllo"}';
    const expectedBodyHash = createHash('sha256').update(payload, 'utf8').digest('hex');
    const canonicalStr = canonicalRequestString({
      method: 'post',
      path: '/api/threads?limit=10',
      timestampMs: 1700000000456,
      nonce: 'nonce-2',
      body: payload,
    });
    expect(canonicalStr).toBe(
      `POST\n/api/threads?limit=10\n1700000000456\nnonce-2\n${expectedBodyHash}`,
    );

    // Sliced Uint8Array with non-zero byteOffset matches identical string body
    const raw = Buffer.from(`prefix${payload}suffix`, 'utf8');
    const slice = new Uint8Array(
      raw.buffer,
      raw.byteOffset + 6,
      Buffer.byteLength(payload, 'utf8'),
    );
    const canonicalBytes = canonicalRequestString({
      method: 'POST',
      path: '/api/threads?limit=10',
      timestampMs: 1700000000456,
      nonce: 'nonce-2',
      body: slice,
    });
    expect(canonicalBytes).toBe(canonicalStr);
  });

  it('signs and verifies raw 64-byte IEEE P1363 base64url signatures, including high-S/low-S interop', () => {
    const { publicKey, privateKeyJwk } = generateDeviceKeyPair();
    const req = {
      method: 'POST',
      path: '/api/threads?foo=bar',
      timestampMs: 1700000000789,
      nonce: generatePollSecret(),
      body: JSON.stringify({ hello: 'world' }),
    };

    const signature = signRequest({ ...req, privateKeyJwk });
    expect(signature).toMatch(/^[A-Za-z0-9_-]{86}$/);
    const sigBytes = Buffer.from(signature, 'base64url');
    expect(sigBytes.length).toBe(64);

    // Verifies with DevicePublicKey and with full privateKeyJwk (which is a JsonWebKey)
    expect(verifyRequestSignature({ ...req, signature, publicKey })).toBe(true);
    expect(verifyRequestSignature({ ...req, signature, publicKey: privateKeyJwk })).toBe(true);
    // Method case-insensitivity (canonicalized to uppercase)
    expect(verifyRequestSignature({ ...req, method: 'post', signature, publicKey })).toBe(true);

    // Negate S modulo P-256 order (converts low-S <-> high-S) and ensure it still verifies
    const rBytes = sigBytes.subarray(0, 32);
    const s = BigInt(`0x${sigBytes.subarray(32, 64).toString('hex')}`);
    const altS = P256_ORDER - s;
    const altSBytes = Buffer.from(altS.toString(16).padStart(64, '0'), 'hex');
    const altSig = Buffer.concat([rBytes, altSBytes]).toString('base64url');
    expect(altSig).not.toBe(signature);
    expect(verifyRequestSignature({ ...req, signature: altSig, publicKey })).toBe(true);
  });

  it('rejects tampered request fields, replayed params, wrong keys, and malformed signatures', () => {
    const kpA = generateDeviceKeyPair();
    const kpB = generateDeviceKeyPair();
    const req = {
      method: 'POST',
      path: '/api/threads/1',
      timestampMs: 1700000001000,
      nonce: 'n-abc',
      body: '{"ok":true}',
    };
    const sig = signRequest({ ...req, privateKeyJwk: kpA.privateKeyJwk });

    // Tampered request components (including replay with different nonce/timestamp/path)
    expect(verifyRequestSignature({ ...req, method: 'GET', signature: sig, publicKey: kpA.publicKey })).toBe(false);
    expect(verifyRequestSignature({ ...req, path: '/api/threads/2', signature: sig, publicKey: kpA.publicKey })).toBe(false);
    expect(verifyRequestSignature({ ...req, timestampMs: req.timestampMs + 1, signature: sig, publicKey: kpA.publicKey })).toBe(false);
    expect(verifyRequestSignature({ ...req, nonce: 'n-def', signature: sig, publicKey: kpA.publicKey })).toBe(false);
    expect(verifyRequestSignature({ ...req, body: '{"ok":false}', signature: sig, publicKey: kpA.publicKey })).toBe(false);
    expect(verifyRequestSignature({ ...req, body: undefined, signature: sig, publicKey: kpA.publicKey })).toBe(false);

    // Wrong key
    expect(verifyRequestSignature({ ...req, signature: sig, publicKey: kpB.publicKey })).toBe(false);

    // Bit-flipped signature
    const rawSig = Buffer.from(sig, 'base64url');
    rawSig[0] = rawSig[0]! ^ 0x01;
    expect(
      verifyRequestSignature({ ...req, signature: rawSig.toString('base64url'), publicKey: kpA.publicKey }),
    ).toBe(false);

    // DER-encoded signature instead of IEEE P1363 must fail
    const derSig = nodeSign('sha256', Buffer.from(canonicalRequestString(req), 'utf8'), {
      key: createPrivateKey({ key: kpA.privateKeyJwk, format: 'jwk' }),
      dsaEncoding: 'der',
    }).toString('base64url');
    expect(verifyRequestSignature({ ...req, signature: derSig, publicKey: kpA.publicKey })).toBe(false);

    // Malformed / padded / wrong-length signatures
    expect(verifyRequestSignature({ ...req, signature: '', publicKey: kpA.publicKey })).toBe(false);
    expect(verifyRequestSignature({ ...req, signature: `${sig}==`, publicKey: kpA.publicKey })).toBe(false);
    expect(verifyRequestSignature({ ...req, signature: sig.slice(0, -1), publicKey: kpA.publicKey })).toBe(false);
    // Non-canonical trailing bits in 86th base64url char
    const nonCanonicalSig = `${sig.slice(0, 85)}B`;
    if (nonCanonicalSig !== sig) {
      expect(
        verifyRequestSignature({ ...req, signature: nonCanonicalSig, publicKey: kpA.publicKey }),
      ).toBe(false);
    }

    // Non-P-256 key rejected
    const p384 = generateKeyPairSync('ec', { namedCurve: 'P-384' });
    const p384Pub = p384.publicKey.export({ format: 'jwk' });
    const p384Priv = p384.privateKey.export({ format: 'jwk' });
    expect(() => signRequest({ ...req, privateKeyJwk: p384Priv })).toThrow(Error);
    expect(verifyRequestSignature({ ...req, signature: sig, publicKey: p384Pub })).toBe(false);
  });

  it('builds and parses DPoP headers strictly', () => {
    const { privateKeyJwk, publicKey } = generateDeviceKeyPair();
    const timestampMs = 1700000009999;
    const nonce = 'nonce_42';
    const deviceId = 'dev_01';
    const sig = signRequest({
      method: 'GET',
      path: '/ws',
      timestampMs,
      nonce,
      privateKeyJwk,
    });

    const header = buildDpopHeader({ deviceId, timestampMs, nonce, signature: sig });
    expect(header).toBe(`v1.${deviceId}.${timestampMs}.${nonce}.${sig}`);

    const parsed = parseDpopHeader(header);
    expect(parsed).toEqual({
      version: 'v1',
      deviceId,
      timestampMs,
      nonce,
      signature: sig,
    });
    expect(
      verifyRequestSignature({
        method: 'GET',
        path: '/ws',
        timestampMs: parsed!.timestampMs,
        nonce: parsed!.nonce,
        signature: parsed!.signature,
        publicKey,
      }),
    ).toBe(true);

    // timestampMs = 0 is valid
    expect(parseDpopHeader('v1.dev1.0.n1.sig1')).toEqual({
      version: 'v1',
      deviceId: 'dev1',
      timestampMs: 0,
      nonce: 'n1',
      signature: 'sig1',
    });

    // Malformed headers return null
    const badHeaders = [
      '',
      'v2.dev1.123.n1.sig1',
      'v1.dev1.123.n1',
      'v1.dev1.123.n1.sig1.extra',
      'v1..123.n1.sig1',
      'v1.dev1..n1.sig1',
      'v1.dev1.123..sig1',
      'v1.dev1.123.n1.',
      'v1.dev1.-1.n1.sig1',
      'v1.dev1.12.3.n1.sig1',
      'v1.dev1.0123.n1.sig1',
      'v1.dev1.0x10.n1.sig1',
      'v1.dev1.1e5.n1.sig1',
      'v1.dev1.9007199254740992.n1.sig1',
      'v1.dev1.123.n1.sig1 ',
      ' v1.dev1.123.n1.sig1',
      'v1.dev 1.123.n1.sig1',
    ];
    for (const h of badHeaders) {
      expect(parseDpopHeader(h), `expected null for: ${h}`).toBeNull();
    }

    // buildDpopHeader throws on invalid parts
    expect(() => buildDpopHeader({ deviceId: 'bad.id', timestampMs: 1, nonce: 'n', signature: 's' })).toThrow();
    expect(() => buildDpopHeader({ deviceId: 'dev', timestampMs: -1, nonce: 'n', signature: 's' })).toThrow();
    expect(() => buildDpopHeader({ deviceId: 'dev', timestampMs: 1.5, nonce: 'n', signature: 's' })).toThrow();
    expect(() => buildDpopHeader({ deviceId: 'dev', timestampMs: 1, nonce: '', signature: 's' })).toThrow();
  });
});

describe('pure Node self-signed TLS material generator', () => {
  it('generates a valid ECDSA P-256 X.509 cert with CN, DNS/IP SANs, validity, and SPKI fp', () => {
    const { certPem, keyPem, spkiFp } = generateTlsMaterial({
      commonName: 'ocgt-mbp.local',
      dnsNames: ['localhost', 'ocgt-mbp.local'],
      ipAddresses: ['127.0.0.1', '100.88.12.4', '::1', '::ffff:127.0.0.1', 'fe80::1'],
      validDays: 90,
    });

    expect(certPem).toContain('-----BEGIN CERTIFICATE-----');
    expect(keyPem).toContain('-----BEGIN PRIVATE KEY-----');
    expect(spkiFp).toMatch(SPKI_FP_RE);
    expect(spkiFp).toBe(computeSpkiFingerprint(certPem));
    expect(verifySpkiFingerprint(certPem, spkiFp)).toBe(true);

    const cert = new X509Certificate(certPem);
    const privKey = createPrivateKey(keyPem);

    expect(cert.subject).toBe('CN=ocgt-mbp.local');
    expect(cert.issuer).toBe('CN=ocgt-mbp.local');
    expect(cert.verify(cert.publicKey)).toBe(true);
    expect(cert.checkPrivateKey(privKey)).toBe(true);
    expect(cert.publicKey.asymmetricKeyType).toBe('ec');
    expect(cert.publicKey.asymmetricKeyDetails?.namedCurve).toBe('prime256v1');

    expect(cert.checkHost('localhost')).toBe('localhost');
    expect(cert.checkHost('ocgt-mbp.local')).toBe('ocgt-mbp.local');
    expect(cert.checkHost('evil.example')).toBeUndefined();

    expect(cert.checkIP('127.0.0.1')).toBe('127.0.0.1');
    expect(cert.checkIP('100.88.12.4')).toBe('100.88.12.4');
    expect(cert.checkIP('::1')).toBe('::1');
    expect(cert.checkIP('fe80::1')).toBe('fe80::1');
    expect(cert.checkIP('192.168.1.99')).toBeUndefined();

    const durationDays = (cert.validToDate.getTime() - cert.validFromDate.getTime()) / (24 * 60 * 60 * 1000);
    expect(durationDays).toBeGreaterThan(89.9);
    expect(durationDays).toBeLessThan(90.1);

    // Accepted by tls.createSecureContext
    const ctx = tls.createSecureContext({ cert: certPem, key: keyPem });
    expect(ctx).toBeDefined();
  });

  it('works without SANs and supports GeneralizedTime beyond 2050', () => {
    const { certPem, keyPem } = generateTlsMaterial({
      commonName: 'long-lived.local',
      validDays: 365 * 40,
    });
    const cert = new X509Certificate(certPem);
    expect(cert.verify(cert.publicKey)).toBe(true);
    expect(cert.validToDate.getUTCFullYear()).toBeGreaterThanOrEqual(2050);
    expect(tls.createSecureContext({ cert: certPem, key: keyPem })).toBeDefined();
  });

  it('completes a real loopback TLS server/client handshake with SPKI pin verification', async () => {
    const { certPem, keyPem, spkiFp } = generateTlsMaterial({
      commonName: 'localhost',
      dnsNames: ['localhost'],
      ipAddresses: ['127.0.0.1'],
    });

    const server = tls.createServer({ cert: certPem, key: keyPem }, (socket) => {
      socket.end('pong');
    });

    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', () => resolve());
    });

    try {
      const addr = server.address();
      if (!addr || typeof addr === 'string') {
        throw new Error('unexpected server address');
      }

      // 1. Handshake trusting the self-signed cert as CA + verifying peer SPKI
      const response1 = await new Promise<{ body: string; peerFp: string }>((resolve, reject) => {
        const socket = tls.connect(
          {
            host: '127.0.0.1',
            port: addr.port,
            ca: certPem,
            servername: 'localhost',
          },
          () => {
            const peerCert = socket.getPeerX509Certificate();
            if (!peerCert) {
              socket.destroy();
              reject(new Error('missing peer X509Certificate'));
              return;
            }
            const peerFp = computeSpkiFingerprint(peerCert.toString());
            let body = '';
            socket.setEncoding('utf8');
            socket.on('data', (chunk) => {
              body += chunk;
            });
            socket.on('end', () => resolve({ body, peerFp }));
          },
        );
        socket.on('error', reject);
      });

      expect(response1.body).toBe('pong');
      expect(response1.peerFp).toBe(spkiFp);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('rejects invalid TLS generator inputs', () => {
    expect(() => generateTlsMaterial({ commonName: '' })).toThrow();
    expect(() => generateTlsMaterial({ commonName: 'ok', validDays: 0 })).toThrow();
    expect(() => generateTlsMaterial({ commonName: 'ok', validDays: -5 })).toThrow();
    expect(() => generateTlsMaterial({ commonName: 'ok', validDays: Number.NaN })).toThrow();
    expect(() => generateTlsMaterial({ commonName: 'ok', dnsNames: [''] })).toThrow();
    expect(() => generateTlsMaterial({ commonName: 'ok', dnsNames: ['bad host'] })).toThrow();
    expect(() => generateTlsMaterial({ commonName: 'ok', dnsNames: ['ümlaut.local'] })).toThrow();
    expect(() => generateTlsMaterial({ commonName: 'ok', ipAddresses: ['999.0.0.1'] })).toThrow();
    expect(() => generateTlsMaterial({ commonName: 'ok', ipAddresses: ['010.0.0.1'] })).toThrow();
    expect(() => generateTlsMaterial({ commonName: 'ok', ipAddresses: ['1.2.3'] })).toThrow();
    expect(() => generateTlsMaterial({ commonName: 'ok', ipAddresses: ['1::2::3'] })).toThrow();
    expect(() => generateTlsMaterial({ commonName: 'ok', ipAddresses: ['127.0.0.1::1'] })).toThrow();
    expect(() => generateTlsMaterial({ commonName: 'ok', ipAddresses: ['gggg::1'] })).toThrow();
  });
});
