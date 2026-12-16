import { createPublicKey } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import {
  createServer as createHttpServer,
  type IncomingMessage,
  type Server as HttpServer,
  type ServerResponse,
} from 'node:http';
import { createServer as createHttpsServer, type Server as HttpsServer } from 'node:https';
import os from 'node:os';
import path from 'node:path';
import { parseDpopHeader, verifyRequestSignature } from '@hextrail/crypto';
import {
  ERROR_CODES,
  PROVIDERS,
  devicePublicKeySchema,
  pairExchangeRequestSchema,
  pairPollRequestSchema,
  type AckFrame,
  type DevicePublicKey,
  type PairExchangeResponse,
  type PairPollResponse,
  type PingFrame,
  type Provider,
  type ReplayBatchFrame,
  type ServerEventFrame,
  type SummaryItem,
  type SummaryResponse,
  type ThreadRow,
  type ThreadStatus,
  type WsServerFrame,
} from '@hextrail/protocol';
import { WebSocket, WebSocketServer } from 'ws';
import { redactSecrets, redactValue } from './redact.js';
import {
  MAX_STATS_WINDOW_DAYS,
  MIN_STATS_WINDOW_DAYS,
  MS_PER_DAY,
  buildStatsResponse,
} from './stats.js';
import { sha256Hex, type AuthDeviceResult, type DaemonStore } from './store.js';
import {
  ThreadNotFoundError,
  WorkspaceContainmentError,
  type Supervisor,
} from './supervisor.js';

const MAX_SUMMARY_BYTES = 1536;
const MAX_BODY_BYTES = 64 * 1024;
const VALID_PROVIDERS = new Set<string>(PROVIDERS);

const SUMMARY_STATUS_ORDER: Record<ThreadStatus, number> = {
  waiting_approval: 0,
  running: 1,
  error: 2,
  idle: 3,
  interrupted: 4,
  archived: 5,
};

export interface DaemonServerOptions {
  store: DaemonStore;
  supervisor: Supervisor;
  host?: string;
  port?: number;
  unsafeBind?: boolean;
  pingIntervalMs?: number;
  maxMissedPongs?: number;
  hostName?: string;
  tls?: { certPem: string; keyPem: string };
  allowedHosts?: string[];
  pairingTokenTtlMs?: number;
  pairingSessionTtlMs?: number;
  dpopSkewMs?: number;
  dpopNonceTtlMs?: number;
  revocationPollIntervalMs?: number;
  pairingFailureLimit?: number;
  pairingFailureWindowMs?: number;
  now?: () => number;
  pushWake?: { wake(): Promise<boolean> | boolean };
}

interface WsClientState {
  ws: WebSocket;
  deviceId: string;
  missedPongs: number;
}

export function isLoopbackHost(host: string): boolean {
  const normalized = host.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (normalized === '127.0.0.1' || normalized === '::1' || normalized === 'localhost') {
    return true;
  }
  return /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(normalized);
}

export class DaemonServer {
  private readonly store: DaemonStore;
  private readonly supervisor: Supervisor;
  private readonly host: string;
  private readonly port: number;
  private readonly unsafeBind: boolean;
  private readonly pingIntervalMs: number;
  private readonly maxMissedPongs: number;
  private readonly hostName: string;
  private readonly tls?: { certPem: string; keyPem: string };
  private readonly allowedHostSet: Set<string>;
  private readonly pairingSessionTtlMs: number;
  private readonly dpopSkewMs: number;
  private readonly dpopNonceTtlMs: number;
  private readonly revocationPollIntervalMs: number;
  private readonly pairingFailureLimit: number;
  private readonly pairingFailureWindowMs: number;
  private readonly now: () => number;
  private readonly pushWake?: { wake(): Promise<boolean> | boolean };

  private httpServer: HttpServer | HttpsServer | null = null;
  private wss: WebSocketServer | null = null;
  private readonly clients = new Set<WsClientState>();
  private readonly dpopNonces = new Map<string, number>();
  private readonly pairingFailures = new Map<string, number[]>();
  private pingTimer: NodeJS.Timeout | null = null;
  private revocationTimer: NodeJS.Timeout | null = null;
  private unsubscribeSupervisor: (() => void) | null = null;

