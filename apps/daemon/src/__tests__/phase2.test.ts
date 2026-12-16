import { mkdtempSync, rmSync } from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import type { TLSSocket } from 'node:tls';
import { afterEach, describe, expect, it } from 'vitest';
import {
  buildDpopHeader,
  computeSpkiFingerprint,
  generateDeviceKeyPair,
  generateTlsMaterial,
  signRequest,
  verifySpkiFingerprint,
} from '@hextrail/crypto';
import type { PairExchangeResponse, PairPollResponse } from '@hextrail/protocol';
import { WebSocket } from 'ws';
import { DaemonServer } from '../server.js';
import { DaemonStore } from '../store.js';
import { Supervisor } from '../supervisor.js';

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    const fn = cleanups.pop()!;
    await fn();
  }
});

interface TestDaemon {
  workspaceRoot: string;
  store: DaemonStore;
  supervisor: Supervisor;
  server: DaemonServer;
  certPem?: string;
  spkiFp?: string;
  setNow: (ts: number) => void;
  getNow: () => number;
}

function setupPhase2Daemon(opts?: {
  tls?: boolean;
  allowedHosts?: string[];
  dpopSkewMs?: number;
  dpopNonceTtlMs?: number;
  revocationPollIntervalMs?: number;
  pairingFailureLimit?: number;
  pairingFailureWindowMs?: number;
  pairingSessionTtlMs?: number;
}): TestDaemon {
  const workspaceRoot = mkdtempSync(path.join(os.tmpdir(), 'agentd-p2-test-'));
  const store = new DaemonStore(':memory:');
  const supervisor = new Supervisor({
    store,
    workspaceRoots: [workspaceRoot],
  });

  let currentNow = 1_700_000_000_000;
  let tlsMat: { certPem: string; keyPem: string; spkiFp: string } | undefined;
  if (opts?.tls) {
    tlsMat = generateTlsMaterial({
      commonName: 'test-host',
      dnsNames: ['localhost', 'test-host.local'],
      ipAddresses: ['127.0.0.1', '::1'],
    });
  }

  const server = new DaemonServer({
    store,
    supervisor,
    host: '127.0.0.1',
    port: 0,
    hostName: 'test-host',
    allowedHosts: opts?.allowedHosts,
    dpopSkewMs: opts?.dpopSkewMs,
    dpopNonceTtlMs: opts?.dpopNonceTtlMs,
    revocationPollIntervalMs: opts?.revocationPollIntervalMs ?? 50,
    pairingFailureLimit: opts?.pairingFailureLimit,
    pairingFailureWindowMs: opts?.pairingFailureWindowMs,
    pairingSessionTtlMs: opts?.pairingSessionTtlMs,
    now: () => currentNow,
    ...(tlsMat ? { tls: { certPem: tlsMat.certPem, keyPem: tlsMat.keyPem } } : {}),
  });

  cleanups.push(async () => {
    supervisor.stopAll();
    await server.stop();
    store.close();
    rmSync(workspaceRoot, { recursive: true, force: true });
  });

  return {
    workspaceRoot,
    store,
    supervisor,
    server,
    certPem: tlsMat?.certPem,
    spkiFp: tlsMat?.spkiFp,
    setNow: (ts: number) => {
      currentNow = ts;
    },
    getNow: () => currentNow,
  };
}

function rawHttpRequest(opts: {
  port: number;
  host?: string;
  method?: string;
  path: string;
  headers?: Record<string, string>;
  body?: string;
  tls?: { certPem: string };
}): Promise<{ status: number; body: string; peerCertPem?: string }> {
  return new Promise((resolve, reject) => {
    const reqOpts: https.RequestOptions = {
      hostname: opts.host ?? '127.0.0.1',
      port: opts.port,
      method: opts.method ?? 'GET',
      path: opts.path,
      headers: opts.headers,
      agent: false,
      ...(opts.tls ? { ca: opts.tls.certPem, rejectUnauthorized: false } : {}),
    };

    const transport = opts.tls ? https : http;
    const req = transport.request(reqOpts, (res) => {
      let peerCertPem: string | undefined;
      if (opts.tls && res.socket && 'getPeerX509Certificate' in res.socket) {
        const x509 = (res.socket as TLSSocket).getPeerX509Certificate();
        peerCertPem = x509?.toString();
      }
      const chunks: Buffer[] = [];
      res.on('data', (chunk: Buffer) => chunks.push(chunk));
      res.on('end', () => {
        resolve({
          status: res.statusCode ?? 0,
          body: Buffer.concat(chunks).toString('utf8'),
          peerCertPem,
        });
      });
    });

    req.on('error', reject);
    if (opts.body !== undefined) {
      req.write(opts.body);
    }
    req.end();
  });
}

