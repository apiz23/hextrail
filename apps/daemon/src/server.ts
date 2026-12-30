import { existsSync, readFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { createServer as createHttpsServer, type Server as HttpsServer } from 'node:https';
import os from 'node:os';
import path from 'node:path';
import {
  computeSpkiFingerprint,
  createDpopReplayCache,
  type DpopReplayCache,
} from '@hextrail/crypto';
import {
  ERROR_CODES,
  PROVIDERS,
  type AckFrame,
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
import { verifyRequestDpop } from './dpop.js';
import {
  checkRequestHardening,
  HostAllowlist,
  isLoopbackRemoteAddress,
} from './hardening.js';
import { PairingManager } from './pairing.js';
import { redactSecrets, redactValue } from './redact.js';
import {
  MAX_STATS_WINDOW_DAYS,
  MIN_STATS_WINDOW_DAYS,
  MS_PER_DAY,
  buildStatsResponse,
  splitDailyByProvider,
} from './stats.js';
import type { DashboardUsageReader, ImportedUsage } from './dashboard-usage.js';
import { sha256Hex, type DaemonStore } from './store.js';
import {
  ThreadNotFoundError,
  WorkspaceContainmentError,
  type Supervisor,
} from './supervisor.js';
import { loadOrCreateTlsIdentity, type TlsIdentity } from './tls.js';

const MAX_SUMMARY_BYTES = 1536;
const SUMMARY_TOKEN_DAYS = 7;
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

export type DaemonTlsOptions =
  | { cert: string; key: string }
  | { dir: string; hosts?: string[] };

export interface DaemonServerOptions {
  store: DaemonStore;
  supervisor: Supervisor;
  host?: string;
  port?: number;
  unsafeBind?: boolean;
  pingIntervalMs?: number;
  maxMissedPongs?: number;
  hostName?: string;
  tls?: DaemonTlsOptions;
  allowedHosts?: string[];
  pairingTtlMs?: number;
  now?: () => number;
  pushWake?: { wake(): Promise<boolean> | boolean };
  /** Adds sessions imported by the web dashboard to stats. Off when omitted. */
  dashboardUsage?: DashboardUsageReader;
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
  private readonly tlsOptions?: DaemonTlsOptions;
  private readonly hostAllowlist: HostAllowlist;
  private readonly now: () => number;
  private readonly dpopReplayCache: DpopReplayCache;
  private readonly pairing: PairingManager;
  private readonly pushWake?: { wake(): Promise<boolean> | boolean };
  private readonly dashboardUsage?: DashboardUsageReader;

  private httpServer: Server | HttpsServer | null = null;
  private wss: WebSocketServer | null = null;
  private tlsIdentity: TlsIdentity | null = null;
  private boundPort: number | null = null;
  private readonly clients = new Set<WsClientState>();
  private pingTimer: NodeJS.Timeout | null = null;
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
    this.tlsOptions = options.tls;
    this.now = options.now ?? Date.now;
    this.hostAllowlist = new HostAllowlist(this.host, options.allowedHosts);
    this.dpopReplayCache = createDpopReplayCache(this.now);
    this.pushWake = options.pushWake;
    this.dashboardUsage = options.dashboardUsage;
    this.pairing = new PairingManager({
      store: this.store,
      pairingTtlMs: options.pairingTtlMs,
      now: this.now,
    });

    if (!isLoopbackHost(this.host) && !this.unsafeBind) {
      throw new Error(
        `Refusing to bind non-loopback address "${this.host}" without --unsafe-bind`,
      );
    }
  }

  certPem(): string | null {
    return this.tlsIdentity?.cert ?? null;
  }

  spkiFingerprint(): string | null {
    return this.tlsIdentity?.spkiFingerprint ?? null;
  }

  isTlsEnabled(): boolean {
    return this.tlsIdentity !== null;
  }

  async start(): Promise<{ host: string; port: number }> {
    if (this.httpServer) {
      const addr = this.httpServer.address();
      if (addr && typeof addr === 'object') {
        return { host: this.host, port: addr.port };
      }
    }

    let httpServer: Server | HttpsServer;
    if (this.tlsOptions) {
      const identity: TlsIdentity =
        'cert' in this.tlsOptions
          ? {
              cert: this.tlsOptions.cert,
              key: this.tlsOptions.key,
              spkiFingerprint: computeSpkiFingerprint(this.tlsOptions.cert),
            }
          : await loadOrCreateTlsIdentity(this.tlsOptions.dir, {
              hosts: this.tlsOptions.hosts,
            });
      this.tlsIdentity = identity;
      httpServer = createHttpsServer(
        {
          cert: identity.cert,
          key: identity.key,
          minVersion: 'TLSv1.3',
        },
        (req, res) => {
          void this.handleHttpRequest(req, res);
        },
      );
    } else {
      this.tlsIdentity = null;
      httpServer = createServer((req, res) => {
        void this.handleHttpRequest(req, res);
      });
    }

    const wss = new WebSocketServer({ noServer: true });

    httpServer.on('upgrade', (req, socket, head) => {
      const hardening = checkRequestHardening(req, this.hostAllowlist);
      if (!hardening.ok) {
        socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
        socket.destroy();
        return;
      }

      const url = parseUrl(req);
      if (!url || url.pathname !== '/ws') {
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
    this.boundPort = boundPort;
    return { host: this.host, port: boundPort };
  }

  async stop(): Promise<void> {
    if (this.pingTimer) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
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
    this.boundPort = null;
  }

  disconnectDevice(deviceId: string): void {
    for (const client of this.clients) {
      if (client.deviceId === deviceId) {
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
    const hardening = checkRequestHardening(req, this.hostAllowlist);
    if (!hardening.ok) {
      sendJson(res, hardening.status, {
        error: ERROR_CODES.FORBIDDEN,
        message: hardening.message,
      });
      return;
    }

    const url = parseUrl(req);
    if (!url) {
      sendJson(res, 400, { error: ERROR_CODES.BAD_REQUEST, message: 'Malformed request URL' });
      return;
    }
    const method = (req.method ?? 'GET').toUpperCase();

    if (url.pathname.startsWith('/api/admin/')) {
      if (!isLoopbackRemoteAddress(req.socket.remoteAddress)) {
        sendJson(res, 403, {
          error: ERROR_CODES.FORBIDDEN,
          message: 'Admin endpoints are restricted to loopback peers',
        });
        return;
      }

      if (method === 'POST' && url.pathname === '/api/admin/pair/start') {
        await this.handleAdminPairStart(req, res);
        return;
      }
      if (method === 'GET' && url.pathname === '/api/admin/pair/pending') {
        sendJson(res, 200, { pending: this.pairing.listPending() });
        return;
      }
      if (method === 'POST' && url.pathname === '/api/admin/pair/confirm') {
        await this.handleAdminPairConfirm(req, res);
        return;
      }

      sendJson(res, 404, { error: ERROR_CODES.NOT_FOUND, message: 'Not found' });
      return;
    }

    if (method === 'POST' && url.pathname === '/api/pair/exchange') {
      await this.handlePairExchange(req, res);
      return;
    }

    if (method === 'GET' && url.pathname.startsWith('/api/pair/requests/')) {
      this.handlePairPoll(req, res, url.pathname);
      return;
    }

    if (method === 'GET' && url.pathname === '/api/stats') {
      const auth = this.authenticateHttp(req, res, url.pathname, 'full');
      if (!auth) return;
      this.handleStats(url, res);
      return;
    }

    if (method === 'GET' && url.pathname === '/api/summary') {
      const auth = this.authenticateHttp(req, res, url.pathname, 'widget');
      if (!auth) return;
      this.handleSummary(req, res);
      return;
    }

    if (method === 'GET' && url.pathname === '/api/threads') {
      const auth = this.authenticateHttp(req, res, url.pathname, 'full');
      if (!auth) return;
      const threads = this.store.listThreads().map(redactThread);
      sendJson(res, 200, { threads });
      return;
    }

    if (method === 'POST' && url.pathname === '/api/threads') {
      const auth = this.authenticateHttp(req, res, url.pathname, 'full');
      if (!auth) return;
      await this.handleCreateThread(req, res);
      return;
    }

    sendJson(res, 404, { error: ERROR_CODES.NOT_FOUND, message: 'Not found' });
  }

  private authenticateHttp(
    req: IncomingMessage,
    res: ServerResponse,
    pathname: string,
    requiredScope: 'full' | 'widget',
  ): { deviceId: string; scope: 'full' | 'widget' } | null {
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

    const dpop = verifyRequestDpop({
      req,
      device: auth.device,
      accessToken: token,
      pathname,
      replayCache: this.dpopReplayCache,
      now: this.now(),
    });
    if (!dpop.ok) {
      sendJson(res, 401, {
        error: ERROR_CODES.UNAUTHORIZED,
        message: 'Invalid or missing DPoP proof',
      });
      return null;
    }

    if (requiredScope === 'full' && auth.scope !== 'full') {
      sendJson(res, 403, { error: ERROR_CODES.FORBIDDEN, message: 'Insufficient token scope' });
      return null;
    }

    return { deviceId: auth.device.id, scope: auth.scope };
  }

  private async handleAdminPairStart(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (!this.tlsIdentity) {
      sendJson(res, 400, {
        error: ERROR_CODES.BAD_REQUEST,
        message: 'TLS must be enabled before pairing',
      });
      return;
    }

    let body: Record<string, unknown>;
    try {
      body = await readJsonBody(req);
    } catch (err) {
      sendJson(res, 400, {
        error: ERROR_CODES.BAD_REQUEST,
        message: err instanceof Error ? err.message : 'Invalid JSON body',
      });
      return;
    }

    const port = this.boundPort ?? this.port;
    const defaultHost = formatUrlHost(this.host);
    const defaultUrl = `https://${defaultHost}:${port}`;

    const result = this.pairing.startPairing({
      tailscaleUrl: body.tailscaleUrl,
      lanUrl: body.lanUrl,
      spkiFingerprint: this.tlsIdentity.spkiFingerprint,
      defaultUrl,
    });
    sendJson(res, result.status, result.body);
  }

  private async handleAdminPairConfirm(req: IncomingMessage, res: ServerResponse): Promise<void> {
    let body: Record<string, unknown>;
    try {
      body = await readJsonBody(req);
    } catch (err) {
      sendJson(res, 400, {
        error: ERROR_CODES.BAD_REQUEST,
        message: err instanceof Error ? err.message : 'Invalid JSON body',
      });
      return;
    }

    const result = this.pairing.confirmPairing({
      requestId: body.requestId,
      approve: body.approve,
      hostName: this.hostName,
    });

    if (result.revokedDeviceIds) {
      for (const deviceId of result.revokedDeviceIds) {
        this.disconnectDevice(deviceId);
      }
    }

    sendJson(res, result.status, result.body);
  }

  private async handlePairExchange(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (!this.tlsIdentity) {
      sendJson(res, 400, {
        error: ERROR_CODES.BAD_REQUEST,
        message: 'TLS must be enabled for pairing',
      });
      return;
    }

    let body: Record<string, unknown>;
    try {
      body = await readJsonBody(req);
    } catch (err) {
      sendJson(res, 400, {
        error: ERROR_CODES.BAD_REQUEST,
        message: err instanceof Error ? err.message : 'Invalid JSON body',
      });
      return;
    }

    const result = this.pairing.exchange({
      clientIp: req.socket.remoteAddress,
      body,
    });
    sendJson(res, result.status, result.body);
  }

  private handlePairPoll(req: IncomingMessage, res: ServerResponse, pathname: string): void {
    if (!this.tlsIdentity) {
      sendJson(res, 400, {
        error: ERROR_CODES.BAD_REQUEST,
        message: 'TLS must be enabled for pairing',
      });
      return;
    }

    const rawId = pathname.slice('/api/pair/requests/'.length);
    let requestId: string;
    try {
      requestId = decodeURIComponent(rawId);
    } catch {
      sendJson(res, 400, { error: ERROR_CODES.BAD_REQUEST, message: 'Invalid requestId' });
      return;
    }
    if (!requestId || requestId.includes('/')) {
      sendJson(res, 404, { error: ERROR_CODES.NOT_FOUND, message: 'Not found' });
      return;
    }

    const pairTokenHeader =
      typeof req.headers['x-pair-token'] === 'string' ? req.headers['x-pair-token'].trim() : null;
    const result = this.pairing.pollRequest(requestId, pairTokenHeader || null);
    sendJson(res, result.status, result.body);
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
      imported: this.importedUsage(windowStart, threads),
    });

    const body = JSON.stringify(redactValue(stats));
    res.writeHead(200, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': Buffer.byteLength(body, 'utf8'),
      'Cache-Control': 'no-store',
    });
    res.end(body);
  }

  /** Threads run by `agentd` are also imported by the dashboard, so skip them. */
  private importedUsage(
    sinceMs: number,
    threads: ReadonlyArray<ThreadRow>,
  ): ImportedUsage | undefined {
    const ownSessions = new Set<string>();
    for (const thread of threads) {
      if (thread.provider_session_id) ownSessions.add(thread.provider_session_id);
    }
    return this.dashboardUsage?.read(sinceMs, ownSessions);
  }

  private handleSummary(req: IncomingMessage, res: ServerResponse): void {
    const now = this.now();
    const threads = this.store.listThreads();
    const weekStart = Math.max(0, now - SUMMARY_TOKEN_DAYS * MS_PER_DAY);
    const daily = buildStatsResponse({
      events: this.store.listStatsEvents(weekStart),
      threads,
      now,
      windowDays: SUMMARY_TOKEN_DAYS,
      imported: this.importedUsage(weekStart, threads),
    }).daily.slice(-SUMMARY_TOKEN_DAYS);
    const windowStart = Math.max(0, now - MS_PER_DAY);
    const todayStats = buildStatsResponse({
      events: this.store.listStatsEvents(windowStart),
      threads,
      now,
      windowDays: 1,
      imported: this.importedUsage(windowStart, threads),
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
      tokensByDay: {
        lastDay: daily[daily.length - 1]!.day,
        totals: daily.map((row) => row.totalTokens),
        byProvider: splitDailyByProvider(daily),
      },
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
        tokensByDay: payload.tokensByDay,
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

  private async handleCreateThread(req: IncomingMessage, res: ServerResponse): Promise<void> {
    let body: Record<string, unknown>;
    try {
      body = await readJsonBody(req);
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

    const dpop = verifyRequestDpop({
      req,
      device: auth.device,
      accessToken: token,
      pathname: '/ws',
      replayCache: this.dpopReplayCache,
      now: this.now(),
    });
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
    if (!this.store.isDeviceActive(client.deviceId)) {
      try {
        client.ws.close(1008, 'Device revoked');
      } catch {
        // ignore
      }
      this.clients.delete(client);
      return;
    }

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
    const pingFrame: PingFrame = { type: 'ping', ts: this.now() };
    for (const client of this.clients) {
      if (!this.store.isDeviceActive(client.deviceId)) {
        try {
          client.ws.close(1008, 'Device revoked');
        } catch {
          // ignore
        }
        this.clients.delete(client);
        continue;
      }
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
      if (!this.store.isDeviceActive(client.deviceId)) {
        try {
          client.ws.close(1008, 'Device revoked');
        } catch {
          // ignore
        }
        this.clients.delete(client);
        continue;
      }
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

function parseUrl(req: IncomingMessage): URL | null {
  try {
    return new URL(req.url ?? '/', 'http://127.0.0.1');
  } catch {
    return null;
  }
}

function formatUrlHost(host: string): string {
  const normalized = host.trim().replace(/^\[|\]$/g, '');
  if (!normalized || normalized === '0.0.0.0' || normalized === '::') {
    return '127.0.0.1';
  }
  return normalized.includes(':') ? `[${normalized}]` : normalized;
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

async function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > MAX_BODY_BYTES) {
      throw new Error('Request body too large');
    }
    chunks.push(buf);
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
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
