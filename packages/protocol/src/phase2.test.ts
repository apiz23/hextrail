import { describe, expect, it } from 'vitest';
import {
  isPairExchangeRequest,
  isPairExchangeResponse,
  isPairPollRequest,
  isPairPollResponse,
  parsePairExchangeRequest,
  parsePairExchangeResponse,
  parsePairPollRequest,
  parsePairPollResponse,
  ProtocolParseError,
} from './index.js';

describe('Phase 2 pairing DTO schemas', () => {
  const pubKey = {
    kty: 'EC' as const,
    crv: 'P-256' as const,
    x: 'abc_DEF-123',
    y: 'xyz-456',
  };

  it('validates exchange request/response', () => {
    const req = { pairToken: 'tok_abc', deviceName: 'iPhone 17', devicePubKey: pubKey };
    expect(isPairExchangeRequest(req)).toBe(true);
    expect(parsePairExchangeRequest(req)).toEqual(req);
    expect(isPairExchangeRequest({ ...req, deviceName: '' })).toBe(false);
    expect(isPairExchangeRequest({ ...req, deviceName: 'x'.repeat(65) })).toBe(false);
    expect(isPairExchangeRequest({ ...req, devicePubKey: { ...pubKey, kty: 'RSA' } })).toBe(false);

    const res = {
      pairingId: 'pair_1',
      pollToken: 'poll_secret',
      sasCode: '0421',
      expiresAt: 1797314700000,
    };
    expect(isPairExchangeResponse(res)).toBe(true);
    expect(parsePairExchangeResponse(res)).toEqual(res);
    expect(isPairExchangeResponse({ ...res, sasCode: '421' })).toBe(false);
    expect(isPairExchangeResponse({ ...res, sasCode: '12a4' })).toBe(false);
    expect(() => parsePairExchangeResponse({ ...res, expiresAt: -1 })).toThrow(ProtocolParseError);
  });

  it('validates poll request and all poll response states', () => {
    const req = { pairingId: 'pair_1', pollToken: 'poll_secret' };
    expect(isPairPollRequest(req)).toBe(true);
    expect(parsePairPollRequest(req)).toEqual(req);
    expect(() => parsePairPollRequest({ pairingId: '', pollToken: 'x' })).toThrow(
      ProtocolParseError,
    );

    for (const res of [
      { status: 'pending' },
      { status: 'rejected' },
      { status: 'expired' },
      {
        status: 'paired',
        deviceId: 'dev_1',
        bearerToken: 'b'.repeat(64),
        widgetToken: 'w'.repeat(64),
        hostName: 'mac',
      },
    ] as const) {
      expect(isPairPollResponse(res)).toBe(true);
      expect(parsePairPollResponse(res)).toEqual(res);
    }

    expect(isPairPollResponse({ status: 'pending', extra: true })).toBe(true);
    expect(isPairPollResponse({ status: 'paired', deviceId: 'dev_1' })).toBe(false);
    expect(isPairPollResponse({ status: 'unknown' })).toBe(false);
    expect(() => parsePairPollResponse({ status: 'nope' })).toThrow(ProtocolParseError);
  });
});