function waitForWsUpgradeRejected(
  url: string,
  opts?: { headers?: Record<string, string>; ca?: string },
): Promise<number> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, {
      headers: opts?.headers,
      ...(opts?.ca
        ? { ca: opts.ca, rejectUnauthorized: false, checkServerIdentity: () => undefined }
        : {}),
    });
    ws.on('unexpected-response', (_req, res) => {
      ws.terminate();
      resolve(res.statusCode ?? 0);
    });
    ws.on('open', () => {
      ws.close();
      reject(new Error('Expected WS upgrade to be rejected with HTTP status'));
    });
    ws.on('error', () => {
      // handled by unexpected-response
    });
  });
}

function waitForWsCloseCode(
  url: string,
  opts?: { headers?: Record<string, string>; ca?: string },
): Promise<number> {
  return new Promise((resolve) => {
    const ws = new WebSocket(url, {
      headers: opts?.headers,
      ...(opts?.ca
        ? { ca: opts.ca, rejectUnauthorized: false, checkServerIdentity: () => undefined }
        : {}),
    });
    ws.on('close', (code) => resolve(code));
    ws.on('error', () => {
      // handled by close
    });
  });
}

function connectWsAndHello(
  url: string,
  opts?: { headers?: Record<string, string>; ca?: string },
): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, {
      headers: opts?.headers,
      ...(opts?.ca
        ? { ca: opts.ca, rejectUnauthorized: false, checkServerIdentity: () => undefined }
        : {}),
    });
    let gotReplay = false;
    ws.on('open', () => {
      ws.send(JSON.stringify({ type: 'hello', cursors: {}, globalCursor: 0 }));
    });
    ws.on('message', (raw) => {
      const frame = JSON.parse(raw.toString()) as { type?: string };
      if (frame.type === 'replay_batch') {
        gotReplay = true;
        resolve(ws);
      }
    });
    ws.on('close', (code) => {
      if (!gotReplay) {
        reject(new Error(`WS closed before replay_batch with code ${code}`));
      }
    });
    ws.on('error', (err) => {
      if (!gotReplay) reject(err);
    });
  });
}