  constructor(options: DaemonServerOptions) {
    this.store = options.store;
    this.supervisor = options.supervisor;
    this.host = options.host ?? '127.0.0.1';
    this.port = options.port ?? 8443;
    this.unsafeBind = options.unsafeBind ?? false;
    this.pingIntervalMs = options.pingIntervalMs ?? 15_000;
    this.maxMissedPongs = options.maxMissedPongs ?? 3;
    this.hostName = options.hostName ?? os.hostname();
    this.tls = options.tls;
    this.pairingSessionTtlMs = options.pairingSessionTtlMs ?? 300_000;
    this.dpopSkewMs = options.dpopSkewMs ?? 60_000;
    this.dpopNonceTtlMs = options.dpopNonceTtlMs ?? 120_000;
    this.revocationPollIntervalMs = options.revocationPollIntervalMs ?? 1_000;
    this.pairingFailureLimit = options.pairingFailureLimit ?? 5;
    this.pairingFailureWindowMs = options.pairingFailureWindowMs ?? 300_000;
    this.now = options.now ?? (() => Date.now());
    this.pushWake = options.pushWake;

    if (!isLoopbackHost(this.host) && !this.unsafeBind) {
      throw new Error(
        `Refusing to bind non-loopback address "${this.host}" without --unsafe-bind`,
      );
    }

    this.allowedHostSet = new Set<string>(['localhost', '127.0.0.1', '::1']);
    const candidates = [
      this.host,
      this.hostName,
      this.hostName.endsWith('.local') ? this.hostName : `${this.hostName}.local`,
      ...(options.allowedHosts ?? []),
    ];
    for (const candidate of candidates) {
      const normalized = normalizeAllowedHost(candidate);
      if (normalized) {
        this.allowedHostSet.add(normalized);
      }
    }
  }

  async start(): Promise<{ host: string; port: number; tls: boolean }> {
    if (this.httpServer) {
      const addr = this.httpServer.address();
      if (addr && typeof addr === 'object') {
        return { host: this.host, port: addr.port, tls: Boolean(this.tls) };
      }
    }

    const requestListener = (req: IncomingMessage, res: ServerResponse) => {
      void this.handleHttpRequest(req, res);
    };
    const httpServer: HttpServer | HttpsServer = this.tls
      ? createHttpsServer({ cert: this.tls.certPem, key: this.tls.keyPem }, requestListener)
      : createHttpServer(requestListener);
    const wss = new WebSocketServer({ noServer: true });

    httpServer.on('upgrade', (req, socket, head) => {
      if (!this.isOriginAndHostValid(req)) {
        socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
        socket.destroy();
        return;
      }

      const url = parseUrl(req);
      if (url.pathname !== '/ws') {
        socket.write('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
        socket.destroy();
        return;
      }

      wss.handleUpgrade(req, socket, head, (ws) => {
        this.handleWsConnection(req, ws);
      });
    });

    this.unsubscribeSupervisor = this.supervisor.onEvent((frame) => {
      this.broadcast(frame);
    });

    this.pingTimer = setInterval(() => {
      this.sendHeartbeats();
    }, this.pingIntervalMs);
    this.pingTimer.unref();

    this.revocationTimer = setInterval(() => {
      this.checkRevokedClients();
    }, this.revocationPollIntervalMs);
    this.revocationTimer.unref();

    this.httpServer = httpServer;
    this.wss = wss;

    await new Promise<void>((resolve, reject) => {
      const onError = (err: Error) => {
        httpServer.off('listening', onListening);
        reject(err);
      };
      const onListening = () => {
        httpServer.off('error', onError);
        resolve();
      };
      httpServer.once('error', onError);
      httpServer.once('listening', onListening);
      httpServer.listen(this.port, this.host);
    });

    const address = httpServer.address();
    const boundPort = address && typeof address === 'object' ? address.port : this.port;
    return { host: this.host, port: boundPort, tls: Boolean(this.tls) };
  }

  async stop(): Promise<void> {
    if (this.pingTimer) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
    if (this.revocationTimer) {
      clearInterval(this.revocationTimer);
      this.revocationTimer = null;
    }
    if (this.unsubscribeSupervisor) {
      this.unsubscribeSupervisor();
      this.unsubscribeSupervisor = null;
    }

    for (const client of this.clients) {
      try {
        client.ws.close(1001, 'Server shutting down');
      } catch {
        // ignore
      }
    }
    this.clients.clear();

    if (this.wss) {
      await new Promise<void>((resolve) => {
        this.wss!.close(() => resolve());
      });
      this.wss = null;
    }

    if (this.httpServer) {
      await new Promise<void>((resolve) => {
        this.httpServer!.close(() => resolve());
      });
      this.httpServer = null;
    }
  }

  disconnectDevice(deviceId: string): void {
    for (const client of this.clients) {
      if (client.deviceId === deviceId) {
        client.ws.close(1008, 'Device revoked');
      }
    }
  }

  private isOriginAndHostValid(req: IncomingMessage): boolean {
    if (req.headers.origin !== undefined) {
      return false;
    }
    const rawHost = req.headers.host;
    if (typeof rawHost !== 'string') {
      return false;
    }
    const normalized = extractHostFromHeader(rawHost);
    if (!normalized) {
      return false;
    }
    return this.allowedHostSet.has(normalized);
  }

  private checkRevokedClients(): void {
    if (!this.store.isOpen || this.clients.size === 0) return;
    for (const client of this.clients) {
      if (!this.store.isDeviceActive(client.deviceId)) {
        try {
          client.ws.close(1008, 'Device revoked');
        } catch {
          // ignore
        }
        this.clients.delete(client);
      }
    }
  }

  private async handleHttpRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (!this.isOriginAndHostValid(req)) {
      sendJson(res, 403, {
        error: ERROR_CODES.FORBIDDEN,
        message: 'Forbidden Host or Origin header',
      });
      return;
    }

    const url = parseUrl(req);
    const pathWithQuery = `${url.pathname}${url.search}`;
    const method = (req.method ?? 'GET').toUpperCase();

    if (method === 'POST' && url.pathname === '/api/pair/exchange') {
      await this.handlePairExchange(req, res);
      return;
    }

    if (method === 'POST' && url.pathname === '/api/pair/poll') {
      await this.handlePairPoll(req, res);
      return;
    }

    if (method === 'GET' && url.pathname === '/api/summary') {
      const auth = this.authenticateBearer(req, res, 'widget');
      if (!auth) return;
      const dpop = this.verifyDpopIfRequired(req, auth, pathWithQuery, Buffer.alloc(0));
      if (!dpop.ok) {
        sendJson(res, 401, { error: ERROR_CODES.UNAUTHORIZED, message: dpop.reason });
        return;
      }
      this.handleSummary(req, res);
      return;
    }

    if (method === 'GET' && url.pathname === '/api/stats') {
      const auth = this.authenticateBearer(req, res, 'full');
      if (!auth) return;
      const dpop = this.verifyDpopIfRequired(req, auth, pathWithQuery, Buffer.alloc(0));
      if (!dpop.ok) {
        sendJson(res, 401, { error: ERROR_CODES.UNAUTHORIZED, message: dpop.reason });
        return;
      }
      this.handleStats(url, res);
      return;
    }

    if (method === 'GET' && url.pathname === '/api/threads') {
      const auth = this.authenticateBearer(req, res, 'full');
      if (!auth) return;
      const dpop = this.verifyDpopIfRequired(req, auth, pathWithQuery, Buffer.alloc(0));
      if (!dpop.ok) {
        sendJson(res, 401, { error: ERROR_CODES.UNAUTHORIZED, message: dpop.reason });
        return;
      }
      const threads = this.store.listThreads().map(redactThread);
      sendJson(res, 200, { threads });
      return;
    }

    if (method === 'POST' && url.pathname === '/api/threads') {
      const auth = this.authenticateBearer(req, res, 'full');
      if (!auth) return;
      let rawBody: Buffer;
      try {
        rawBody = await readRawBody(req, MAX_BODY_BYTES);
      } catch (err) {
        sendJson(res, 400, {
          error: ERROR_CODES.BAD_REQUEST,
          message: err instanceof Error ? err.message : 'Failed to read request body',
        });
        return;
      }
      const dpop = this.verifyDpopIfRequired(req, auth, pathWithQuery, rawBody);
      if (!dpop.ok) {
        sendJson(res, 401, { error: ERROR_CODES.UNAUTHORIZED, message: dpop.reason });
        return;
      }
      this.handleCreateThread(rawBody, res);
      return;
    }

    sendJson(res, 404, { error: ERROR_CODES.NOT_FOUND, message: 'Not found' });
  }

