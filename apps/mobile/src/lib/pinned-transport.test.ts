import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createDaemonTransport,
  type PinnedNativeResponse,
  type PinnedSocketEvents,
  type PinnedTransportNative,
} from './pinned-transport.js';
import { probeDaemonEndpoints } from './probe.js';
import { WsController } from './ws-controller.js';

const PIN = `sha256:${'a'.repeat(42)}A`;

function fakeNative(respond?: () => Promise<PinnedNativeResponse>) {
  const listeners = new Map<string, (payload: never) => void>();
  const native = {
    request: vi.fn(respond ?? (async () => ({ status: 200, headers: {}, body: '{}' }))),
    cancelRequest: vi.fn(),
    openSocket: vi.fn(),
    sendSocket: vi.fn(() => true),
    closeSocket: vi.fn(),
    addListener: vi.fn((event: string, listener: (payload: never) => void) => {
      listeners.set(event, listener);
    }),
  };
  const emit = <K extends keyof PinnedSocketEvents>(event: K, payload: PinnedSocketEvents[K]) =>
    listeners.get(event)?.(payload as never);
  return { native, transport: createDaemonTransport(native as PinnedTransportNative), emit };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('pinned fetch', () => {
  it('sends the pin with every request and never touches the global fetch', async () => {
    const globalFetch = vi.fn();
    vi.stubGlobal('fetch', globalFetch);
    const { native, transport } = fakeNative(async () => ({
      status: 202,
      headers: { 'content-type': 'application/json' },
      body: '{"a":1}',
    }));

    const res = await transport.fetchFor(PIN)('https://host:8443/x', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    });

    expect(res.status).toBe(202);
    expect(await res.json()).toEqual({ a: 1 });
    expect(native.request).toHaveBeenCalledWith(
      expect.any(String),
      'https://host:8443/x',
      'POST',
      { 'content-type': 'application/json' },
      '{}',
      PIN,
    );
    expect(globalFetch).not.toHaveBeenCalled();
  });

  it('accepts bodiless statuses such as 304', async () => {
    const { transport } = fakeNative(async () => ({ status: 304, headers: {}, body: '' }));
    expect((await transport.fetchFor(PIN)('https://host/x')).status).toBe(304);
  });

  it('cancels the native request on abort', async () => {
    let reject!: (err: Error) => void;
    const { native, transport } = fakeNative(
      () => new Promise((_resolve, rej) => { reject = rej; }),
    );
    native.cancelRequest.mockImplementation(() => reject(new Error('Canceled')));
    const controller = new AbortController();
    const pending = transport.fetchFor(PIN)('https://host/x', { signal: controller.signal });
    controller.abort();

    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    expect(native.cancelRequest).toHaveBeenCalledTimes(1);
  });
});

describe('pinned probe', () => {
  it('reports a verified fingerprint once the pinned handshake succeeds', async () => {
    const { transport } = fakeNative(async () => ({ status: 401, headers: {}, body: '' }));
    const result = await probeDaemonEndpoints({
      tsUrl: 'https://host:8443',
      expectedSpkiFp: PIN,
      probeFn: transport.probeFn,
      requireVerifiedSpki: true,
    });
    expect(result.verifiedSpki).toBe(true);
  });

  it('fails closed when the native handshake rejects the certificate', async () => {
    const { transport } = fakeNative(async () => {
      throw new Error('SPKI fingerprint mismatch');
    });
    await expect(
      probeDaemonEndpoints({
        tsUrl: 'https://host:8443',
        expectedSpkiFp: PIN,
        probeFn: transport.probeFn,
        requireVerifiedSpki: true,
      }),
    ).rejects.toThrow('SPKI fingerprint mismatch');
  });
});

describe('pinned WebSocket', () => {
  const config = {
    baseUrl: 'https://host:8443',
    transport: 'lan' as const,
    spkiFp: PIN,
    hostName: 'host',
    deviceId: 'dev_1',
    bearerToken: 'tok_1',
  };

  it('drives WsController through open, message and server revoke', () => {
    const { native, transport, emit } = fakeNative();
    const onRevoked = vi.fn();
    const controller = new WsController({ wsFactory: transport.wsFactory, onRevoked });
    controller.connect(config);

    const [socketId, url, headers, pin] = native.openSocket.mock.calls[0] as unknown as [
      string, string, Record<string, string>, string,
    ];
    expect(url).toMatch(/^wss:\/\/host:8443\/ws/);
    expect(pin).toBe(PIN);
    // agentd rejects any request that carries an Origin header.
    expect(Object.keys(headers).map((h) => h.toLowerCase())).not.toContain('origin');

    emit('onSocketOpen', { socketId });
    expect(controller.getState().connectionStatus).toBe('connected');
    expect(native.sendSocket).toHaveBeenCalledWith(socketId, expect.stringContaining('"hello"'));

    emit('onSocketClose', { socketId, code: 1008, reason: 'revoked' });
    expect(onRevoked).toHaveBeenCalledWith('revoked');
  });

  it('ignores events for sockets that were replaced', () => {
    const { native, transport, emit } = fakeNative();
    const controller = new WsController({ wsFactory: transport.wsFactory });
    controller.connect(config);
    controller.connect(config);
    const ids = native.openSocket.mock.calls.map((call) => (call as unknown as [string])[0]);

    expect(native.closeSocket).toHaveBeenCalledWith(ids[0], 1000, expect.any(String));
    emit('onSocketOpen', { socketId: ids[0]! });
    expect(controller.getState().connectionStatus).toBe('connecting');
    emit('onSocketOpen', { socketId: ids[1]! });
    expect(controller.getState().connectionStatus).toBe('connected');
    controller.disconnect();
  });
});

it('falls back to the platform transport without the native module', async () => {
  const globalFetch = vi.fn(async () => new Response('ok'));
  vi.stubGlobal('fetch', globalFetch);
  const transport = createDaemonTransport(null);
  expect(transport.pinned).toBe(false);
  await transport.fetchFor(PIN)('https://host/x');
  expect(globalFetch).toHaveBeenCalledWith('https://host/x', undefined);
});
