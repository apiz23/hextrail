import { createHash, generateKeyPairSync } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  ERROR_CODES,
  PAIR_CONFIRM_STATUSES,
  PAIR_POLL_STATUSES,
  ProtocolParseError,
  adminPairConfirmRequestSchema,
  adminPairConfirmResponseSchema,
  adminPairPendingItemSchema,
  adminPairPendingResponseSchema,
  adminPairStartRequestSchema,
  adminPairStartResponseSchema,
  ed25519PublicJwkSchema,
  isAdminPairConfirmRequest,
  isAdminPairConfirmResponse,
  isAdminPairPendingItem,
  isAdminPairPendingResponse,
  isAdminPairStartRequest,
  isAdminPairStartResponse,
  isEd25519PublicJwk,
  isPairConfirmStatus,
  isPairExchangePending,
  isPairExchangeRequest,
  isPairPollResponse,
  isPairPollStatus,
  isProtocolParseError,
  isT3PairPayload,
  pairExchangePendingSchema,
  pairExchangeRequestSchema,
  pairPollResponseSchema,
  parseAdminPairConfirmRequest,
  parseAdminPairConfirmRequestJson,
  parseAdminPairConfirmResponse,
  parseAdminPairPendingResponse,
  parseAdminPairStartRequest,
  parseAdminPairStartResponse,
  parsePairExchangePending,
  parsePairExchangeRequest,
  parsePairExchangeRequestJson,
  parsePairPollResponse,
  parsePairPollResponseJson,
  parseT3PairPayload,
  safeParseAdminPairConfirmRequest,
  safeParseAdminPairConfirmResponse,
  safeParseAdminPairPendingResponse,
  safeParseAdminPairStartRequest,
  safeParseAdminPairStartResponse,
  safeParsePairExchangePending,
  safeParsePairExchangeRequest,
  safeParsePairPollResponse,
  safeParseT3PairPayload,
  t3PairPayloadSchema,
  type AdminPairConfirmRequest,
  type AdminPairConfirmResponse,
  type AdminPairPendingResponse,
  type AdminPairStartRequest,
  type AdminPairStartResponse,
  type Ed25519PublicJwk,
  type PairExchangePending,
  type PairExchangeRequest,
  type PairPollResponse,
  type T3PairPayload,
} from './index.js';

const sampleEd25519 = (() => {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const pub = publicKey.export({ format: 'jwk' }) as { kty: 'OKP'; crv: 'Ed25519'; x: string };
  const priv = privateKey.export({ format: 'jwk' }) as {
    kty: 'OKP';
    crv: 'Ed25519';
    x: string;
    d: string;
  };
  return {
    publicJwk: { kty: pub.kty, crv: pub.crv, x: pub.x } satisfies Ed25519PublicJwk,
    privateJwk: priv,
  };
})();

const sampleFp = `sha256:${createHash('sha256').update('sample-spki-der').digest('base64url')}`;
const sampleToken = createHash('sha256').update('sample-pair-token').digest('base64url');

function makeNonCanonical43(valid43: string): string {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  const last = valid43.slice(-1);
  const idx = alphabet.indexOf(last);
  return valid43.slice(0, -1) + alphabet[idx ^ 1]!;
}

describe('Phase 2 pairing enums and Ed25519 public JWK schema', () => {
  it('validates pairing status enums and rejects unknown values', () => {
    for (const s of PAIR_POLL_STATUSES) expect(isPairPollStatus(s)).toBe(true);
    for (const s of PAIR_CONFIRM_STATUSES) expect(isPairConfirmStatus(s)).toBe(true);

    expect(isPairPollStatus('cancelled')).toBe(false);
    expect(isPairConfirmStatus('pending')).toBe(false);
    expect(isPairConfirmStatus('expired')).toBe(false);
  });

  it('validates Ed25519 OKP public JWK and rejects wrong key types, non-canonical x, and private keys', () => {
    expect(isEd25519PublicJwk(sampleEd25519.publicJwk)).toBe(true);
    expect(ed25519PublicJwkSchema.parse(sampleEd25519.publicJwk)).toEqual(sampleEd25519.publicJwk);

    const invalidJwks: unknown[] = [
      null,
      {},
      { kty: 'EC', crv: 'P-256', x: sampleEd25519.publicJwk.x },
      { kty: 'OKP', crv: 'X25519', x: sampleEd25519.publicJwk.x },
      { kty: 'OKP', crv: 'Ed25519', x: 'too-short' },
      { kty: 'OKP', crv: 'Ed25519', x: makeNonCanonical43(sampleEd25519.publicJwk.x) },
      // Must reject private key material `d`
      sampleEd25519.privateJwk,
      { ...sampleEd25519.publicJwk, d: '' },
      { ...sampleEd25519.publicJwk, d: null },
    ];
    for (const bad of invalidJwks) {
      expect(isEd25519PublicJwk(bad)).toBe(false);
      expect(ed25519PublicJwkSchema.safeParse(bad).success).toBe(false);
    }
  });
});