  private authenticateBearer(
    req: IncomingMessage,
    res: ServerResponse,
    requiredScope: 'full' | 'widget',
  ): AuthDeviceResult | null {
    const token = extractBearerToken(req);
    if (!token) {
      sendJson(res, 401, { error: ERROR_CODES.UNAUTHORIZED, message: 'Missing bearer token' });
      return null;
    }

    const auth = this.store.authenticateToken(token, req.socket.remoteAddress ?? null);
    if (!auth) {
      sendJson(res, 401, {
        error: ERROR_CODES.UNAUTHORIZED,
        message: 'Invalid or revoked token',
      });
      return null;
    }

    if (requiredScope === 'full' && auth.scope !== 'full') {
      sendJson(res, 403, { error: ERROR_CODES.FORBIDDEN, message: 'Insufficient token scope' });
      return null;
    }

    return auth;
  }

  private verifyDpopIfRequired(
    req: IncomingMessage,
    auth: AuthDeviceResult,
    pathWithQuery: string,
    rawBody: Buffer,
  ): { ok: true } | { ok: false; reason: string } {
    // Widget scope is bearer-only; legacy Phase 1 devices with `{}` JWK are bearer-only.
    if (auth.scope !== 'full') {
      return { ok: true };
    }
    const rawJwk = auth.device.public_key_jwk;
    if (rawJwk === '{}' || rawJwk.trim() === '') {
      return { ok: true };
    }

    let publicKey: DevicePublicKey;
    try {
      const parsedJwk = JSON.parse(rawJwk) as unknown;
      const checked = devicePublicKeySchema.safeParse(parsedJwk);
      if (!checked.success) {
        return { ok: false, reason: 'Invalid stored device public key' };
      }
      publicKey = checked.data;
    } catch {
      return { ok: false, reason: 'Invalid stored device public key' };
    }

    const dpopHeader = req.headers['dpop'];
    if (typeof dpopHeader !== 'string' || dpopHeader.length === 0) {
      return { ok: false, reason: 'Missing DPoP header' };
    }

    const parsedDpop = parseDpopHeader(dpopHeader);
    if (!parsedDpop) {
      return { ok: false, reason: 'Malformed DPoP header' };
    }

    if (parsedDpop.deviceId !== auth.device.id) {
      return { ok: false, reason: 'DPoP deviceId mismatch' };
    }

    const now = this.now();
    if (Math.abs(now - parsedDpop.timestampMs) > this.dpopSkewMs) {
      return { ok: false, reason: 'DPoP timestamp outside allowed skew' };
    }

    const validSig = verifyRequestSignature({
      method: (req.method ?? 'GET').toUpperCase(),
      path: pathWithQuery,
      timestampMs: parsedDpop.timestampMs,
      nonce: parsedDpop.nonce,
      body: rawBody,
      signature: parsedDpop.signature,
      publicKey,
    });
    if (!validSig) {
      return { ok: false, reason: 'Invalid DPoP signature' };
    }

    const nonceKey = `${auth.device.id}\0${parsedDpop.nonce}`;
    const existingExpiry = this.dpopNonces.get(nonceKey);
    if (existingExpiry !== undefined && existingExpiry > now) {
      return { ok: false, reason: 'DPoP nonce replay' };
    }

    this.dpopNonces.set(nonceKey, now + this.dpopNonceTtlMs);
    if (this.dpopNonces.size > 1024) {
      this.pruneDpopNonces(now);
    }

    return { ok: true };
  }

