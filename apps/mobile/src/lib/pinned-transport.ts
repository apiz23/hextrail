/**
 * Transport to the paired `agentd` host.
 *
 * `agentd` serves a self-signed certificate by default, which system TLS validation
 * rejects. When the native `HextrailPinnedTransport` module is present, every HTTPS and
 * WSS connection instead trusts exactly the SPKI fingerprint from the pairing QR code.
 * Without it (Expo Go, web, tests) this falls back to the platform `fetch`/`WebSocket`,
 * where normal system certificate validation still applies.
 */

import type { FetchLike } from './pairing-client.js';
import { defaultProbeFetch, type ProbeFetchFn } from './probe.js';
import {
  defaultWebSocketFactory,
  type WebSocketFactory,
  type WebSocketLike,
} from './ws-controller.js';

const MODULE_NAME = 'HextrailPinnedTransport';

export interface PinnedNativeResponse {
  status: number;
  headers: Record<string, string>;
  body: string;
}

export interface PinnedSocketEvents {
  onSocketOpen: { socketId: string };
  onSocketMessage: { socketId: string; data: string };
  onSocketClose: { socketId: string; code: number; reason: string };
}

export interface PinnedTransportNative {
  request(
    requestId: string,
    url: string,
    method: string,
    headers: Record<string, string>,
    body: string | null,
    spkiFp: string,
  ): Promise<PinnedNativeResponse>;
  cancelRequest(requestId: string): void;
  openSocket(
    socketId: string,
    url: string,
    headers: Record<string, string>,
    spkiFp: string,
  ): void;
  sendSocket(socketId: string, data: string): boolean;
  closeSocket(socketId: string, code: number, reason: string): void;
  addListener<K extends keyof PinnedSocketEvents>(
    event: K,
    listener: (payload: PinnedSocketEvents[K]) => void,
  ): unknown;
}

export interface DaemonTransport {
  /** True when connections are pinned natively instead of using system TLS validation. */
  readonly pinned: boolean;
  fetchFor(spkiFp: string): FetchLike;
  readonly probeFn: ProbeFetchFn;
  readonly wsFactory: WebSocketFactory;
}

const NULL_BODY_STATUSES = new Set([204, 205, 304]);

function abortError(): Error {
  const err = new Error('The operation was aborted');
  err.name = 'AbortError';
  return err;
}

function createPinnedFetch(
  native: PinnedTransportNative,
  spkiFp: string,
  nextId: () => string,
): FetchLike {
  return async (url, init) => {
    const signal = init?.signal;
    if (signal?.aborted) throw abortError();
    if (init?.body != null && typeof init.body !== 'string') {
      throw new TypeError('Pinned requests support string bodies only');
    }

    const headers: Record<string, string> = {};
    new Headers(init?.headers).forEach((value, name) => {
      headers[name] = value;
    });

    const requestId = nextId();
    const onAbort = () => native.cancelRequest(requestId);
    signal?.addEventListener('abort', onAbort, { once: true });
    try {
      const res = await native.request(
        requestId,
        url,
        init?.method ?? 'GET',
        headers,
        init?.body ?? null,
        spkiFp,
      );
      return new Response(NULL_BODY_STATUSES.has(res.status) ? null : res.body, {
        status: res.status,
        headers: res.headers,
      });
    } catch (err) {
      throw signal?.aborted ? abortError() : err;
    } finally {
      signal?.removeEventListener('abort', onAbort);
    }
  };
}

class PinnedWebSocket implements WebSocketLike {
  readyState = 0;
  onopen: WebSocketLike['onopen'] = null;
  onmessage: WebSocketLike['onmessage'] = null;
  onerror: WebSocketLike['onerror'] = null;
  onclose: WebSocketLike['onclose'] = null;

  constructor(
    private readonly native: PinnedTransportNative,
    private readonly socketId: string,
  ) {}

  send(data: string): void {
    this.native.sendSocket(this.socketId, data);
  }

  close(code = 1000, reason = ''): void {
    if (this.readyState >= 2) return;
    this.readyState = 2;
    this.native.closeSocket(this.socketId, code, reason);
  }
}

function createPinnedTransport(native: PinnedTransportNative): DaemonTransport {
  let counter = 0;
  const nextId = () => `${++counter}`;
  const sockets = new Map<string, PinnedWebSocket>();

  native.addListener('onSocketOpen', ({ socketId }) => {
    const socket = sockets.get(socketId);
    if (!socket || socket.readyState !== 0) return;
    socket.readyState = 1;
    socket.onopen?.();
  });
  native.addListener('onSocketMessage', ({ socketId, data }) => {
    sockets.get(socketId)?.onmessage?.({ data });
  });
  native.addListener('onSocketClose', ({ socketId, code, reason }) => {
    const socket = sockets.get(socketId);
    if (!socket) return;
    sockets.delete(socketId);
    socket.readyState = 3;
    socket.onclose?.({ code, reason });
  });

  return {
    pinned: true,
    fetchFor: (spkiFp) => createPinnedFetch(native, spkiFp, nextId),
    probeFn: async (baseUrl, options) => {
      const pinnedFetch = createPinnedFetch(native, options.expectedSpkiFp, nextId);
      const res = await defaultProbeFetch(baseUrl, options, pinnedFetch);
      // A response exists only if the handshake matched the expected fingerprint.
      return { ...res, spkiFp: options.expectedSpkiFp };
    },
    wsFactory: (url, headers, spkiFp) => {
      const socketId = nextId();
      const socket = new PinnedWebSocket(native, socketId);
      sockets.set(socketId, socket);
      try {
        native.openSocket(socketId, url, headers, spkiFp);
      } catch (err) {
        sockets.delete(socketId);
        throw err;
      }
      return socket;
    },
  };
}

const systemTransport: DaemonTransport = {
  pinned: false,
  fetchFor: () => (url, init) => fetch(url, init),
  probeFn: defaultProbeFetch,
  wsFactory: defaultWebSocketFactory,
};

function loadNative(): PinnedTransportNative | null {
  try {
    if (typeof require !== 'function') return null;
    const expo = require('expo') as {
      requireOptionalNativeModule?: <T>(name: string) => T | null;
    };
    return expo.requireOptionalNativeModule?.<PinnedTransportNative>(MODULE_NAME) ?? null;
  } catch {
    // Expo runtime unavailable (tests/web)
    return null;
  }
}

export function createDaemonTransport(native: PinnedTransportNative | null): DaemonTransport {
  return native ? createPinnedTransport(native) : systemTransport;
}

let shared: DaemonTransport | null = null;

/** App-wide transport; resolves the native module once. */
export function getDaemonTransport(): DaemonTransport {
  shared ??= createDaemonTransport(loadNative());
  return shared;
}
