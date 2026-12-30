import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import worker, { type Env } from './index.js';

const WORKER_TOKEN = 'super-secret-worker-token-0123456789';
const UPSTREAM_TOKEN = 'upstream-secret-token-abcdef0123456789';
const UPSTREAM_URL = 'https://push-upstream.example.com/wake';
const VALID_AEAD = 'AbCdEf0123456789_-XyZ0123456789';

function validEnv(overrides: Partial<Env> = {}): Env {
  return {
    PUSH_WORKER_TOKEN: WORKER_TOKEN,
    PUSH_UPSTREAM_URL: UPSTREAM_URL,
    PUSH_UPSTREAM_TOKEN: UPSTREAM_TOKEN,
    ...overrides,
  };
}

function makeWakeRequest(
  body: BodyInit | null = JSON.stringify({ wake: true }),
  init: {
    url?: string;
    method?: string;
    headers?: Record<string, string>;
  } = {},
): Request {
  const headers: Record<string, string> = {
    authorization: `Bearer ${WORKER_TOKEN}`,
    'content-type': 'application/json',
    ...init.headers,
  };
  return new Request(init.url ?? 'https://worker.example.com/v1/wake', {
    method: init.method ?? 'POST',
    headers,
    body: init.method === 'GET' || init.method === 'HEAD' ? undefined : body,
  });
}

function assertSecurityHeaders(res: Response): void {
  expect(res.headers.get('cache-control')).toBe('no-store');
  expect(res.headers.get('x-content-type-options')).toBe('nosniff');
  expect(res.headers.get('access-control-allow-origin')).toBeNull();
  expect(res.headers.get('access-control-allow-headers')).toBeNull();
  expect(res.headers.get('access-control-allow-methods')).toBeNull();
}