  private pruneDpopNonces(now: number): void {
    for (const [key, expiresAt] of this.dpopNonces) {
      if (expiresAt <= now) {
        this.dpopNonces.delete(key);
      }
    }
  }

  private isPairingRateLimited(endpoint: 'exchange' | 'poll', ip: string, now: number): boolean {
    const key = `${endpoint}:${ip}`;
    const timestamps = this.pairingFailures.get(key);
    if (!timestamps || timestamps.length === 0) return false;
    const cutoff = now - this.pairingFailureWindowMs;
    const active = timestamps.filter((ts) => ts > cutoff);
    if (active.length === 0) {
      this.pairingFailures.delete(key);
      return false;
    }
    if (active.length !== timestamps.length) {
      this.pairingFailures.set(key, active);
    }
    return active.length >= this.pairingFailureLimit;
  }

  private recordPairingFailure(endpoint: 'exchange' | 'poll', ip: string, now: number): void {
    const key = `${endpoint}:${ip}`;
    const cutoff = now - this.pairingFailureWindowMs;
    const existing = this.pairingFailures.get(key) ?? [];
    const active = existing.filter((ts) => ts > cutoff);
    active.push(now);
    this.pairingFailures.set(key, active);
  }

  private async handlePairExchange(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const now = this.now();
    const clientIp = req.socket.remoteAddress ?? 'unknown';

    if (this.isPairingRateLimited('exchange', clientIp, now)) {
      sendJson(res, 429, {
        error: ERROR_CODES.RATE_LIMITED,
        message: 'Too many failed pairing attempts',
      });
      return;
    }

    let rawJson: Record<string, unknown>;
    try {
      const rawBody = await readRawBody(req, MAX_BODY_BYTES);
      rawJson = parseJsonObjectBuffer(rawBody);
    } catch (err) {
      this.recordPairingFailure('exchange', clientIp, now);
      sendJson(res, 400, {
        error: ERROR_CODES.BAD_REQUEST,
        message: err instanceof Error ? err.message : 'Invalid JSON body',
      });
      return;
    }

    const parsed = pairExchangeRequestSchema.safeParse(rawJson);
    if (!parsed.success) {
      this.recordPairingFailure('exchange', clientIp, now);
      sendJson(res, 400, {
        error: ERROR_CODES.BAD_REQUEST,
        message: 'Invalid pair exchange request',
      });
      return;
    }

    if (!isValidEcP256PublicKey(parsed.data.devicePubKey)) {
      this.recordPairingFailure('exchange', clientIp, now);
      sendJson(res, 400, {
        error: ERROR_CODES.BAD_REQUEST,
        message: 'Invalid EC P-256 public key',
      });
      return;
    }

    const consumed = this.store.consumePairingTokenAndCreateSession({
      pairToken: parsed.data.pairToken,
      deviceName: parsed.data.deviceName,
      devicePubKey: parsed.data.devicePubKey,
      sessionTtlMs: this.pairingSessionTtlMs,
      now,
    });

    if (!consumed.ok) {
      this.recordPairingFailure('exchange', clientIp, now);
      sendJson(res, 401, {
        error: ERROR_CODES.UNAUTHORIZED,
        message: 'Invalid or expired pairing token',
      });
      return;
    }

    console.log(
      `[agentd] Pairing request ${consumed.session.id} (${redactSecrets(consumed.session.device_name)}) — SAS: ${consumed.session.sas_code}`,
    );

    const response: PairExchangeResponse = {
      pairingId: consumed.session.id,
      pollToken: consumed.pollToken,
      sasCode: consumed.session.sas_code,
      expiresAt: consumed.session.expires_at,
    };
    sendJson(res, 202, response);
  }