describe('t3PairPayloadSchema', () => {
  const validWithLan: T3PairPayload = {
    ts: 'https://100.88.12.4:8443',
    lan: 'https://mbp.local:8443',
    fp: sampleFp,
    tok: sampleToken,
  };

  it('accepts valid payloads with lan, without lan, and with lan: null', () => {
    expect(isT3PairPayload(validWithLan)).toBe(true);
    expect(parseT3PairPayload(validWithLan)).toEqual(validWithLan);
    expect(safeParseT3PairPayload(validWithLan).ok).toBe(true);

    const withoutLan: T3PairPayload = {
      ts: 'https://100.88.12.4:8443',
      fp: sampleFp,
      tok: sampleToken,
    };
    expect(t3PairPayloadSchema.parse(withoutLan)).toEqual(withoutLan);

    const withNullLan: T3PairPayload = {
      ts: 'https://[::1]:8443',
      lan: null,
      fp: sampleFp,
      tok: sampleToken,
    };
    expect(t3PairPayloadSchema.parse(withNullLan)).toEqual(withNullLan);
  });

  it('rejects non-https URLs, userinfo, bad fp, bad tok, and smuggling URLs', () => {
    const nonCanonFp = 'sha256:' + makeNonCanonical43(sampleFp.slice('sha256:'.length));
    const badPayloads: unknown[] = [
      null,
      { ...validWithLan, ts: 'http://100.88.12.4:8443' },
      { ...validWithLan, ts: 'https://user:pass@100.88.12.4:8443' },
      { ...validWithLan, ts: 'https://0.0.0.0:8443' },
      { ...validWithLan, ts: 'https://100.88.12.4:8443/path' },
      { ...validWithLan, ts: 'https://100.88.12.4:8443?q=1' },
      { ...validWithLan, ts: 'https://100.88.12.4:8443#hash' },
      { ...validWithLan, lan: 'http://mbp.local:8443' },
      { ...validWithLan, lan: '' },
      { ...validWithLan, fp: 'sha256:invalid' },
      { ...validWithLan, fp: nonCanonFp },
      { ...validWithLan, tok: 'short' },
      { ...validWithLan, tok: 'bad token with spaces '.padEnd(40, 'a') },
    ];

    for (const bad of badPayloads) {
      expect(isT3PairPayload(bad)).toBe(false);
      expect(() => parseT3PairPayload(bad)).toThrow(ProtocolParseError);
      expect(safeParseT3PairPayload(bad).ok).toBe(false);
    }
  });
});

