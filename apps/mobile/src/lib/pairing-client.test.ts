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

const PAIR_TOKEN = 'pair_token_0123456789abcdefghijklmnopqrstuvwxyz';

describe('pairing-client', () => {
  it('exchanges pairing token and parses valid PairExchangePending', async () => {
    const kp = generateDeviceKeyPair();
    let capturedUrl = '';
    let capturedBody = '';

    const fetchImpl: FetchLike = async (url, init) => {
      capturedUrl = url;
      capturedBody = String(init?.body ?? '');
      return jsonResponse(202, {
        requestId: 'preq_01',
        sasCode: '4821',
        expiresAt: 1_900_000_000_000,
      });
    };

    const res = await exchangePairingToken({
      baseUrl: 'https://100.88.12.4:8443/',
      pairToken: PAIR_TOKEN,
      deviceName: 'Test iPhone',
      devicePubKey: kp.publicKey,
      fetchImpl,
    });

    expect(capturedUrl).toBe('https://100.88.12.4:8443/api/pair/exchange');
    expect(JSON.parse(capturedBody)).toEqual({
      pairToken: PAIR_TOKEN,
      deviceName: 'Test iPhone',
      devicePubKey: kp.publicKey,
    });
    expect(res).toEqual({
      requestId: 'preq_01',
      sasCode: '4821',
      expiresAt: 1_900_000_000_000,
    });
  });

  it('fails closed on 401, 429, and malformed exchange responses', async () => {
    const kp = generateDeviceKeyPair();

    await expect(
      exchangePairingToken({
        baseUrl: 'https://100.88.12.4:8443',
        pairToken: PAIR_TOKEN,
        deviceName: 'Phone',
        devicePubKey: kp.publicKey,
        fetchImpl: async () => jsonResponse(401, { error: 'unauthorized' }),
      }),
    ).rejects.toMatchObject({ code: 'unauthorized', status: 401 });

    await expect(
      exchangePairingToken({
        baseUrl: 'https://100.88.12.4:8443',
        pairToken: PAIR_TOKEN,
        deviceName: 'Phone',
        devicePubKey: kp.publicKey,
        fetchImpl: async () => jsonResponse(429, { error: 'rate_limited' }),
      }),
    ).rejects.toMatchObject({ code: 'rate_limited', status: 429 });

    await expect(
      exchangePairingToken({
        baseUrl: 'https://100.88.12.4:8443',
        pairToken: PAIR_TOKEN,
        deviceName: 'Phone',
        devicePubKey: kp.publicKey,
        fetchImpl: async () =>
          jsonResponse(202, {
            requestId: 'p1',
            sasCode: 'not4',
            expiresAt: 123,
          }),
      }),
    ).rejects.toMatchObject({ code: 'invalid_response' });
  });

  it('polls GET /api/pair/requests/:id with X-Pair-Token until approved', async () => {
    let calls = 0;
    let capturedUrl = '';
    let capturedHeader = '';
    const responses = [
      { status: 202, body: { status: 'pending' } },
      { status: 202, body: { status: 'pending' } },
      {
        status: 200,
        body: {
          status: 'approved',
          deviceId: 'dev_01',
          bearerToken: 'bearer_abc',
          widgetToken: 'widget_def',
          hostName: 'ocgt-mbp',
        },
      },
    ];

    const res = await pollUntilPaired({
      baseUrl: 'https://100.88.12.4:8443',
      requestId: 'preq_01',
      pairToken: PAIR_TOKEN,
      expiresAt: Date.now() + 60_000,
      intervalMs: 10,
      sleep: async () => {},
      fetchImpl: async (url, init) => {
        capturedUrl = url;
        const headers = init?.headers as Record<string, string>;
        capturedHeader = headers['X-Pair-Token'] ?? '';
        expect(init?.method).toBe('GET');
        const next = responses[calls++]!;
        return jsonResponse(next.status, next.body);
      },
    });

    expect(calls).toBe(3);
    expect(capturedUrl).toBe('https://100.88.12.4:8443/api/pair/requests/preq_01');
    expect(capturedHeader).toBe(PAIR_TOKEN);
    expect(res).toEqual({
      status: 'approved',
      deviceId: 'dev_01',
      bearerToken: 'bearer_abc',
      widgetToken: 'widget_def',
      hostName: 'ocgt-mbp',
    });
  });

  it('stops on rejected or expired status and fails closed on 401/429 during poll', async () => {
    const rejected = await pollUntilPaired({
      baseUrl: 'https://100.88.12.4:8443',
      requestId: 'preq_01',
      pairToken: PAIR_TOKEN,
      expiresAt: Date.now() + 60_000,
      sleep: async () => {},
      fetchImpl: async () => jsonResponse(403, { status: 'rejected' }),
    });
    expect(rejected).toEqual({ status: 'rejected' });

    const expired = await pollUntilPaired({
      baseUrl: 'https://100.88.12.4:8443',
      requestId: 'preq_01',
      pairToken: PAIR_TOKEN,
      expiresAt: Date.now() + 60_000,
      sleep: async () => {},
      fetchImpl: async () => jsonResponse(408, { status: 'expired' }),
    });
    expect(expired).toEqual({ status: 'expired' });

    const deadline = await pollUntilPaired({
      baseUrl: 'https://100.88.12.4:8443',
      requestId: 'preq_01',
      pairToken: PAIR_TOKEN,
      expiresAt: 1000,
      now: () => 2000,
      fetchImpl: async () => jsonResponse(202, { status: 'pending' }),
    });
    expect(deadline).toEqual({ status: 'expired' });

    await expect(
      pollUntilPaired({
        baseUrl: 'https://100.88.12.4:8443',
        requestId: 'preq_01',
        pairToken: 'wrong',
        expiresAt: Date.now() + 60_000,
        fetchImpl: async () => jsonResponse(401, { error: 'unauthorized' }),
      }),
    ).rejects.toBeInstanceOf(PairingClientError);
  });
});