  private async handlePairPoll(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const now = this.now();
    const clientIp = req.socket.remoteAddress ?? 'unknown';

    if (this.isPairingRateLimited('poll', clientIp, now)) {
      sendJson(res, 429, {
        error: ERROR_CODES.RATE_LIMITED,
        message: 'Too many failed pairing attempts',
      });
      return;
    }

    let rawJson: Record<string, unknown>;
    try {
      const rawBody = await readRawBody(req, MAX_BODY_BYTES);
      rawJson = parseJsonObjectBuffer(rawBody);
    } catch (err) {
      this.recordPairingFailure('poll', clientIp, now);
      sendJson(res, 400, {
        error: ERROR_CODES.BAD_REQUEST,
        message: err instanceof Error ? err.message : 'Invalid JSON body',
      });
      return;
    }

    const parsed = pairPollRequestSchema.safeParse(rawJson);
    if (!parsed.success) {
      this.recordPairingFailure('poll', clientIp, now);
      sendJson(res, 400, {
        error: ERROR_CODES.BAD_REQUEST,
        message: 'Invalid pair poll request',
      });
      return;
    }

    const result = this.store.finalizePairingPoll(
      parsed.data.pairingId,
      parsed.data.pollToken,
      now,
    );

    if (!result.ok) {
      this.recordPairingFailure('poll', clientIp, now);
      sendJson(res, 401, {
        error: ERROR_CODES.UNAUTHORIZED,
        message: 'Invalid pairing credentials',
      });
      return;
    }

    if (result.status === 'paired') {
      for (const revokedId of result.revokedDeviceIds) {
        this.disconnectDevice(revokedId);
      }
      const payload: PairPollResponse = {
        status: 'paired',
        deviceId: result.deviceId,
        bearerToken: result.bearerToken,
        widgetToken: result.widgetToken,
        hostName: this.hostName,
      };
      sendJson(res, 200, payload);
      return;
    }

    const payload: PairPollResponse = { status: result.status };
    sendJson(res, 200, payload);
  }