describe('@hextrail/push-worker', () => {
  let fetchMock: ReturnType<typeof vi.fn<typeof fetch>>;
  let consoleSpies: Array<ReturnType<typeof vi.spyOn>>;

  beforeEach(() => {
    fetchMock = vi.fn<typeof fetch>(
      async () => new Response(JSON.stringify({ ok: true }), { status: 200 }),
    );
    vi.stubGlobal('fetch', fetchMock);
    consoleSpies = [
      vi.spyOn(console, 'log').mockImplementation(() => {}),
      vi.spyOn(console, 'info').mockImplementation(() => {}),
      vi.spyOn(console, 'warn').mockImplementation(() => {}),
      vi.spyOn(console, 'error').mockImplementation(() => {}),
      vi.spyOn(console, 'debug').mockImplementation(() => {}),
    ];
  });

  afterEach(() => {
    for (const spy of consoleSpies) {
      expect(spy).not.toHaveBeenCalled();
    }
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  describe('fail-closed configuration', () => {
    it('returns 503 when PUSH_WORKER_TOKEN is missing or too short', async () => {
      for (const token of [undefined, '', 'short-15-chars!', '                ']) {
        const res = await worker.fetch(
          makeWakeRequest(),
          validEnv({ PUSH_WORKER_TOKEN: token }),
        );
        expect(res.status).toBe(503);
        assertSecurityHeaders(res);
        const text = await res.text();
        expect(JSON.parse(text)).toEqual({ error: 'misconfigured' });
        expect(text).not.toContain(WORKER_TOKEN);
      }
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('returns 503 when PUSH_UPSTREAM_URL is missing or not valid HTTPS/loopback', async () => {
      const badUrls = [
        undefined,
        '',
        'not-a-url',
        'http://push-upstream.example.com/wake',
        'ftp://push-upstream.example.com/wake',
        'javascript:alert(1)',
        'https://user:pass@push-upstream.example.com/wake',
      ];
      for (const upstream of badUrls) {
        const res = await worker.fetch(
          makeWakeRequest(),
          validEnv({ PUSH_UPSTREAM_URL: upstream }),
        );
        expect(res.status).toBe(503);
        assertSecurityHeaders(res);
        expect(await res.json()).toEqual({ error: 'misconfigured' });
      }
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('allows local loopback HTTP upstream URLs for local testing', async () => {
      for (const upstream of [
        'http://127.0.0.1:8787/wake',
        'http://localhost:8787/wake',
        'http://[::1]:8787/wake',
      ]) {
        const res = await worker.fetch(
          makeWakeRequest(),
          validEnv({ PUSH_UPSTREAM_URL: upstream }),
        );
        expect(res.status).toBe(202);
        assertSecurityHeaders(res);
      }
      expect(fetchMock).toHaveBeenCalledTimes(3);
    });
  });

  describe('routing, methods, Origin/CORS, auth, content-type, size', () => {
    it('returns 404 for any path other than /v1/wake', async () => {
      for (const path of ['/', '/v1/wake/', '/v2/wake', '/health']) {
        const res = await worker.fetch(
          makeWakeRequest(JSON.stringify({ wake: true }), {
            url: `https://worker.example.com${path}`,
          }),
          validEnv(),
        );
        expect(res.status).toBe(404);
        assertSecurityHeaders(res);
        expect(await res.json()).toEqual({ error: 'not_found' });
      }
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('returns 405 with Allow: POST for GET, OPTIONS, PUT, DELETE', async () => {
      for (const method of ['GET', 'OPTIONS', 'PUT', 'DELETE']) {
        const res = await worker.fetch(
          makeWakeRequest(null, { method }),
          validEnv(),
        );
        expect(res.status).toBe(405);
        expect(res.headers.get('allow')).toBe('POST');
        assertSecurityHeaders(res);
        expect(await res.json()).toEqual({ error: 'method_not_allowed' });
      }
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('rejects ANY Origin header with 403 and emits no CORS headers', async () => {
      for (const [method, origin] of [
        ['POST', 'https://evil.example.com'],
        ['POST', 'null'],
        ['OPTIONS', 'https://evil.example.com'],
      ] as const) {
        const res = await worker.fetch(
          makeWakeRequest(method === 'POST' ? JSON.stringify({ wake: true }) : null, {
            method,
            headers: { origin },
          }),
          validEnv(),
        );
        expect(res.status).toBe(403);
        assertSecurityHeaders(res);
        expect(await res.json()).toEqual({ error: 'forbidden' });
      }
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('returns 401 when bearer token is missing, malformed, or wrong (without echoing token)', async () => {
      const badAuthHeaders = [
        undefined,
        '',
        'Basic dXNlcjpwYXNz',
        'Bearer',
        'Bearer wrong-secret-token-xyz-999999',
        `Bearer ${WORKER_TOKEN}extra`,
        `Bearer ${WORKER_TOKEN.slice(0, -1)}`,
      ];

      for (const auth of badAuthHeaders) {
        const headers: Record<string, string> = { 'content-type': 'application/json' };
        if (auth !== undefined) {
          headers['authorization'] = auth;
        }
        const req = new Request('https://worker.example.com/v1/wake', {
          method: 'POST',
          headers,
          body: JSON.stringify({ wake: true }),
        });
        const res = await worker.fetch(req, validEnv());
        expect(res.status).toBe(401);
        assertSecurityHeaders(res);
        const text = await res.text();
        expect(JSON.parse(text)).toEqual({ error: 'unauthorized' });
        expect(text).not.toContain(WORKER_TOKEN);
        if (auth) {
          expect(text).not.toContain('wrong-secret-token-xyz-999999');
        }
      }
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('requires Content-Type: application/json (charset allowed)', async () => {
      const okRes = await worker.fetch(
        makeWakeRequest(JSON.stringify({ wake: true }), {
          headers: { 'content-type': 'application/json; charset=utf-8' },
        }),
        validEnv(),
      );
      expect(okRes.status).toBe(202);
      assertSecurityHeaders(okRes);

      for (const badCt of ['', 'text/plain', 'application/x-www-form-urlencoded', 'multipart/form-data']) {
        const res = await worker.fetch(
          makeWakeRequest(JSON.stringify({ wake: true }), {
            headers: { 'content-type': badCt },
          }),
          validEnv(),
        );
        expect(res.status).toBe(415);
        assertSecurityHeaders(res);
        expect(await res.json()).toEqual({ error: 'unsupported_media_type' });
      }
    });

    it('returns 413 when body exceeds 4096 bytes (with or without Content-Length)', async () => {
      const oversized = JSON.stringify({ wake: true, aead: 'a'.repeat(5000) });
      const resDirect = await worker.fetch(makeWakeRequest(oversized), validEnv());
      expect(resDirect.status).toBe(413);
      assertSecurityHeaders(resDirect);
      const textDirect = await resDirect.text();
      expect(JSON.parse(textDirect)).toEqual({ error: 'payload_too_large' });
      expect(textDirect).not.toContain('aaaa');

      // Streaming body without declared content-length
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('{"wake":true,"aead":"'));
          controller.enqueue(new TextEncoder().encode('b'.repeat(4100)));
          controller.enqueue(new TextEncoder().encode('"}'));
          controller.close();
        },
      });
      const streamReq = new Request('https://worker.example.com/v1/wake', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${WORKER_TOKEN}`,
          'content-type': 'application/json',
        },
        body: stream,
        // @ts-expect-error Node fetch requires duplex for ReadableStream request bodies
        duplex: 'half',
      });
      const resStream = await worker.fetch(streamReq, validEnv());
      expect(resStream.status).toBe(413);
      assertSecurityHeaders(resStream);
      expect(fetchMock).not.toHaveBeenCalled();
    });
  });

  describe('strict payload validation & upstream forwarding', () => {
    it('forwards exact {"wake":true} body and upstream bearer auth, returning 202', async () => {
      const res = await worker.fetch(makeWakeRequest('  { "wake" : true }  '), validEnv());
      expect(res.status).toBe(202);
      assertSecurityHeaders(res);
      expect(await res.json()).toEqual({ accepted: true });

      expect(fetchMock).toHaveBeenCalledTimes(1);
      const [calledUrl, calledInit] = fetchMock.mock.calls[0]!;
      expect(calledUrl).toBe(UPSTREAM_URL);
      expect(calledInit?.method).toBe('POST');
      expect(calledInit?.body).toBe('{"wake":true}');
      expect(calledInit?.headers).toEqual({
        'content-type': 'application/json',
        authorization: `Bearer ${UPSTREAM_TOKEN}`,
      });
      expect(calledInit?.signal).toBeInstanceOf(AbortSignal);
    });

    it('omits upstream authorization header when PUSH_UPSTREAM_TOKEN is unset', async () => {
      const res = await worker.fetch(
        makeWakeRequest(JSON.stringify({ wake: true })),
        validEnv({ PUSH_UPSTREAM_TOKEN: undefined }),
      );
      expect(res.status).toBe(202);
      const [, calledInit] = fetchMock.mock.calls[0]!;
      expect(calledInit?.headers).toEqual({
        'content-type': 'application/json',
      });
    });

    it('accepts valid base64url aead and forwards exact sanitized JSON', async () => {
      const res = await worker.fetch(
        makeWakeRequest(JSON.stringify({ wake: true, aead: VALID_AEAD })),
        validEnv(),
      );
      expect(res.status).toBe(202);
      assertSecurityHeaders(res);
      expect(await res.json()).toEqual({ accepted: true });

      expect(fetchMock).toHaveBeenCalledTimes(1);
      const [, calledInit] = fetchMock.mock.calls[0]!;
      expect(calledInit?.body).toBe(JSON.stringify({ wake: true, aead: VALID_AEAD }));
    });

    it('rejects unknown content keys with 400 and never echoes input', async () => {
      const forbiddenPayloads = [
        { wake: true, prompt: 'secret user prompt' },
        { wake: true, code: 'const secret = 1;' },
        { wake: true, title: 'Fix billing' },
        { wake: true, path: '/Users/alice/secret' },
        { wake: true, command: 'rm -rf /tmp/x' },
        { wake: true, token: 'leaked-token-value' },
        { wake: true, device: 'iPhone-16' },
        { wake: true, aead: VALID_AEAD, extra: 'nope' },
      ];

      for (const payload of forbiddenPayloads) {
        const res = await worker.fetch(makeWakeRequest(JSON.stringify(payload)), validEnv());
        expect(res.status).toBe(400);
        assertSecurityHeaders(res);
        const text = await res.text();
        expect(JSON.parse(text)).toEqual({ error: 'invalid_payload' });
        expect(text).not.toContain(WORKER_TOKEN);
        expect(text).not.toContain(VALID_AEAD);
        expect(text).not.toContain('secret');
        expect(text).not.toContain('leaked-token-value');
      }
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('rejects invalid JSON, non-objects, arrays, null, and invalid wake values with 400', async () => {
      const invalidBodies = [
        '',
        '{not-json',
        'null',
        '[]',
        '["wake"]',
        'true',
        '123',
        '"wake"',
        '{}',
        JSON.stringify({ wake: false }),
        JSON.stringify({ wake: 'true' }),
        JSON.stringify({ wake: 1 }),
        JSON.stringify({ aead: VALID_AEAD }),
      ];

      for (const body of invalidBodies) {
        const res = await worker.fetch(makeWakeRequest(body), validEnv());
        expect(res.status).toBe(400);
        assertSecurityHeaders(res);
        expect(await res.json()).toEqual({ error: 'invalid_payload' });
      }
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('rejects invalid aead values (length, charset, non-string) without echoing aead', async () => {
      const secretBadAead = 'bad+aead/with=chars_SECRET_999';
      const invalidAeads: unknown[] = [
        'short_15_chars_',
        'a'.repeat(2049),
        secretBadAead,
        'has space 1234567890',
        'invalid=padding1234',
        1234567890123456,
        null,
        { nested: true },
        ['a'.repeat(20)],
      ];

      for (const aead of invalidAeads) {
        const res = await worker.fetch(
          makeWakeRequest(JSON.stringify({ wake: true, aead })),
          validEnv(),
        );
        expect(res.status).toBe(400);
        assertSecurityHeaders(res);
        const text = await res.text();
        expect(JSON.parse(text)).toEqual({ error: 'invalid_payload' });
        expect(text).not.toContain(secretBadAead);
        expect(text).not.toContain(WORKER_TOKEN);
      }
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('returns 502 {error:"upstream_failed"} on upstream non-2xx, redirect, network error, or timeout', async () => {
      // Upstream 500
      fetchMock.mockResolvedValueOnce(
        new Response('secret upstream trace', { status: 500 }),
      );
      const res500 = await worker.fetch(makeWakeRequest(), validEnv());
      expect(res500.status).toBe(502);
      assertSecurityHeaders(res500);
      const text500 = await res500.text();
      expect(JSON.parse(text500)).toEqual({ error: 'upstream_failed' });
      expect(text500).not.toContain('secret upstream trace');

      // Upstream 302 redirect (manual mode -> !ok -> 502)
      fetchMock.mockResolvedValueOnce(
        new Response(null, { status: 302, headers: { location: 'https://evil.example.com' } }),
      );
      const res302 = await worker.fetch(makeWakeRequest(), validEnv());
      expect(res302.status).toBe(502);
      assertSecurityHeaders(res302);
      expect(await res302.json()).toEqual({ error: 'upstream_failed' });

      // Network failure
      fetchMock.mockRejectedValueOnce(new TypeError('network down'));
      const resNet = await worker.fetch(makeWakeRequest(), validEnv());
      expect(resNet.status).toBe(502);
      assertSecurityHeaders(resNet);
      expect(await resNet.json()).toEqual({ error: 'upstream_failed' });

      // Timeout / abort error
      fetchMock.mockRejectedValueOnce(new DOMException('timed out', 'TimeoutError'));
      const resTimeout = await worker.fetch(makeWakeRequest(), validEnv());
      expect(resTimeout.status).toBe(502);
      assertSecurityHeaders(resTimeout);
      expect(await resTimeout.json()).toEqual({ error: 'upstream_failed' });
    });
  });
});
