import { describe, expect, it } from 'vitest';
import { generateDeviceKeyPair } from './dpop.js';
import {
  exchangePairingToken,
  PairingClientError,
  pollUntilPaired,
  type FetchLike,
} from './pairing-client.js';

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('pairing-client', () => {
  it('exchanges pairing token and parses valid PairExchangeResponse', async () => {
    const kp = generateDeviceKeyPair();
    let capturedUrl = '';
    let capturedBody = '';

    const fetchImpl: FetchLike = async (url, init) => {
      capturedUrl = url;
      capturedBody = String(init?.body ?? '');
      return jsonResponse(202, {
        pairingId: 'pair_01',
        pollToken: 'poll_secret_123',
        sasCode: '4821',
        expiresAt: 1_900_000_000_000,
      });
    };

    const res = await exchangePairingToken({
      baseUrl: 'https://100.88.12.4:8443/',
      pairToken: 'tok_xyz',
      deviceName: 'Test iPhone',
      devicePubKey: kp.publicKey,
      fetchImpl,
    });

    expect(capturedUrl).toBe('https://100.88.12.4:8443/api/pair/exchange');
    expect(JSON.parse(capturedBody)).toEqual({
      pairToken: 'tok_xyz',
      deviceName: 'Test iPhone',
      devicePubKey: kp.publicKey,
    });
    expect(res).toEqual({
      pairingId: 'pair_01',
      pollToken: 'poll_secret_123',
      sasCode: '4821',
      expiresAt: 1_900_000_000_000,
    });
  });

  it('fails closed on 401, 429, and malformed exchange responses', async () => {
    const kp = generateDeviceKeyPair();

    await expect(
      exchangePairingToken({
        baseUrl: 'https://100.88.12.4:8443',
        pairToken: 'bad',
        deviceName: 'Phone',
        devicePubKey: kp.publicKey,
        fetchImpl: async () => jsonResponse(401, { error: 'unauthorized' }),
      }),
    ).rejects.toMatchObject({ code: 'unauthorized', status: 401 });

    await expect(
      exchangePairingToken({
        baseUrl: 'https://100.88.12.4:8443',
        pairToken: 'bad',
        deviceName: 'Phone',
        devicePubKey: kp.publicKey,
        fetchImpl: async () => jsonResponse(429, { error: 'rate_limited' }),
      }),
    ).rejects.toMatchObject({ code: 'rate_limited', status: 429 });

    await expect(
      exchangePairingToken({
        baseUrl: 'https://100.88.12.4:8443',
        pairToken: 'ok',
        deviceName: 'Phone',
        devicePubKey: kp.publicKey,
        fetchImpl: async () =>
          jsonResponse(202, {
            pairingId: 'p1',
            pollToken: 't1',
            sasCode: 'not4',
            expiresAt: 123,
          }),
      }),
    ).rejects.toMatchObject({ code: 'invalid_response' });
  });

  it('polls until paired after pending responses', async () => {
    let calls = 0;
    const responses = [
      { status: 'pending' },
      { status: 'pending' },
      {
        status: 'paired',
        deviceId: 'dev_01',
        bearerToken: 'bearer_abc',
        widgetToken: 'widget_def',
        hostName: 'ocgt-mbp',
      },
    ];

    const res = await pollUntilPaired({
      baseUrl: 'https://100.88.12.4:8443',
      pairingId: 'pair_01',
      pollToken: 'poll_123',
      expiresAt: Date.now() + 60_000,
      intervalMs: 10,
      sleep: async () => {},
      fetchImpl: async () => jsonResponse(200, responses[calls++]!),
    });

    expect(calls).toBe(3);
    expect(res).toEqual({
      status: 'paired',
      deviceId: 'dev_01',
      bearerToken: 'bearer_abc',
      widgetToken: 'widget_def',
      hostName: 'ocgt-mbp',
    });
  });

  it('stops on rejected or expired status and fails closed on 401/429 during poll', async () => {
    const rejected = await pollUntilPaired({
      baseUrl: 'https://100.88.12.4:8443',
      pairingId: 'pair_01',
      pollToken: 'poll_123',
      expiresAt: Date.now() + 60_000,
      sleep: async () => {},
      fetchImpl: async () => jsonResponse(200, { status: 'rejected' }),
    });
    expect(rejected).toEqual({ status: 'rejected' });

    const expired = await pollUntilPaired({
      baseUrl: 'https://100.88.12.4:8443',
      pairingId: 'pair_01',
      pollToken: 'poll_123',
      expiresAt: 1000,
      now: () => 2000,
      fetchImpl: async () => jsonResponse(200, { status: 'pending' }),
    });
    expect(expired).toEqual({ status: 'expired' });

    await expect(
      pollUntilPaired({
        baseUrl: 'https://100.88.12.4:8443',
        pairingId: 'pair_01',
        pollToken: 'wrong',
        expiresAt: Date.now() + 60_000,
        fetchImpl: async () => jsonResponse(401, { error: 'unauthorized' }),
      }),
    ).rejects.toBeInstanceOf(PairingClientError);
  });
});
