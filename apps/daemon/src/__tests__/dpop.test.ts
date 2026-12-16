import { mkdtempSync, rmSync } from 'node:fs';
import { request as httpsRequest } from 'node:https';
import os from 'node:os';
import path from 'node:path';
import { generateDeviceKeyPair, signDpopProof } from '@hextrail/crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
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

async function httpsReq(opts: {
  url: string;
  method?: 'GET' | 'POST';
  cert: string;
  headers?: Record<string, string>;
  body?: unknown;
}): Promise<{ status: number; body: unknown }> {
  const payload = opts.body !== undefined ? JSON.stringify(opts.body) : undefined;
  return new Promise((resolve, reject) => {
    const req = httpsRequest(
      opts.url,
      {
        method: opts.method ?? 'GET',
        ca: opts.cert,
        rejectUnauthorized: true,
        servername: 'localhost',
        headers: {
          ...(payload
            ? {
                'Content-Type': 'application/json',
                'Content-Length': String(Buffer.byteLength(payload, 'utf8')),
              }
            : {}),
          ...opts.headers,
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => {
          const raw = Buffer.concat(chunks).toString('utf8');
          resolve({
            status: res.statusCode ?? 0,
            body: raw ? JSON.parse(raw) : {},
          });
        });
      },
    );
    req.on('error', reject);
    if (payload !== undefined) req.write(payload);
    req.end();
  });
}

