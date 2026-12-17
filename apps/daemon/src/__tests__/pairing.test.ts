import { mkdtempSync, rmSync } from 'node:fs';
import { request as httpsRequest } from 'node:https';
import os from 'node:os';
import path from 'node:path';
import {
  generateDeviceKeyPair,
  generatePairToken,
  parsePairingQrUrl,
  signDpopProof,
} from '@hextrail/crypto';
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

async function httpsJson<T = Record<string, unknown>>(opts: {
  url: string;
  method?: 'GET' | 'POST';
  cert: string;
  headers?: Record<string, string>;
  body?: unknown;
}): Promise<{ status: number; body: T }> {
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
            body: (raw ? JSON.parse(raw) : {}) as T,
          });
        });
      },
    );
    req.on('error', reject);
    if (payload !== undefined) req.write(payload);
    req.end();
  });
}

function setupTlsDaemon(opts?: { pairingTtlMs?: number; now?: () => number }) {
  const workspaceRoot = makeTempDir('agentd-pair-ws-');
  const tlsDir = makeTempDir('agentd-pair-tls-');
  const store = new DaemonStore(':memory:');
  const supervisor = new Supervisor({ store, workspaceRoots: [workspaceRoot] });
  const server = new DaemonServer({
    store,
    supervisor,
    host: '127.0.0.1',
    port: 0,
    hostName: 'pair-host',
    tls: { dir: tlsDir },
    pairingTtlMs: opts?.pairingTtlMs,
    now: opts?.now,
  });

  cleanups.push(async () => {
    supervisor.stopAll();
    await server.stop();
    store.close();
  });

  return { workspaceRoot, store, supervisor, server };
}