describe('pairExchangeRequestSchema & pairExchangePendingSchema', () => {
  const validExchange: PairExchangeRequest = {
    pairToken: sampleToken,
    deviceName: 'iPhone 16 Pro',
    devicePubKey: sampleEd25519.publicJwk,
  };

  const validPending: PairExchangePending = {
    requestId: 'req_01JXYZ',
    sasCode: '4821',
    expiresAt: 1_797_314_760_000,
  };

  it('validates and parses pair exchange request and pending response', () => {
    expect(isPairExchangeRequest(validExchange)).toBe(true);
    expect(pairExchangeRequestSchema.parse(validExchange)).toEqual(validExchange);
    expect(parsePairExchangeRequest(validExchange)).toEqual(validExchange);
    expect(parsePairExchangeRequestJson(JSON.stringify(validExchange))).toEqual(validExchange);
    expect(safeParsePairExchangeRequest(validExchange).ok).toBe(true);

    // 1-char and 64-char device names are allowed
    expect(isPairExchangeRequest({ ...validExchange, deviceName: 'A' })).toBe(true);
    expect(isPairExchangeRequest({ ...validExchange, deviceName: 'x'.repeat(64) })).toBe(true);

    expect(isPairExchangePending(validPending)).toBe(true);
    expect(pairExchangePendingSchema.parse(validPending)).toEqual(validPending);
    expect(parsePairExchangePending(validPending)).toEqual(validPending);
    expect(safeParsePairExchangePending(validPending).ok).toBe(true);
  });

  it('rejects malformed pair exchange requests and pending payloads', () => {
    const badRequests: unknown[] = [
      null,
      { ...validExchange, pairToken: 'short' },
      { ...validExchange, deviceName: '' },
      { ...validExchange, deviceName: '   ' },
      { ...validExchange, deviceName: 'x'.repeat(65) },
      { ...validExchange, deviceName: 'iPhone\nInjected' },
      { ...validExchange, devicePubKey: sampleEd25519.privateJwk },
      { ...validExchange, devicePubKey: { kty: 'RSA', n: 'abc', e: 'AQAB' } },
    ];
    for (const bad of badRequests) {
      expect(isPairExchangeRequest(bad)).toBe(false);
      expect(() => parsePairExchangeRequest(bad)).toThrow(ProtocolParseError);
      expect(safeParsePairExchangeRequest(bad).ok).toBe(false);
    }

    // Invalid JSON must not leak pair token secrets
    try {
      parsePairExchangeRequestJson('{"pairToken":"SECRET_PAIR_TOKEN_123456", bad');
      expect.unreachable('should throw');
    } catch (err) {
      expect(isProtocolParseError(err)).toBe(true);
      if (isProtocolParseError(err)) {
        expect(err.code).toBe(ERROR_CODES.BAD_REQUEST);
        expect(err.message).not.toContain('SECRET_PAIR_TOKEN_123456');
      }
    }

    const badPending: unknown[] = [
      null,
      { ...validPending, requestId: '' },
      { ...validPending, sasCode: '123' },
      { ...validPending, sasCode: '12345' },
      { ...validPending, sasCode: 'abcd' },
      { ...validPending, expiresAt: -1 },
      { ...validPending, expiresAt: 12.5 },
    ];
    for (const bad of badPending) {
      expect(isPairExchangePending(bad)).toBe(false);
      expect(() => parsePairExchangePending(bad)).toThrow(ProtocolParseError);
      expect(safeParsePairExchangePending(bad).ok).toBe(false);
    }
  });
});

describe('pairPollResponseSchema (discriminated union)', () => {
  const validResponses: PairPollResponse[] = [
    { status: 'pending' },
    {
      status: 'approved',
      deviceId: 'dev_01JXYZ',
      bearerToken: 'bearer_token_value',
      widgetToken: 'widget_token_value',
      hostName: 'ocgt-mbp',
    },
    { status: 'rejected' },
    { status: 'expired' },
  ];

  it('validates all four discriminated poll response variants', () => {
    for (const res of validResponses) {
      expect(isPairPollResponse(res)).toBe(true);
      expect(pairPollResponseSchema.parse(res)).toEqual(res);
      expect(parsePairPollResponse(res)).toEqual(res);
      expect(parsePairPollResponseJson(JSON.stringify(res))).toEqual(res);
      expect(safeParsePairPollResponse(res).ok).toBe(true);
    }
  });

  it('rejects unknown statuses and incomplete approved responses', () => {
    const badResponses: unknown[] = [
      null,
      {},
      { status: 'unknown' },
      { status: 'approved' },
      {
        status: 'approved',
        deviceId: '',
        bearerToken: 'b',
        widgetToken: 'w',
        hostName: 'h',
      },
      {
        status: 'approved',
        deviceId: 'd',
        bearerToken: '',
        widgetToken: 'w',
        hostName: 'h',
      },
      {
        status: 'approved',
        deviceId: 'd',
        bearerToken: 'b',
        widgetToken: '',
        hostName: 'h',
      },
      {
        status: 'approved',
        deviceId: 'd',
        bearerToken: 'b',
        widgetToken: 'w',
        hostName: '',
      },
    ];
    for (const bad of badResponses) {
      expect(isPairPollResponse(bad)).toBe(false);
      expect(() => parsePairPollResponse(bad)).toThrow(ProtocolParseError);
      expect(safeParsePairPollResponse(bad).ok).toBe(false);
    }
    expect(() => parsePairPollResponseJson('{bad')).toThrow(ProtocolParseError);
  });
});

