import { mkdtempSync, rmSync } from 'node:fs';
import { request as httpRequest, type IncomingMessage, type ServerResponse } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { HostAllowlist, isLoopbackRemoteAddress } from '../hardening.js';
import { DaemonServer } from '../server.js';
import { DaemonStore } from '../store.js';
import { Supervisor } from '../supervisor.js';

const cleanups: Array<() => Promise<void> | void> = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

afterEach(async () => {
  while (cleanups.length > 0) {
    const fn = cleanups.pop()!;
    await fn();
  }
});

function rawHttp(opts: {
  port: number;
  path: string;
  method?: string;
  headers?: Record<string, string>;
}): Promise<{ status: number; headers: Record<string, string | string[] | undefined>; body: string }> {
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      {
        host: '127.0.0.1',
        port: opts.port,
        path: opts.path,
        method: opts.method ?? 'GET',
        headers: opts.headers,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => {
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks).toString('utf8'),
          });
        });
      },
    );
    req.on('error', reject);
    req.end();
  });
}

describe('Transport hardening', () => {
  it('validates loopback peer addresses including IPv4-mapped IPv6', () => {
    expect(isLoopbackRemoteAddress('127.0.0.1')).toBe(true);
    expect(isLoopbackRemoteAddress('::1')).toBe(true);
    expect(isLoopbackRemoteAddress('::ffff:127.0.0.1')).toBe(true);
    expect(isLoopbackRemoteAddress('192.168.1.25')).toBe(false);
    expect(isLoopbackRemoteAddress('100.88.12.4')).toBe(false);
    expect(isLoopbackRemoteAddress('::ffff:10.0.0.1')).toBe(false);
    expect(isLoopbackRemoteAddress(undefined)).toBe(false);
  });

  it('enforces HostAllowlist and never allows 0.0.0.0', () => {
    const allowlist = new HostAllowlist('0.0.0.0', ['myhost.ts.net', '0.0.0.0']);
    expect(allowlist.isAllowed('127.0.0.1:8443')).toBe(true);
    expect(allowlist.isAllowed('localhost:8443')).toBe(true);
    expect(allowlist.isAllowed('[::1]:8443')).toBe(true);
    expect(allowlist.isAllowed('myhost.ts.net:8443')).toBe(true);
    expect(allowlist.isAllowed('0.0.0.0:8443')).toBe(false);
    expect(allowlist.isAllowed('0.0.0.0')).toBe(false);
    expect(allowlist.isAllowed('evil.example:8443')).toBe(false);
    expect(allowlist.isAllowed(undefined)).toBe(false);
  });

  it('rejects Origin header, unknown Host, emits no CORS/cookie headers, and blocks non-loopback admin calls', async () => {
    const workspaceRoot = makeTempDir('agentd-hard-ws-');
    const store = new DaemonStore(':memory:');
    const supervisor = new Supervisor({ store, workspaceRoots: [workspaceRoot] });
    const server = new DaemonServer({
      store,
      supervisor,
      host: '127.0.0.1',
      port: 0,
      allowedHosts: ['custom.ts.net'],
    });

    cleanups.push(async () => {
      supervisor.stopAll();
      await server.stop();
      store.close();
    });

    const bound = await server.start();
    const { token } = store.addDevice({ name: 'Dev' });

    // Origin header rejected 403 on HTTP
    const originRes = await rawHttp({
      port: bound.port,
      path: '/api/summary',
      headers: {
        Host: `127.0.0.1:${bound.port}`,
        Origin: 'https://evil.example',
        Authorization: `Bearer ${token}`,
      },
    });
    expect(originRes.status).toBe(403);

    // Unknown Host and 0.0.0.0 rejected 403 on HTTP
    const badHostRes = await rawHttp({
      port: bound.port,
      path: '/api/summary',
      headers: {
        Host: 'evil.example:8443',
        Authorization: `Bearer ${token}`,
      },
    });
    expect(badHostRes.status).toBe(403);

    const wildcardHostRes = await rawHttp({
      port: bound.port,
      path: '/api/summary',
      headers: {
        Host: `0.0.0.0:${bound.port}`,
        Authorization: `Bearer ${token}`,
      },
    });
    expect(wildcardHostRes.status).toBe(403);

    // Valid request with allowedHost has no CORS or Set-Cookie headers
    const okRes = await rawHttp({
      port: bound.port,
      path: '/api/summary',
      headers: {
        Host: `custom.ts.net:${bound.port}`,
        Authorization: `Bearer ${token}`,
      },
    });
    expect(okRes.status).toBe(200);
    for (const h of Object.keys(okRes.headers)) {
      expect(h.toLowerCase().startsWith('access-control-allow-')).toBe(false);
      expect(h.toLowerCase()).not.toBe('set-cookie');
    }

    // WS upgrade with Origin header rejected
    const wsOriginRejected = await new Promise<boolean>((resolve) => {
      const ws = new WebSocket(`ws://127.0.0.1:${bound.port}/ws`, {
        headers: {
          Origin: 'https://evil.example',
          Authorization: `Bearer ${token}`,
        },
      });
      ws.on('error', () => resolve(true));
      ws.on('open', () => {
        ws.close();
        resolve(false);
      });
    });
    expect(wsOriginRejected).toBe(true);

    // WS upgrade with bad Host header rejected
    const wsBadHostRejected = await new Promise<boolean>((resolve) => {
      const ws = new WebSocket(`ws://127.0.0.1:${bound.port}/ws`, {
        headers: {
          Host: 'evil.example:8443',
          Authorization: `Bearer ${token}`,
        },
      });
      ws.on('error', () => resolve(true));
      ws.on('open', () => {
        ws.close();
        resolve(false);
      });
    });
    expect(wsBadHostRejected).toBe(true);

    // Admin endpoint from non-loopback peer socket is rejected 403
    const fakeReq = {
      method: 'GET',
      url: '/api/admin/pair/pending',
      headers: { host: `127.0.0.1:${bound.port}` },
      socket: { remoteAddress: '100.88.12.4' },
    } as unknown as IncomingMessage;

    let capturedStatus = 0;
    let capturedBody = '';
    const fakeRes = {
      writeHead(status: number) {
        capturedStatus = status;
        return this;
      },
      end(chunk?: string | Buffer) {
        capturedBody = chunk ? chunk.toString() : '';
        return this;
      },
    } as unknown as ServerResponse;

    await (
      server as unknown as {
        handleHttpRequest: (req: IncomingMessage, res: ServerResponse) => Promise<void>;
      }
    ).handleHttpRequest(fakeReq, fakeRes);
    expect(capturedStatus).toBe(403);
    expect(JSON.parse(capturedBody)).toMatchObject({ error: 'forbidden' });
  });
});