  private handleStats(url: URL, res: ServerResponse): void {
    const windowDays = parseStatsDaysQuery(url);
    if (windowDays === null) {
      sendJson(res, 400, {
        error: ERROR_CODES.BAD_REQUEST,
        message: `Invalid days parameter; expected integer between ${MIN_STATS_WINDOW_DAYS} and ${MAX_STATS_WINDOW_DAYS}`,
      });
      return;
    }

    const now = this.now();
    const windowStart = Math.max(0, now - windowDays * MS_PER_DAY);
    const threads = this.store.listThreads();
    const events = this.store.listStatsEvents(windowStart);
    const stats = buildStatsResponse({
      events,
      threads,
      now,
      windowDays,
    });

    const body = JSON.stringify(redactValue(stats));
    res.writeHead(200, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': Buffer.byteLength(body, 'utf8'),
      'Cache-Control': 'no-store',
    });
    res.end(body);
  }

  private handleSummary(req: IncomingMessage, res: ServerResponse): void {
    const now = this.now();
    const threads = this.store.listThreads();
    const windowStart = Math.max(0, now - MS_PER_DAY);
    const todayStats = buildStatsResponse({
      events: this.store.listStatsEvents(windowStart),
      threads,
      now,
      windowDays: 1,
    });
    const counts = todayStats.statusCounts;

    const sorted = [...threads].sort((a, b) => {
      const orderDiff = SUMMARY_STATUS_ORDER[a.status] - SUMMARY_STATUS_ORDER[b.status];
      if (orderDiff !== 0) return orderDiff;
      return b.last_activity_at - a.last_activity_at;
    });

    const items: SummaryItem[] = sorted.map((t) => ({
      id: t.id,
      title: truncate(redactSecrets(t.title), 80),
      repo: truncate(redactSecrets(path.win32.basename(t.cwd) || path.basename(t.cwd) || 'repo'), 48),
      branch: truncate(redactSecrets(readGitBranch(t.cwd)), 48),
      status: t.status,
      updatedAt: t.last_activity_at,
    }));

    const payload: SummaryResponse = {
      ts: now,
      host: {
        name: truncate(redactSecrets(this.hostName), 64),
        online: true,
      },
      counts,
      items,
      stats: todayStats.totals,
    };

    while (
      Buffer.byteLength(JSON.stringify(payload), 'utf8') >= MAX_SUMMARY_BYTES &&
      payload.items.length > 0
    ) {
      payload.items.pop();
    }

    const stateHash = sha256Hex(
      JSON.stringify({
        host: payload.host,
        counts: payload.counts,
        items: payload.items,
        stats: payload.stats,
      }),
    ).slice(0, 24);
    const etag = `"${stateHash}"`;

    const ifNoneMatch = req.headers['if-none-match'];
    if (matchesEtag(ifNoneMatch, etag)) {
      res.writeHead(304, {
        ETag: etag,
        'Cache-Control': 'no-store',
      });
      res.end();
      return;
    }

    const body = JSON.stringify(payload);
    res.writeHead(200, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': Buffer.byteLength(body, 'utf8'),
      ETag: etag,
      'Cache-Control': 'no-store',
    });
    res.end(body);
  }

  private handleCreateThread(rawBody: Buffer, res: ServerResponse): void {
    let body: Record<string, unknown>;
    try {
      body = parseJsonObjectBuffer(rawBody);
    } catch (err) {
      sendJson(res, 400, {
        error: ERROR_CODES.BAD_REQUEST,
        message: err instanceof Error ? err.message : 'Invalid JSON body',
      });
      return;
    }

    const rawProvider = body.provider ?? body.adapter ?? 'demo';
    if (typeof rawProvider !== 'string' || !VALID_PROVIDERS.has(rawProvider)) {
      sendJson(res, 400, {
        error: ERROR_CODES.BAD_REQUEST,
        message: `Invalid provider: ${String(rawProvider)}`,
      });
      return;
    }
    const provider = rawProvider as Provider;

    const title =
      typeof body.title === 'string' && body.title.trim().length > 0
        ? body.title.trim()
        : `${provider} session`;

    const defaultRoot = this.supervisor.workspaceRoots[0];
    const cwd = typeof body.cwd === 'string' && body.cwd.length > 0 ? body.cwd : defaultRoot;
    if (!cwd) {
      sendJson(res, 400, {
        error: ERROR_CODES.BAD_REQUEST,
        message: 'cwd is required when no default workspace root is configured',
      });
      return;
    }

    const model = typeof body.model === 'string' ? body.model : null;
    const command = typeof body.command === 'string' ? body.command : undefined;
    const args = Array.isArray(body.args)
      ? body.args.filter((a): a is string => typeof a === 'string')
      : undefined;

    try {
      const thread = this.supervisor.createThread({
        title,
        provider,
        cwd,
        model,
        command,
        args,
      });
      sendJson(res, 201, { thread: redactThread(thread) });
    } catch (err) {
      if (err instanceof WorkspaceContainmentError) {
        sendJson(res, 403, { error: ERROR_CODES.FORBIDDEN, message: err.message });
        return;
      }
      sendJson(res, 500, {
        error: ERROR_CODES.INTERNAL,
        message: err instanceof Error ? err.message : 'Failed to create thread',
      });
    }
  }

  private handleWsConnection(req: IncomingMessage, ws: WebSocket): void {
    const token = extractBearerToken(req);
    if (!token) {
      ws.close(1008, 'Unauthorized');
      return;
    }

    const auth = this.store.authenticateToken(token, req.socket.remoteAddress ?? null);
    if (!auth || auth.scope !== 'full') {
      ws.close(1008, 'Unauthorized');
      return;
    }

    const url = parseUrl(req);
    const dpop = this.verifyDpopIfRequired(
      req,
      auth,
      `${url.pathname}${url.search}`,
      Buffer.alloc(0),
    );
    if (!dpop.ok) {
      ws.close(1008, 'Unauthorized');
      return;
    }

    const client: WsClientState = {
      ws,
      deviceId: auth.device.id,
      missedPongs: 0,
    };
    this.clients.add(client);

    ws.on('pong', () => {
      client.missedPongs = 0;
    });

    ws.on('message', (data) => {
      this.handleWsMessage(client, rawDataToString(data));
    });

    ws.on('close', () => {
      this.clients.delete(client);
    });

    ws.on('error', () => {
      this.clients.delete(client);
    });
  }

  private handleWsMessage(client: WsClientState, raw: string): void {
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      this.sendAck(client.ws, '', false, ERROR_CODES.BAD_REQUEST, 'Invalid JSON frame');
      return;
    }

    if (!isRecord(parsed) || typeof parsed.type !== 'string') {
      this.sendAck(client.ws, '', false, ERROR_CODES.BAD_REQUEST, 'Missing frame type');
      return;
    }

    const reqId = typeof parsed.reqId === 'string' ? parsed.reqId : '';

    switch (parsed.type) {
      case 'hello': {
        const globalCursor =
          typeof parsed.globalCursor === 'number' && Number.isFinite(parsed.globalCursor)
            ? parsed.globalCursor
            : 0;
        const cursors: Record<string, number> = {};
        if (isRecord(parsed.cursors)) {
          for (const [k, v] of Object.entries(parsed.cursors)) {
            if (typeof v === 'number' && Number.isFinite(v)) {
              cursors[k] = v;
            }
          }
        }
        const rows = this.store.replayEvents({ globalCursor, cursors });
        const events: ServerEventFrame[] = rows.map((row) => ({
          type: 'event',
          globalId: row.id,
          threadId: row.thread_id,
          seq: row.seq,
          kind: row.kind,
          ts: row.created_at,
          data: redactValue(safeJsonObject(row.payload_json)),
        }));
        const batch: ReplayBatchFrame = { type: 'replay_batch', events };
        this.sendFrame(client.ws, batch);
        return;
      }

      case 'send_prompt': {
        if (!reqId || typeof parsed.threadId !== 'string' || typeof parsed.text !== 'string') {
          this.sendAck(
            client.ws,
            reqId,
            false,
            ERROR_CODES.BAD_REQUEST,
            'send_prompt requires reqId, threadId, and text',
          );
          return;
        }
        try {
          this.supervisor.sendPrompt(parsed.threadId, parsed.text);
          this.sendAck(client.ws, reqId, true);
        } catch (err) {
          if (err instanceof ThreadNotFoundError) {
            this.sendAck(client.ws, reqId, false, ERROR_CODES.NOT_FOUND, err.message);
          } else if (err instanceof WorkspaceContainmentError) {
            this.sendAck(client.ws, reqId, false, ERROR_CODES.FORBIDDEN, err.message);
          } else {
            this.sendAck(
              client.ws,
              reqId,
              false,
              ERROR_CODES.INTERNAL,
              err instanceof Error ? err.message : 'Failed to send prompt',
            );
          }
        }
        return;
      }

      case 'resolve_approval': {
        if (
          !reqId ||
          typeof parsed.approvalId !== 'string' ||
          (parsed.decision !== 'approve' && parsed.decision !== 'reject') ||
          typeof parsed.actionHash !== 'string'
        ) {
          this.sendAck(
            client.ws,
            reqId,
            false,
            ERROR_CODES.BAD_REQUEST,
            'resolve_approval requires reqId, approvalId, decision, and actionHash',
          );
          return;
        }
        const result = this.supervisor.resolveApproval({
          approvalId: parsed.approvalId,
          decision: parsed.decision,
          actionHash: parsed.actionHash,
          deviceId: client.deviceId,
        });
        if (!result.ok) {
          this.sendAck(client.ws, reqId, false, result.error, result.message);
        } else {
          this.sendAck(client.ws, reqId, true);
        }
        return;
      }

      case 'interrupt_thread': {
        if (!reqId || typeof parsed.threadId !== 'string') {
          this.sendAck(
            client.ws,
            reqId,
            false,
            ERROR_CODES.BAD_REQUEST,
            'interrupt_thread requires reqId and threadId',
          );
          return;
        }
        const result = this.supervisor.interruptThread(parsed.threadId);
        if (!result.ok) {
          this.sendAck(client.ws, reqId, false, result.error, result.message);
        } else {
          this.sendAck(client.ws, reqId, true);
        }
        return;
      }

      default:
        this.sendAck(
          client.ws,
          reqId,
          false,
          ERROR_CODES.BAD_REQUEST,
          `Unknown frame type: ${parsed.type}`,
        );
    }
  }

  private sendHeartbeats(): void {
    const pingFrame: PingFrame = { type: 'ping', ts: Date.now() };
    for (const client of this.clients) {
      if (client.ws.readyState !== WebSocket.OPEN) continue;
      if (client.missedPongs >= this.maxMissedPongs) {
        client.ws.terminate();
        this.clients.delete(client);
        continue;
      }
      client.missedPongs += 1;
      try {
        client.ws.ping();
        this.sendFrame(client.ws, pingFrame);
      } catch {
        // socket closing
      }
    }
  }

  private broadcast(frame: WsServerFrame): void {
    const serialized = JSON.stringify(redactValue(frame));
    for (const client of this.clients) {
      if (client.ws.readyState === WebSocket.OPEN) {
        client.ws.send(serialized);
      }
    }
    if (this.pushWake && frame.type === 'event' && frame.kind === 'approval_requested') {
      try {
        void Promise.resolve(this.pushWake.wake()).catch(() => {});
      } catch {
        // Never block or fail event broadcast on push wake errors.
      }
    }
  }

  private sendAck(
    ws: WebSocket,
    reqId: string,
    ok: boolean,
    error?: (typeof ERROR_CODES)[keyof typeof ERROR_CODES],
    message?: string,
  ): void {
    const ack: AckFrame = {
      type: 'ack',
      reqId,
      ok,
      ...(error ? { error } : {}),
      ...(message ? { message: redactSecrets(message) } : {}),
    };
    this.sendFrame(ws, ack);
  }

  private sendFrame(ws: WebSocket, frame: WsServerFrame): void {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(redactValue(frame)));
    }
  }
}