describe('DPoP enforcement', () => {
  it('enforces DPoP on HTTP device endpoints and WS upgrade, while allowing legacy bearer-only devices', async () => {
    const workspaceRoot = makeTempDir('agentd-dpop-ws-');
    const tlsDir = makeTempDir('agentd-dpop-tls-');
    const store = new DaemonStore(':memory:');
    const supervisor = new Supervisor({ store, workspaceRoots: [workspaceRoot] });
    const server = new DaemonServer({
      store,
      supervisor,
      host: '127.0.0.1',
      port: 0,
      pingIntervalMs: 50,
      tls: { dir: tlsDir },
    });

    cleanups.push(async () => {
      supervisor.stopAll();
      await server.stop();
      store.close();
    });

    const bound = await server.start();
    const cert = server.certPem()!;
    const baseUrl = `https://${bound.host}:${bound.port}`;

    // Paired device with Ed25519 key
    const keys = generateDeviceKeyPair();
    const paired = store.addDevice({
      name: 'Paired Phone',
      publicKeyJwk: JSON.stringify(keys.publicJwk),
    });

    // Legacy device without key ('{}')
    const legacy = store.addDevice({ name: 'Legacy CLI' });

    // 1. Missing DPoP -> 401
    const missingRes = await httpsReq({
      url: `${baseUrl}/api/threads`,
      cert,
      headers: { Authorization: `Bearer ${paired.token}` },
    });
    expect(missingRes.status).toBe(401);

    // 2. Wrong path (htu) -> 401
    const wrongPathProof = signDpopProof({
      privateJwk: keys.privateJwk,
      publicJwk: keys.publicJwk,
      htm: 'GET',
      htu: '/api/summary',
      accessToken: paired.token,
    });
    const wrongPathRes = await httpsReq({
      url: `${baseUrl}/api/threads`,
      cert,
      headers: { Authorization: `Bearer ${paired.token}`, DPoP: wrongPathProof },
    });
    expect(wrongPathRes.status).toBe(401);

    // 3. Wrong bearer binding -> 401
    const wrongBearerProof = signDpopProof({
      privateJwk: keys.privateJwk,
      publicJwk: keys.publicJwk,
      htm: 'GET',
      htu: '/api/threads',
      accessToken: 'other-bearer-token',
    });
    const wrongBearerRes = await httpsReq({
      url: `${baseUrl}/api/threads`,
      cert,
      headers: { Authorization: `Bearer ${paired.token}`, DPoP: wrongBearerProof },
    });
    expect(wrongBearerRes.status).toBe(401);

    // 4. Valid DPoP -> 200, and replay of same proof -> 401
    const validProof = signDpopProof({
      privateJwk: keys.privateJwk,
      publicJwk: keys.publicJwk,
      htm: 'GET',
      htu: '/api/threads',
      accessToken: paired.token,
    });
    const okRes = await httpsReq({
      url: `${baseUrl}/api/threads`,
      cert,
      headers: { Authorization: `Bearer ${paired.token}`, DPoP: validProof },
    });
    expect(okRes.status).toBe(200);

    const replayRes = await httpsReq({
      url: `${baseUrl}/api/threads`,
      cert,
      headers: { Authorization: `Bearer ${paired.token}`, DPoP: validProof },
    });
    expect(replayRes.status).toBe(401);

    // 5. Widget token still requires DPoP when device has a key, and stays restricted to /api/summary
    const widgetSummaryNoDpop = await httpsReq({
      url: `${baseUrl}/api/summary`,
      cert,
      headers: { Authorization: `Bearer ${paired.widgetToken}` },
    });
    expect(widgetSummaryNoDpop.status).toBe(401);

    const widgetSummaryProof = signDpopProof({
      privateJwk: keys.privateJwk,
      publicJwk: keys.publicJwk,
      htm: 'GET',
      htu: '/api/summary',
      accessToken: paired.widgetToken,
    });
    const widgetSummaryOk = await httpsReq({
      url: `${baseUrl}/api/summary`,
      cert,
      headers: { Authorization: `Bearer ${paired.widgetToken}`, DPoP: widgetSummaryProof },
    });
    expect(widgetSummaryOk.status).toBe(200);

    const widgetPostProof = signDpopProof({
      privateJwk: keys.privateJwk,
      publicJwk: keys.publicJwk,
      htm: 'POST',
      htu: '/api/threads',
      accessToken: paired.widgetToken,
    });
    const widgetPostDenied = await httpsReq({
      url: `${baseUrl}/api/threads`,
      method: 'POST',
      cert,
      headers: { Authorization: `Bearer ${paired.widgetToken}`, DPoP: widgetPostProof },
      body: { provider: 'demo', title: 'Forbidden' },
    });
    expect(widgetPostDenied.status).toBe(403);

    // 6. Legacy device works bearer-only without DPoP
    const legacyRes = await httpsReq({
      url: `${baseUrl}/api/threads`,
      cert,
      headers: { Authorization: `Bearer ${legacy.token}` },
    });
    expect(legacyRes.status).toBe(200);

    // 7. WS upgrade without DPoP -> 1008
    const closeNoDpop = await new Promise<number>((resolve) => {
      const ws = new WebSocket(`wss://${bound.host}:${bound.port}/ws`, {
        ca: cert,
        rejectUnauthorized: true,
        headers: { Authorization: `Bearer ${paired.token}` },
      });
      ws.on('close', (code) => resolve(code));
    });
    expect(closeNoDpop).toBe(1008);

    // 8. WS upgrade with valid DPoP connects and closes 1008 if device is revoked mid-session
    const wsProof = signDpopProof({
      privateJwk: keys.privateJwk,
      publicJwk: keys.publicJwk,
      htm: 'GET',
      htu: '/ws',
      accessToken: paired.token,
    });
    const ws = new WebSocket(`wss://${bound.host}:${bound.port}/ws`, {
      ca: cert,
      rejectUnauthorized: true,
      headers: { Authorization: `Bearer ${paired.token}`, DPoP: wsProof },
    });
    await new Promise<void>((resolve, reject) => {
      ws.once('open', () => resolve());
      ws.once('error', reject);
    });

    const closedOnRevoke = new Promise<number>((resolve) => {
      ws.once('close', (code) => resolve(code));
    });
    store.revokeDevice(paired.device.id);
    // Heartbeat sweep (50ms) or frame check closes with 1008
    expect(await closedOnRevoke).toBe(1008);
  });
});