describe('DaemonServer Phase 2', () => {
  it('serves HTTPS and WSS with TLS material matching SPKI fingerprint', async () => {
    const { store, server, certPem, spkiFp } = setupPhase2Daemon({ tls: true });
    const bound = await server.start();
    expect(bound.tls).toBe(true);
    expect(certPem).toBeTruthy();
    expect(spkiFp).toBe(computeSpkiFingerprint(certPem!));

    const widget = store.addDevice({ name: 'Widget', widgetOnly: true });
    const res = await rawHttpRequest({
      port: bound.port,
      path: '/api/summary',
      headers: { Authorization: `Bearer ${widget.token}` },
      tls: { certPem: certPem! },
    });
    expect(res.status).toBe(200);
    expect(res.peerCertPem).toBeTruthy();
    expect(verifySpkiFingerprint(res.peerCertPem!, spkiFp!)).toBe(true);

    // Legacy CLI device over WSS
    const legacy = store.addDevice({ name: 'Legacy' });
    const ws = await connectWsAndHello(`wss://127.0.0.1:${bound.port}/ws`, {
      headers: { Authorization: `Bearer ${legacy.token}` },
      ca: certPem,
    });
    ws.close();
  });

  it('enforces strict Host allowlist and rejects ANY Origin header on HTTP and WS upgrade', async () => {
    const { store, server } = setupPhase2Daemon({ allowedHosts: ['100.88.12.4', 'custom.ts.net'] });
    const bound = await server.start();
    const { token } = store.addDevice({ name: 'Legacy' });

    // Allowed hosts succeed
    for (const host of [
      `localhost:${bound.port}`,
      `127.0.0.1:${bound.port}`,
      `[::1]:${bound.port}`,
      `test-host:${bound.port}`,
      `test-host.local:${bound.port}`,
      `100.88.12.4:${bound.port}`,
      'custom.ts.net',
    ]) {
      const ok = await rawHttpRequest({
        port: bound.port,
        path: '/api/threads',
        headers: { Host: host, Authorization: `Bearer ${token}` },
      });
      expect(ok.status).toBe(200);
    }

    // Unknown Host -> 403 on HTTP and WS upgrade
    const badHostHttp = await rawHttpRequest({
      port: bound.port,
      path: '/api/threads',
      headers: { Host: 'evil.com:8443', Authorization: `Bearer ${token}` },
    });
    expect(badHostHttp.status).toBe(403);

    const badHostStatus = await waitForWsUpgradeRejected(`ws://127.0.0.1:${bound.port}/ws`, {
      headers: { Host: 'evil.com:8443', Authorization: `Bearer ${token}` },
    });
    expect(badHostStatus).toBe(403);

    // Missing Host (HTTP/1.0 raw TCP) -> 403
    const missingHostRes = await new Promise<string>((resolve, reject) => {
      const sock = net.connect(bound.port, '127.0.0.1', () => {
        sock.write(`GET /api/threads HTTP/1.0\r\nAuthorization: Bearer ${token}\r\n\r\n`);
      });
      const chunks: Buffer[] = [];
      sock.on('data', (c) => chunks.push(c));
      sock.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
      sock.on('error', reject);
    });
    expect(missingHostRes).toMatch(/^HTTP\/1\.1 403 /);

    // Any Origin header -> 403 on HTTP and WS upgrade
    for (const origin of ['https://localhost', 'http://127.0.0.1:3000', 'null', '']) {
      const originHttp = await rawHttpRequest({
        port: bound.port,
        path: '/api/threads',
        headers: {
          Host: `127.0.0.1:${bound.port}`,
          Origin: origin,
          Authorization: `Bearer ${token}`,
        },
      });
      expect(originHttp.status).toBe(403);

      const originWsStatus = await waitForWsUpgradeRejected(`ws://127.0.0.1:${bound.port}/ws`, {
        headers: {
          Host: `127.0.0.1:${bound.port}`,
          Origin: origin,
          Authorization: `Bearer ${token}`,
        },
      });
      expect(originWsStatus).toBe(403);
    }
  });

  it('completes pairing flow over HTTPS, revokes prior WS client with 1008, and enforces one-time token delivery', async () => {
    const { store, server, certPem, getNow } = setupPhase2Daemon({ tls: true });
    const bound = await server.start();

    // Connect an existing legacy device WS client before re-pairing
    const oldDevice = store.addDevice({ name: 'Old Phone' });
    const oldWs = await connectWsAndHello(`wss://127.0.0.1:${bound.port}/ws`, {
      headers: { Authorization: `Bearer ${oldDevice.token}` },
      ca: certPem,
    });
    const oldWsClosed = new Promise<number>((resolve) => {
      oldWs.once('close', (code) => resolve(code));
    });

    const { pairToken } = store.createPairingToken({ ttlMs: 60_000, now: getNow() });
    const kp = generateDeviceKeyPair();

    // Invalid EC key -> 400
    const badKeyRes = await rawHttpRequest({
      port: bound.port,
      method: 'POST',
      path: '/api/pair/exchange',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        pairToken,
        deviceName: 'Bad Key',
        devicePubKey: { kty: 'EC', crv: 'P-256', x: 'not-valid', y: 'not-valid' },
      }),
      tls: { certPem: certPem! },
    });
    expect(badKeyRes.status).toBe(400);

    // Unknown token -> 401
    const unknownTokRes = await rawHttpRequest({
      port: bound.port,
      method: 'POST',
      path: '/api/pair/exchange',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        pairToken: 'nonexistent-token',
        deviceName: 'iPhone',
        devicePubKey: kp.publicKey,
      }),
      tls: { certPem: certPem! },
    });
    expect(unknownTokRes.status).toBe(401);

    // Valid exchange -> 202
    const exchangeRes = await rawHttpRequest({
      port: bound.port,
      method: 'POST',
      path: '/api/pair/exchange',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        pairToken,
        deviceName: 'iPhone 16 Pro',
        devicePubKey: kp.publicKey,
      }),
      tls: { certPem: certPem! },
    });
    expect(exchangeRes.status).toBe(202);
    const exchange = JSON.parse(exchangeRes.body) as PairExchangeResponse;
    expect(exchange.sasCode).toMatch(/^\d{4}$/);

    // Reusing consumed pairToken -> 401
    const reuseRes = await rawHttpRequest({
      port: bound.port,
      method: 'POST',
      path: '/api/pair/exchange',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        pairToken,
        deviceName: 'Replay',
        devicePubKey: kp.publicKey,
      }),
      tls: { certPem: certPem! },
    });
    expect(reuseRes.status).toBe(401);

    // Poll while pending -> 200 pending
    const poll1 = await rawHttpRequest({
      port: bound.port,
      method: 'POST',
      path: '/api/pair/poll',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pairingId: exchange.pairingId, pollToken: exchange.pollToken }),
      tls: { certPem: certPem! },
    });
    expect(poll1.status).toBe(200);
    expect(JSON.parse(poll1.body)).toEqual({ status: 'pending' });

    // Host approves
    expect(store.approvePairingSession(exchange.pairingId, getNow() + 1000).ok).toBe(true);

    // Poll returns paired with tokens and closes old device WS with 1008
    const poll2 = await rawHttpRequest({
      port: bound.port,
      method: 'POST',
      path: '/api/pair/poll',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pairingId: exchange.pairingId, pollToken: exchange.pollToken }),
      tls: { certPem: certPem! },
    });
    expect(poll2.status).toBe(200);
    const paired = JSON.parse(poll2.body) as PairPollResponse;
    expect(paired.status).toBe('paired');
    if (paired.status !== 'paired') throw new Error('expected paired');
    expect(paired.hostName).toBe('test-host');
    expect(paired.bearerToken).toBeTruthy();
    expect(paired.widgetToken).toBeTruthy();

    expect(await oldWsClosed).toBe(1008);

    // Subsequent poll returns expired (tokens delivered once)
    const poll3 = await rawHttpRequest({
      port: bound.port,
      method: 'POST',
      path: '/api/pair/poll',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pairingId: exchange.pairingId, pollToken: exchange.pollToken }),
      tls: { certPem: certPem! },
    });
    expect(poll3.status).toBe(200);
    expect(JSON.parse(poll3.body)).toEqual({ status: 'expired' });
  });

  it('handles rejected, expired, and rate-limited pairing exchange/poll requests', async () => {
    const { store, server, getNow, setNow } = setupPhase2Daemon({
      pairingFailureLimit: 5,
      pairingFailureWindowMs: 60_000,
      pairingSessionTtlMs: 10_000,
    });
    const bound = await server.start();
    const kp = generateDeviceKeyPair();

    // Rejection + expiry via HTTP poll
    const t1 = store.createPairingToken({ ttlMs: 60_000, now: getNow() });
    const ex1Res = await rawHttpRequest({
      port: bound.port,
      method: 'POST',
      path: '/api/pair/exchange',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pairToken: t1.pairToken, deviceName: 'P1', devicePubKey: kp.publicKey }),
    });
    const ex1 = JSON.parse(ex1Res.body) as PairExchangeResponse;
    store.rejectPairingSession(ex1.pairingId, getNow() + 100);
    const rejectedPoll = await rawHttpRequest({
      port: bound.port,
      method: 'POST',
      path: '/api/pair/poll',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pairingId: ex1.pairingId, pollToken: ex1.pollToken }),
    });
    expect(rejectedPoll.status).toBe(200);
    expect(JSON.parse(rejectedPoll.body)).toEqual({ status: 'rejected' });

    const t2 = store.createPairingToken({ ttlMs: 60_000, now: getNow() });
    const ex2Res = await rawHttpRequest({
      port: bound.port,
      method: 'POST',
      path: '/api/pair/exchange',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pairToken: t2.pairToken, deviceName: 'P2', devicePubKey: kp.publicKey }),
    });
    const ex2 = JSON.parse(ex2Res.body) as PairExchangeResponse;
    setNow(getNow() + 10_000);
    const expiredPoll = await rawHttpRequest({
      port: bound.port,
      method: 'POST',
      path: '/api/pair/poll',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pairingId: ex2.pairingId, pollToken: ex2.pollToken }),
    });
    expect(expiredPoll.status).toBe(200);
    expect(JSON.parse(expiredPoll.body)).toEqual({ status: 'expired' });

    // Rate limiting on /api/pair/exchange: 5 failures -> 6th gets 429
    for (let i = 0; i < 5; i += 1) {
      const r = await rawHttpRequest({
        port: bound.port,
        method: 'POST',
        path: '/api/pair/exchange',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          pairToken: `bad-${i}`,
          deviceName: 'Brute',
          devicePubKey: kp.publicKey,
        }),
      });
      expect(r.status).toBe(401);
    }
    const lockedExchange = await rawHttpRequest({
      port: bound.port,
      method: 'POST',
      path: '/api/pair/exchange',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        pairToken: 'even-more-bad',
        deviceName: 'Brute',
        devicePubKey: kp.publicKey,
      }),
    });
    expect(lockedExchange.status).toBe(429);
    expect(JSON.parse(lockedExchange.body)).toMatchObject({ error: 'rate_limited' });

    // Rate limiting on /api/pair/poll: 5 failures -> 6th gets 429
    for (let i = 0; i < 5; i += 1) {
      const r = await rawHttpRequest({
        port: bound.port,
        method: 'POST',
        path: '/api/pair/poll',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pairingId: ex1.pairingId, pollToken: `bad-${i}` }),
      });
      expect(r.status).toBe(401);
    }
    const lockedPoll = await rawHttpRequest({
      port: bound.port,
      method: 'POST',
      path: '/api/pair/poll',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pairingId: ex1.pairingId, pollToken: ex1.pollToken }),
    });
    expect(lockedPoll.status).toBe(429);

    // Window expiry lifts lockout
    setNow(getNow() + 60_001);
    const t3 = store.createPairingToken({ ttlMs: 60_000, now: getNow() });
    const afterWindow = await rawHttpRequest({
      port: bound.port,
      method: 'POST',
      path: '/api/pair/exchange',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        pairToken: t3.pairToken,
        deviceName: 'Legit',
        devicePubKey: kp.publicKey,
      }),
    });
    expect(afterWindow.status).toBe(202);
  });

  it('enforces DPoP on keyed full-scope HTTP + WS, blocks replays/skew/tampering, and keeps widget bearer-only', async () => {
    const { workspaceRoot, store, server, certPem, getNow, setNow } = setupPhase2Daemon({
      tls: true,
      dpopSkewMs: 30_000,
      dpopNonceTtlMs: 60_000,
    });
    const bound = await server.start();

    // Pair a real keyed device
    const kp = generateDeviceKeyPair();
    const { pairToken } = store.createPairingToken({ ttlMs: 60_000, now: getNow() });
    const ex = store.consumePairingTokenAndCreateSession({
      pairToken,
      deviceName: 'DPoP Phone',
      devicePubKey: kp.publicKey,
      now: getNow(),
    });
    if (!ex.ok) throw new Error('expected ok');
    store.approvePairingSession(ex.session.id, getNow());
    const finalized = store.finalizePairingPoll(ex.session.id, ex.pollToken, getNow());
    if (!finalized.ok || finalized.status !== 'paired') throw new Error('expected paired');
    const { deviceId, bearerToken, widgetToken } = finalized;

    // Missing DPoP -> 401 on GET /api/threads and POST /api/threads, 1008 on WS
    const noDpopHttp = await rawHttpRequest({
      port: bound.port,
      path: '/api/threads',
      headers: { Authorization: `Bearer ${bearerToken}` },
      tls: { certPem: certPem! },
    });
    expect(noDpopHttp.status).toBe(401);

    const noDpopWsCode = await waitForWsCloseCode(`wss://127.0.0.1:${bound.port}/ws`, {
      headers: { Authorization: `Bearer ${bearerToken}` },
      ca: certPem,
    });
    expect(noDpopWsCode).toBe(1008);

    // Valid DPoP on GET /api/threads?limit=10
    const makeDpop = (method: string, reqPath: string, nonce: string, body = '', ts = getNow()) => {
      const sig = signRequest({
        method,
        path: reqPath,
        timestampMs: ts,
        nonce,
        body,
        privateKeyJwk: kp.privateKeyJwk,
      });
      return buildDpopHeader({ deviceId, timestampMs: ts, nonce, signature: sig });
    };

    const dpop1 = makeDpop('GET', '/api/threads?limit=10', 'nonce-1');
    const okGet = await rawHttpRequest({
      port: bound.port,
      path: '/api/threads?limit=10',
      headers: { Authorization: `Bearer ${bearerToken}`, DPoP: dpop1 },
      tls: { certPem: certPem! },
    });
    expect(okGet.status).toBe(200);

    // Replay of same nonce within dpopNonceTtlMs -> 401
    const replayGet = await rawHttpRequest({
      port: bound.port,
      path: '/api/threads?limit=10',
      headers: { Authorization: `Bearer ${bearerToken}`, DPoP: dpop1 },
      tls: { certPem: certPem! },
    });
    expect(replayGet.status).toBe(401);

    // Expired timestamp skew -> 401
    const skewed = makeDpop('GET', '/api/threads', 'nonce-skew', '', getNow() - 31_000);
    const skewRes = await rawHttpRequest({
      port: bound.port,
      path: '/api/threads',
      headers: { Authorization: `Bearer ${bearerToken}`, DPoP: skewed },
      tls: { certPem: certPem! },
    });
    expect(skewRes.status).toBe(401);

    // Tampered body -> 401
    const signedBody = JSON.stringify({ title: 'Legit', provider: 'demo', cwd: workspaceRoot });
    const tamperedBody = JSON.stringify({ title: 'Evil', provider: 'demo', cwd: workspaceRoot });
    const postDpop = makeDpop('POST', '/api/threads', 'nonce-post-1', signedBody);
    const tamperedRes = await rawHttpRequest({
      port: bound.port,
      method: 'POST',
      path: '/api/threads',
      headers: {
        Authorization: `Bearer ${bearerToken}`,
        DPoP: postDpop,
        'Content-Type': 'application/json',
      },
      body: tamperedBody,
      tls: { certPem: certPem! },
    });
    expect(tamperedRes.status).toBe(401);

    // Valid POST /api/threads with matching raw body
    const postDpopOk = makeDpop('POST', '/api/threads', 'nonce-post-2', signedBody);
    const okPost = await rawHttpRequest({
      port: bound.port,
      method: 'POST',
      path: '/api/threads',
      headers: {
        Authorization: `Bearer ${bearerToken}`,
        DPoP: postDpopOk,
        'Content-Type': 'application/json',
      },
      body: signedBody,
      tls: { certPem: certPem! },
    });
    expect(okPost.status).toBe(201);

    // Valid DPoP on WSS /ws succeeds, replay on WS closes 1008
    const wsDpop = makeDpop('GET', '/ws', 'nonce-ws-1');
    const okWs = await connectWsAndHello(`wss://127.0.0.1:${bound.port}/ws`, {
      headers: { Authorization: `Bearer ${bearerToken}`, DPoP: wsDpop },
      ca: certPem,
    });
    okWs.close();

    const replayWsCode = await waitForWsCloseCode(`wss://127.0.0.1:${bound.port}/ws`, {
      headers: { Authorization: `Bearer ${bearerToken}`, DPoP: wsDpop },
      ca: certPem,
    });
    expect(replayWsCode).toBe(1008);

    // Once nonce TTL expires, new timestamp with same nonce is accepted
    setNow(getNow() + 60_001);
    const reusedNonceAfterTtl = makeDpop('GET', '/api/threads', 'nonce-1');
    const afterTtlRes = await rawHttpRequest({
      port: bound.port,
      path: '/api/threads',
      headers: { Authorization: `Bearer ${bearerToken}`, DPoP: reusedNonceAfterTtl },
      tls: { certPem: certPem! },
    });
    expect(afterTtlRes.status).toBe(200);

    // Widget token works on GET /api/summary WITHOUT DPoP, forbidden on /api/threads
    const widgetSummary = await rawHttpRequest({
      port: bound.port,
      path: '/api/summary',
      headers: { Authorization: `Bearer ${widgetToken}` },
      tls: { certPem: certPem! },
    });
    expect(widgetSummary.status).toBe(200);

    const widgetThreads = await rawHttpRequest({
      port: bound.port,
      path: '/api/threads',
      headers: { Authorization: `Bearer ${widgetToken}` },
      tls: { certPem: certPem! },
    });
    expect(widgetThreads.status).toBe(403);
  });

  it('closes connected WS client with 1008 via revocation polling when device is revoked out-of-band', async () => {
    const { store, server } = setupPhase2Daemon({ revocationPollIntervalMs: 30 });
    const bound = await server.start();
    const { device, token } = store.addDevice({ name: 'Revokable' });

    const ws = await connectWsAndHello(`ws://127.0.0.1:${bound.port}/ws`, {
      headers: { Authorization: `Bearer ${token}` },
    });

    const closedPromise = new Promise<number>((resolve) => {
      ws.once('close', (code) => resolve(code));
    });

    // Simulate out-of-band CLI revocation without calling server.disconnectDevice directly
    store.revokeDevice(device.id);

    expect(await closedPromise).toBe(1008);
  });
});