function extractBearerToken(req: IncomingMessage): string | null {
  const header = req.headers.authorization;
  if (typeof header !== 'string') return null;
  const match = /^Bearer\s+(\S+)$/i.exec(header.trim());
  return match?.[1] ?? null;
}

function parseUrl(req: IncomingMessage): URL {
  return new URL(req.url ?? '/', 'http://127.0.0.1');
}

function parseStatsDaysQuery(url: URL): number | null {
  const values = url.searchParams.getAll('days');
  if (values.length === 0) return MIN_STATS_WINDOW_DAYS;
  if (values.length > 1) return null;
  const raw = values[0]!;
  if (!/^\d+$/.test(raw)) return null;
  const parsed = Number(raw);
  if (
    !Number.isInteger(parsed) ||
    parsed < MIN_STATS_WINDOW_DAYS ||
    parsed > MAX_STATS_WINDOW_DAYS
  ) {
    return null;
  }
  return parsed;
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const json = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(json, 'utf8'),
  });
  res.end(json);
}

function normalizeAllowedHost(candidate: string): string | null {
  const trimmed = candidate.trim().toLowerCase();
  if (!trimmed || /[\s@/\\?#]/.test(trimmed)) return null;
  if (trimmed.startsWith('[')) {
    const match = /^\[([^\]]+)\](?::(\d{1,5}))?$/.exec(trimmed);
    if (!match?.[1]) return null;
    if (match[2] !== undefined && Number(match[2]) > 65535) return null;
    return match[1];
  }
  const firstColon = trimmed.indexOf(':');
  const lastColon = trimmed.lastIndexOf(':');
  if (firstColon !== -1 && firstColon === lastColon) {
    const hostPart = trimmed.slice(0, firstColon);
    const portPart = trimmed.slice(firstColon + 1);
    if (!/^\d{1,5}$/.test(portPart) || Number(portPart) > 65535) return null;
    return hostPart || null;
  }
  return trimmed;
}

function extractHostFromHeader(header: string): string | null {
  return normalizeAllowedHost(header);
}

function isValidEcP256PublicKey(jwk: DevicePublicKey): boolean {
  try {
    const key = createPublicKey({
      key: { kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y },
      format: 'jwk',
    });
    return (
      key.asymmetricKeyType === 'ec' && key.asymmetricKeyDetails?.namedCurve === 'prime256v1'
    );
  } catch {
    return false;
  }
}

async function readRawBody(req: IncomingMessage, maxBytes: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > maxBytes) {
      throw new Error('Request body too large');
    }
    chunks.push(buf);
  }
  return Buffer.concat(chunks);
}