describe('Admin pairing schemas (start, pending, confirm)', () => {
  const validStartReq: AdminPairStartRequest = {
    tailscaleUrl: 'https://100.88.12.4:8443',
    lanUrl: 'https://mbp.local:8443',
  };

  const validStartRes: AdminPairStartResponse = {
    pairingId: 'pair_01',
    qrUrl: `t3pair://v1?ts=https%3A%2F%2F100.88.12.4%3A8443&fp=${encodeURIComponent(sampleFp)}&tok=${sampleToken}`,
    sasCode: '0042',
    expiresAt: 1_797_314_760_000,
    fingerprint: sampleFp,
  };

  const validPendingRes: AdminPairPendingResponse = {
    pending: [
      {
        requestId: 'req_01',
        deviceName: 'Pixel 9 Pro',
        sasCode: '0042',
        createdAt: 1_797_314_700_000,
        expiresAt: 1_797_314_760_000,
      },
    ],
  };

  const validConfirmReq: AdminPairConfirmRequest = {
    requestId: 'req_01',
    approve: true,
  };

  const validConfirmRes: AdminPairConfirmResponse = {
    resolved: true,
    status: 'approved',
  };

  it('validates all admin pairing request and response payloads', () => {
    expect(isAdminPairStartRequest({})).toBe(true);
    expect(isAdminPairStartRequest(validStartReq)).toBe(true);
    expect(adminPairStartRequestSchema.parse(validStartReq)).toEqual(validStartReq);
    expect(parseAdminPairStartRequest(validStartReq)).toEqual(validStartReq);
    expect(safeParseAdminPairStartRequest({}).ok).toBe(true);

    expect(isAdminPairStartResponse(validStartRes)).toBe(true);
    expect(adminPairStartResponseSchema.parse(validStartRes)).toEqual(validStartRes);
    expect(parseAdminPairStartResponse(validStartRes)).toEqual(validStartRes);
    expect(safeParseAdminPairStartResponse(validStartRes).ok).toBe(true);

    expect(isAdminPairPendingItem(validPendingRes.pending[0])).toBe(true);
    expect(adminPairPendingItemSchema.parse(validPendingRes.pending[0])).toEqual(
      validPendingRes.pending[0],
    );
    expect(isAdminPairPendingResponse(validPendingRes)).toBe(true);
    expect(isAdminPairPendingResponse({ pending: [] })).toBe(true);
    expect(adminPairPendingResponseSchema.parse(validPendingRes)).toEqual(validPendingRes);
    expect(parseAdminPairPendingResponse(validPendingRes)).toEqual(validPendingRes);
    expect(safeParseAdminPairPendingResponse(validPendingRes).ok).toBe(true);

    expect(isAdminPairConfirmRequest(validConfirmReq)).toBe(true);
    expect(adminPairConfirmRequestSchema.parse(validConfirmReq)).toEqual(validConfirmReq);
    expect(parseAdminPairConfirmRequest(validConfirmReq)).toEqual(validConfirmReq);
    expect(parseAdminPairConfirmRequestJson(JSON.stringify(validConfirmReq))).toEqual(
      validConfirmReq,
    );
    expect(safeParseAdminPairConfirmRequest({ requestId: 'req_01', approve: false }).ok).toBe(true);

    expect(isAdminPairConfirmResponse(validConfirmRes)).toBe(true);
    expect(adminPairConfirmResponseSchema.parse(validConfirmRes)).toEqual(validConfirmRes);
    expect(parseAdminPairConfirmResponse({ resolved: true, status: 'rejected' })).toEqual({
      resolved: true,
      status: 'rejected',
    });
    expect(safeParseAdminPairConfirmResponse(validConfirmRes).ok).toBe(true);
  });

  it('rejects malformed admin pairing payloads', () => {
    expect(isAdminPairStartRequest({ tailscaleUrl: 'http://127.0.0.1:8443' })).toBe(false);
    expect(() => parseAdminPairStartRequest({ lanUrl: 'https://user@host:8443' })).toThrow(
      ProtocolParseError,
    );

    expect(isAdminPairStartResponse({ ...validStartRes, qrUrl: 'https://evil.example' })).toBe(
      false,
    );
    expect(isAdminPairStartResponse({ ...validStartRes, sasCode: '99' })).toBe(false);
    expect(() =>
      parseAdminPairStartResponse({ ...validStartRes, fingerprint: 'sha256:bad' }),
    ).toThrow(ProtocolParseError);

    expect(
      isAdminPairPendingResponse({
        pending: [{ ...validPendingRes.pending[0], deviceName: '' }],
      }),
    ).toBe(false);
    expect(() => parseAdminPairPendingResponse({ pending: 'none' })).toThrow(ProtocolParseError);

    expect(isAdminPairConfirmRequest({ requestId: '', approve: true })).toBe(false);
    expect(isAdminPairConfirmRequest({ requestId: 'req_01', approve: 'yes' })).toBe(false);
    expect(() => parseAdminPairConfirmRequestJson('{bad')).toThrow(ProtocolParseError);

    expect(isAdminPairConfirmResponse({ resolved: false, status: 'approved' })).toBe(false);
    expect(isAdminPairConfirmResponse({ resolved: true, status: 'pending' })).toBe(false);
    expect(() => parseAdminPairConfirmResponse({ resolved: true, status: 'expired' })).toThrow(
      ProtocolParseError,
    );
  });
});