describe('QR Pairing store and HTTPS e2e flow', () => {
  it('enforces atomic single-use consumePairingToken and store device helpers', () => {
    const store = new DaemonStore(':memory:');
    cleanups.push(() => store.close());

    const { tokenHash } = generatePairToken();
    store.createPairingToken({ tokenHash, sasCode: '4821', expiresAt: 2_000 });

    // Expired token cannot be consumed
    expect(store.consumePairingToken(tokenHash, 2_000)).toBeNull();

    // Valid token is consumed exactly once
    const first = store.consumePairingToken(tokenHash, 1_500);
    expect(first).toEqual({ sasCode: '4821', expiresAt: 2_000 });
    expect(store.consumePairingToken(tokenHash, 1_600)).toBeNull();

    const d1 = store.addDevice({ name: 'OldPhone' });
    const d2 = store.addDevice({ name: 'OtherDevice' });
    expect(store.isDeviceActive(d1.device.id)).toBe(true);

    const revoked = store.revokeAllActiveDevices(d2.device.id);
    expect(revoked).toEqual([d1.device.id]);
    expect(store.isDeviceActive(d1.device.id)).toBe(false);
    expect(store.isDeviceActive(d2.device.id)).toBe(true);
  });

  it('requires TLS on /api/admin/pair/start when running plain HTTP', async () => {
    const workspaceRoot = makeTempDir('agentd-plain-pair-');
    const store = new DaemonStore(':memory:');
    const supervisor = new Supervisor({ store, workspaceRoots: [workspaceRoot] });
    const server = new DaemonServer({ store, supervisor, host: '127.0.0.1', port: 0 });
    cleanups.push(async () => {
      supervisor.stopAll();
      await server.stop();
      store.close();
    });

    const bound = await server.start();
    const res = await fetch(`http://${bound.host}:${bound.port}/api/admin/pair/start`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    });
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: string };
    expect(body.error).toBe('bad_request');
  });

  it('completes full HTTPS pairing, revokes old device + closes its WS, and serves new DPoP device', async () => {
    const { store, server } = setupTlsDaemon();
    const bound = await server.start();
    const cert = server.certPem()!;
    const baseUrl = `https://${bound.host}:${bound.port}`;

    // Existing active device with open WS
    const oldDevice = store.addDevice({ name: 'Old Phone' });
    const oldWs = new WebSocket(`wss://${bound.host}:${bound.port}/ws`, {
      ca: cert,
      rejectUnauthorized: true,
      headers: { Authorization: `Bearer ${oldDevice.token}` },
    });
    await new Promise<void>((resolve, reject) => {
      oldWs.once('open', () => resolve());
      oldWs.once('error', reject);
    });
    const oldWsClosed = new Promise<number>((resolve) => {
      oldWs.once('close', (code) => resolve(code));
    });

    // 1. Admin starts pairing
    const startRes = await httpsJson<{
      pairingId: string;
      qrUrl: string;
      sasCode: string;
      expiresAt: number;
      fingerprint: string;
    }>({
      url: `${baseUrl}/api/admin/pair/start`,
      method: 'POST',
      cert,
      body: {},
    });
    expect(startRes.status).toBe(201);
    expect(startRes.body.fingerprint).toBe(server.spkiFingerprint());
    expect(startRes.body.sasCode).toMatch(/^\d{4}$/);

    const qr = parsePairingQrUrl(startRes.body.qrUrl);
    expect(qr.fp).toBe(startRes.body.fingerprint);
    expect(qr.ts).toBe(baseUrl);

    // 2. Phone generates Ed25519 keypair and calls /api/pair/exchange
    const keys = generateDeviceKeyPair();
    const exRes = await httpsJson<{ requestId: string; sasCode: string; expiresAt: number }>({
      url: `${baseUrl}/api/pair/exchange`,
      method: 'POST',
      cert,
      body: {
        pairToken: qr.tok,
        deviceName: 'iPhone 16 Pro',
        devicePubKey: keys.publicJwk,
      },
    });
    expect(exRes.status).toBe(202);
    expect(exRes.body.sasCode).toBe(startRes.body.sasCode);

    // 3. Phone polls -> 202 pending
    const pollPending = await httpsJson<{ status: string }>({
      url: `${baseUrl}/api/pair/requests/${exRes.body.requestId}`,
      cert,
      headers: { 'X-Pair-Token': qr.tok },
    });
    expect(pollPending.status).toBe(202);
    expect(pollPending.body.status).toBe('pending');

    // 4. Admin sees pending request with same SAS
    const adminPending = await httpsJson<{
      pending: Array<{ requestId: string; deviceName: string; sasCode: string }>;
    }>({
      url: `${baseUrl}/api/admin/pair/pending`,
      cert,
    });
    expect(adminPending.status).toBe(200);
    expect(adminPending.body.pending).toHaveLength(1);
    expect(adminPending.body.pending[0]).toMatchObject({
      requestId: exRes.body.requestId,
      deviceName: 'iPhone 16 Pro',
      sasCode: startRes.body.sasCode,
    });

    // 5. Admin confirms approval
    const confirmRes = await httpsJson<{ resolved: boolean; status: string }>({
      url: `${baseUrl}/api/admin/pair/confirm`,
      method: 'POST',
      cert,
      body: { requestId: exRes.body.requestId, approve: true },
    });
    expect(confirmRes.status).toBe(200);
    expect(confirmRes.body).toEqual({ resolved: true, status: 'approved' });

    // Old device WS closed with 1008 and old bearer token returns 401
    expect(await oldWsClosed).toBe(1008);
    expect(store.isDeviceActive(oldDevice.device.id)).toBe(false);
    const oldHttp = await httpsJson({
      url: `${baseUrl}/api/summary`,
      cert,
      headers: { Authorization: `Bearer ${oldDevice.token}` },
    });
    expect(oldHttp.status).toBe(401);

    // 6. Phone polls -> 200 with tokens ONCE
    const pollApproved = await httpsJson<{
      status: string;
      deviceId: string;
      bearerToken: string;
      widgetToken: string;
      hostName: string;
    }>({
      url: `${baseUrl}/api/pair/requests/${exRes.body.requestId}`,
      cert,
      headers: { 'X-Pair-Token': qr.tok },
    });
    expect(pollApproved.status).toBe(200);
    expect(pollApproved.body.status).toBe('approved');
    expect(pollApproved.body.hostName).toBe('pair-host');
    expect(pollApproved.body.bearerToken).toBeTruthy();
    expect(pollApproved.body.widgetToken).toBeTruthy();
    expect(
      store.listDevices().filter((d) => d.status === 'active').map((d) => d.name).sort(),
    ).toEqual(['iPhone 16 Pro', 'iPhone 16 Pro (widget)']);

    // Widget companion is keyless and widget-scoped: /api/summary works bearer-only.
    const widgetSummary = await httpsJson({
      url: `${baseUrl}/api/summary`,
      cert,
      headers: { Authorization: `Bearer ${pollApproved.body.widgetToken}` },
    });
    expect(widgetSummary.status).toBe(200);

    // Second read must NOT return tokens again
    const pollAgain = await httpsJson({
      url: `${baseUrl}/api/pair/requests/${exRes.body.requestId}`,
      cert,
      headers: { 'X-Pair-Token': qr.tok },
    });
    expect(pollAgain.status).toBe(409);

    // Consumed token reuse fails with 401
    const reuseRes = await httpsJson({
      url: `${baseUrl}/api/pair/exchange`,
      method: 'POST',
      cert,
      body: {
        pairToken: qr.tok,
        deviceName: 'Replay Phone',
        devicePubKey: keys.publicJwk,
      },
    });
    expect(reuseRes.status).toBe(401);

    // 7. New paired device accesses /api/threads with DPoP
    const proof = signDpopProof({
      privateJwk: keys.privateJwk,
      publicJwk: keys.publicJwk,
      htm: 'GET',
      htu: '/api/threads',
      accessToken: pollApproved.body.bearerToken,
    });
    const threadsRes = await httpsJson<{ threads: unknown[] }>({
      url: `${baseUrl}/api/threads`,
      cert,
      headers: {
        Authorization: `Bearer ${pollApproved.body.bearerToken}`,
        DPoP: proof,
      },
    });
    expect(threadsRes.status).toBe(200);
    expect(threadsRes.body.threads).toEqual([]);
  });

  it('handles reject flow without creating a device', async () => {
    const { store, server } = setupTlsDaemon();
    const bound = await server.start();
    const cert = server.certPem()!;
    const baseUrl = `https://${bound.host}:${bound.port}`;

    const startRes = await httpsJson<{ qrUrl: string }>({
      url: `${baseUrl}/api/admin/pair/start`,
      method: 'POST',
      cert,
      body: {},
    });
    const qr = parsePairingQrUrl(startRes.body.qrUrl);
    const keys = generateDeviceKeyPair();

    const exRes = await httpsJson<{ requestId: string }>({
      url: `${baseUrl}/api/pair/exchange`,
      method: 'POST',
      cert,
      body: { pairToken: qr.tok, deviceName: 'RejectMe', devicePubKey: keys.publicJwk },
    });
    expect(exRes.status).toBe(202);

    const rejectRes = await httpsJson({
      url: `${baseUrl}/api/admin/pair/confirm`,
      method: 'POST',
      cert,
      body: { requestId: exRes.body.requestId, approve: false },
    });
    expect(rejectRes.status).toBe(200);
    expect(rejectRes.body).toEqual({ resolved: true, status: 'rejected' });

    const pollRes = await httpsJson({
      url: `${baseUrl}/api/pair/requests/${exRes.body.requestId}`,
      cert,
      headers: { 'X-Pair-Token': qr.tok },
    });
    expect(pollRes.status).toBe(403);
    expect(pollRes.body).toEqual({ status: 'rejected' });
    expect(store.listDevices()).toHaveLength(0);
  });

  it('enforces token/request expiration, 409 single pending request, 400 validation, and 429 rate limit', async () => {
    let nowMs = 1_000_000;
    const { server } = setupTlsDaemon({ pairingTtlMs: 1_000, now: () => nowMs });
    const bound = await server.start();
    const cert = server.certPem()!;
    const baseUrl = `https://${bound.host}:${bound.port}`;

    // Start pairing #1 and let it expire before exchange
    const s1 = await httpsJson<{ qrUrl: string }>({
      url: `${baseUrl}/api/admin/pair/start`,
      method: 'POST',
      cert,
      body: {},
    });
    const qr1 = parsePairingQrUrl(s1.body.qrUrl);
    const keys = generateDeviceKeyPair();

    nowMs += 1_001;
    const expiredEx = await httpsJson({
      url: `${baseUrl}/api/pair/exchange`,
      method: 'POST',
      cert,
      body: { pairToken: qr1.tok, deviceName: 'LatePhone', devicePubKey: keys.publicJwk },
    });
    expect(expiredEx.status).toBe(401);

    // Start pairing #2 and #3; exchange #2 (pending), then try #3 -> 409 conflict
    const s2 = await httpsJson<{ qrUrl: string }>({
      url: `${baseUrl}/api/admin/pair/start`,
      method: 'POST',
      cert,
      body: {},
    });
    const s3 = await httpsJson<{ qrUrl: string }>({
      url: `${baseUrl}/api/admin/pair/start`,
      method: 'POST',
      cert,
      body: {},
    });
    const qr2 = parsePairingQrUrl(s2.body.qrUrl);
    const qr3 = parsePairingQrUrl(s3.body.qrUrl);

    const ex2 = await httpsJson<{ requestId: string }>({
      url: `${baseUrl}/api/pair/exchange`,
      method: 'POST',
      cert,
      body: { pairToken: qr2.tok, deviceName: 'Phone2', devicePubKey: keys.publicJwk },
    });
    expect(ex2.status).toBe(202);

    const ex3 = await httpsJson({
      url: `${baseUrl}/api/pair/exchange`,
      method: 'POST',
      cert,
      body: { pairToken: qr3.tok, deviceName: 'Phone3', devicePubKey: keys.publicJwk },
    });
    expect(ex3.status).toBe(409);

    // Advance past pending expiration -> poll 408, admin pending empty, confirm 408
    nowMs += 1_001;
    const pollExp = await httpsJson({
      url: `${baseUrl}/api/pair/requests/${ex2.body.requestId}`,
      cert,
      headers: { 'X-Pair-Token': qr2.tok },
    });
    expect(pollExp.status).toBe(408);
    expect(pollExp.body).toEqual({ status: 'expired' });

    const adminPending = await httpsJson<{ pending: unknown[] }>({
      url: `${baseUrl}/api/admin/pair/pending`,
      cert,
    });
    expect(adminPending.body.pending).toEqual([]);

    const confirmExp = await httpsJson({
      url: `${baseUrl}/api/admin/pair/confirm`,
      method: 'POST',
      cert,
      body: { requestId: ex2.body.requestId, approve: true },
    });
    expect(confirmExp.status).toBe(408);

    // Bad JWK / bad deviceName -> 400; >5 failures -> 429
    // Note: expiredEx above already counted as failure #1 within the 5-min window!
    const badJwk = await httpsJson({
      url: `${baseUrl}/api/pair/exchange`,
      method: 'POST',
      cert,
      body: { pairToken: qr3.tok, deviceName: 'BadKey', devicePubKey: { kty: 'RSA', n: '123' } },
    });
    expect(badJwk.status).toBe(400); // failure #2

    const badName = await httpsJson({
      url: `${baseUrl}/api/pair/exchange`,
      method: 'POST',
      cert,
      body: { pairToken: qr3.tok, deviceName: '   ', devicePubKey: keys.publicJwk },
    });
    expect(badName.status).toBe(400); // failure #3

    for (let i = 0; i < 2; i += 1) {
      const badTok = await httpsJson({
        url: `${baseUrl}/api/pair/exchange`,
        method: 'POST',
        cert,
        body: { pairToken: 'wrong-token', deviceName: 'Phone', devicePubKey: keys.publicJwk },
      });
      expect(badTok.status).toBe(401); // failures #4 and #5
    }

    // 6th attempt (>5 failures) returns 429 rate_limited
    const rateLimited = await httpsJson<{ error: string }>({
      url: `${baseUrl}/api/pair/exchange`,
      method: 'POST',
      cert,
      body: { pairToken: qr3.tok, deviceName: 'Phone', devicePubKey: keys.publicJwk },
    });
    expect(rateLimited.status).toBe(429);
    expect(rateLimited.body.error).toBe('rate_limited');
  });
});