function parseJsonObjectBuffer(buf: Buffer): Record<string, unknown> {
  const raw = buf.toString('utf8').trim();
  if (!raw) return {};
  const parsed = JSON.parse(raw) as unknown;
  if (!isRecord(parsed)) {
    throw new Error('JSON body must be an object');
  }
  return parsed;
}

function matchesEtag(header: string | undefined, currentEtag: string): boolean {
  if (!header) return false;
  const strip = (s: string) => s.trim().replace(/^W\//i, '');
  const target = strip(currentEtag);
  return header.split(',').some((candidate) => {
    const cleaned = strip(candidate);
    return cleaned === '*' || cleaned === target;
  });
}

function redactThread(t: ThreadRow): ThreadRow {
  return {
    ...t,
    title: redactSecrets(t.title),
    last_preview: redactSecrets(t.last_preview),
  };
}

function readGitBranch(cwd: string): string {
  try {
    const headPath = path.join(cwd, '.git', 'HEAD');
    if (!existsSync(headPath)) return '';
    const head = readFileSync(headPath, 'utf8').trim();
    if (head.startsWith('ref: refs/heads/')) {
      return head.slice('ref: refs/heads/'.length);
    }
    return head.slice(0, 8);
  } catch {
    return '';
  }
}

function truncate(s: string, max: number): string {
  return s.length <= max ? s : `${s.slice(0, max - 1)}…`;
}

function rawDataToString(data: unknown): string {
  if (typeof data === 'string') return data;
  if (Buffer.isBuffer(data)) return data.toString('utf8');
  if (Array.isArray(data)) return Buffer.concat(data.map((d) => Buffer.from(d))).toString('utf8');
  if (data instanceof ArrayBuffer) return Buffer.from(data).toString('utf8');
  return String(data);
}

function safeJsonObject(raw: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(raw) as unknown;
    return isRecord(parsed) ? parsed : { value: parsed };
  } catch {
    return { raw };
  }
}

function isRecord(val: unknown): val is Record<string, unknown> {
  return val !== null && typeof val === 'object' && !Array.isArray(val);
}
