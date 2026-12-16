/**
 * Pure-TS WebSocket client controller and derived thread/approval state machine.
 *
 * Zero React Native imports so all state derivation, replay handling, sorting,
 * backoff, command serialization, and approval tracking are unit-tested in Vitest.
 */

import {
  isRiskLevel,
  isThreadStatus,
  safeParseWsServerFrame,
  serializeWsFrame,
  type AckFrame,
  type ApprovalDecision,
  type HelloFrame,
  type InterruptThreadFrame,
  type ResolveApprovalFrame,
  type RiskLevel,
  type SendPromptFrame,
  type ServerEventFrame,
  type SummaryResponse,
  type ThreadRow,
  type ThreadStatus,
  type WsClientFrame,
  type WsServerFrame,
} from '@hextrail/protocol';
import { extractDiffsFromEvents, type DiffFile } from './diff.js';
import { createDpopHeader, type DevicePrivateKeyJwk } from './dpop.js';
import type { TransportKind } from './probe.js';

export type ConnectionStatus =
  | 'disconnected'
  | 'connecting'
  | 'connected'
  | 'reconnecting'
  | 'host_asleep'
  | 'revoked';

export type ConnectionPill = 'LAN' | 'Tailscale' | 'Reconnecting' | 'Host Asleep';

export interface PendingApproval {
  approvalId: string;
  threadId: string;
  tool: string;
  input: unknown;
  actionHash: string;
  riskLevel: RiskLevel;
  reason?: string;
  ruleId?: string;
  createdAt: number;
}

export interface DerivedThread {
  id: string;
  title: string;
  provider: string;
  repo?: string;
  branch?: string;
  status: ThreadStatus;
  lastSeq: number;
  lastPreview: string;
  lastActivityAt: number;
  pendingApprovalCount: number;
  eventCount: number;
}

export interface ThreadCounts {
  waitingApproval: number;
  running: number;
  error: number;
  idle: number;
}

export interface WsControllerState {
  connectionStatus: ConnectionStatus;
  transport: TransportKind | null;
  endpointUrl: string | null;
  spkiFp: string | null;
  hostName: string | null;
  latencyMs: number | null;
  lastConnectedAt: number | null;
  lastEventAt: number | null;
  lastPingAt: number | null;
  lastError: string | null;
  reconnectAttempt: number;
  globalCursor: number;
  cursors: Record<string, number>;
  threads: DerivedThread[];
  eventsByThread: Record<string, ServerEventFrame[]>;
  pendingApprovalsByThread: Record<string, PendingApproval[]>;
  counts: ThreadCounts;
  lastAck: AckFrame | null;
}

export const THREAD_SORT_ORDER: Record<ThreadStatus, number> = {
  waiting_approval: 0,
  running: 1,
  error: 2,
  idle: 3,
  interrupted: 4,
  archived: 5,
};

export const HOST_ASLEEP_STALE_MS = 15 * 60 * 1000;

/**
 * Pinned thread sort order:
 * `waiting_approval > running > error > idle > interrupted > archived`,
 * then most recently active (`lastActivityAt DESC`), then `id ASC`.
 */
export function sortThreads(threads: readonly DerivedThread[]): DerivedThread[] {
  return [...threads].sort((a, b) => {
    const orderDiff = THREAD_SORT_ORDER[a.status] - THREAD_SORT_ORDER[b.status];
    if (orderDiff !== 0) return orderDiff;
    if (a.lastActivityAt !== b.lastActivityAt) {
      return b.lastActivityAt - a.lastActivityAt;
    }
    return a.id.localeCompare(b.id);
  });
}

export function computeThreadCounts(threads: readonly DerivedThread[]): ThreadCounts {
  const counts: ThreadCounts = { waitingApproval: 0, running: 0, error: 0, idle: 0 };
  for (const t of threads) {
    if (t.status === 'waiting_approval') counts.waitingApproval += 1;
    else if (t.status === 'running') counts.running += 1;
    else if (t.status === 'error') counts.error += 1;
    else if (t.status === 'idle') counts.idle += 1;
  }
  return counts;
}

/**
 * Derives the top-level connection badge shown on ThreadsScreen.
 */
export function deriveConnectionPill(
  state: Pick<
    WsControllerState,
    'connectionStatus' | 'transport' | 'lastConnectedAt' | 'lastEventAt'
  >,
  nowMs = Date.now(),
): ConnectionPill {
  if (state.connectionStatus === 'connected') {
    const lastSeen = state.lastEventAt ?? state.lastConnectedAt;
    if (lastSeen !== null && nowMs - lastSeen > HOST_ASLEEP_STALE_MS) {
      return 'Host Asleep';
    }
    return state.transport === 'lan' ? 'LAN' : 'Tailscale';
  }
  if (state.connectionStatus === 'connecting' || state.connectionStatus === 'reconnecting') {
    return 'Reconnecting';
  }
  return 'Host Asleep';
}

/* ------------------------------------------------------------------ */
/* URL + Auth header builders                                          */
/* ------------------------------------------------------------------ */

export function buildWsUrl(baseUrl: string, bearerToken?: string): string {
  const parsed = new URL(baseUrl);
  let wsProtocol: string;
  if (parsed.protocol === 'https:') {
    wsProtocol = 'wss:';
  } else if (parsed.protocol === 'http:') {
    wsProtocol = 'ws:';
  } else if (parsed.protocol === 'wss:' || parsed.protocol === 'ws:') {
    wsProtocol = parsed.protocol;
  } else {
    throw new Error(`Unsupported endpoint protocol for WebSocket: ${parsed.protocol}`);
  }
  const base = `${wsProtocol}//${parsed.host}/ws`;
  if (bearerToken) {
    const params = new URLSearchParams();
    params.set('bearer', bearerToken);
    return `${base}?${params.toString()}`;
  }
  return base;
}

export interface WsConnectAuthParams {
  baseUrl: string;
  deviceId: string;
  bearerToken: string;
  privateKey?: Uint8Array | DevicePrivateKeyJwk;
  timestampMs?: number;
  nonce?: string;
  includeBearerInUrl?: boolean;
}

export interface WsConnectDescriptor {
  url: string;
  headers: Record<string, string>;
}

/**
 * Builds the WebSocket URL and upgrade auth headers (`Authorization: Bearer` +
 * `DPoP` signed over `GET /ws` with empty body).
 */
export function buildWsConnectDescriptor(params: WsConnectAuthParams): WsConnectDescriptor {
  const url = buildWsUrl(
    params.baseUrl,
    params.includeBearerInUrl ? params.bearerToken : undefined,
  );
  const headers: Record<string, string> = {
    Authorization: `Bearer ${params.bearerToken}`,
  };
  if (params.privateKey) {
    headers.DPoP = createDpopHeader({
      deviceId: params.deviceId,
      method: 'GET',
      path: '/ws',
      body: '',
      privateKey: params.privateKey,
      timestampMs: params.timestampMs,
      nonce: params.nonce,
    });
  }
  return { url, headers };
}

/* ------------------------------------------------------------------ */
/* Command builders                                                    */
/* ------------------------------------------------------------------ */

let reqCounter = 0;

export function nextRequestId(prefix = 'req'): string {
  reqCounter += 1;
  return `${prefix}_${Date.now().toString(36)}_${reqCounter}`;
}

export function buildHelloFrame(
  cursors: Record<string, number>,
  globalCursor?: number,
): HelloFrame {
  const frame: HelloFrame = {
    type: 'hello',
    cursors: { ...cursors },
  };
  if (globalCursor !== undefined && globalCursor >= 0) {
    frame.globalCursor = globalCursor;
  }
  return frame;
}

export function buildSendPromptFrame(input: {
  threadId: string;
  text: string;
  reqId?: string;
}): SendPromptFrame {
  return {
    type: 'send_prompt',
    reqId: input.reqId ?? nextRequestId('prompt'),
    threadId: input.threadId,
    text: input.text,
  };
}

export function buildResolveApprovalFrame(input: {
  approvalId: string;
  decision: ApprovalDecision;
  actionHash: string;
  reqId?: string;
}): ResolveApprovalFrame {
  return {
    type: 'resolve_approval',
    reqId: input.reqId ?? nextRequestId('approval'),
    approvalId: input.approvalId,
    decision: input.decision,
    actionHash: input.actionHash,
  };
}

export function buildInterruptThreadFrame(input: {
  threadId: string;
  reqId?: string;
}): InterruptThreadFrame {
  return {
    type: 'interrupt_thread',
    reqId: input.reqId ?? nextRequestId('interrupt'),
    threadId: input.threadId,
  };
}

/* ------------------------------------------------------------------ */
/* Exponential reconnect backoff                                       */
/* ------------------------------------------------------------------ */

export function computeReconnectDelayMs(
  attempt: number,
  options?: {
    baseDelayMs?: number;
    maxDelayMs?: number;
    jitterRatio?: number;
    random?: () => number;
  },
): number {
  const base = options?.baseDelayMs ?? 500;
  const max = options?.maxDelayMs ?? 30_000;
  const jitterRatio = options?.jitterRatio ?? 0.2;
  const random = options?.random ?? Math.random;

  const exp = Math.min(max, base * Math.pow(2, Math.max(0, attempt)));
  if (jitterRatio <= 0) {
    return Math.round(exp);
  }
  const jitter = exp * jitterRatio * (random() * 2 - 1);
  return Math.max(100, Math.round(Math.min(max, exp + jitter)));
}

/* ------------------------------------------------------------------ */
/* Socket abstraction (injectable for tests & RN WebSocket)            */
/* ------------------------------------------------------------------ */

export interface WebSocketLike {
  readonly readyState: number;
  onopen: ((event?: unknown) => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
  onerror: ((event?: unknown) => void) | null;
  onclose: ((event: { code?: number; reason?: string }) => void) | null;
  send(data: string): void;
  close(code?: number, reason?: string): void;
}

export type WebSocketFactory = (url: string, headers: Record<string, string>) => WebSocketLike;

const WS_OPEN = 1;

function defaultWebSocketFactory(url: string, headers: Record<string, string>): WebSocketLike {
  // React Native's global WebSocket accepts (url, protocols, { headers }).
  const RNWebSocket = globalThis.WebSocket as unknown as new (
    u: string,
    protocols?: string | string[],
    options?: { headers?: Record<string, string> },
  ) => WebSocketLike;
  return new RNWebSocket(url, undefined, { headers });
}

/* ------------------------------------------------------------------ */
/* Pure state helpers                                                  */
/* ------------------------------------------------------------------ */

export function createInitialWsState(): WsControllerState {
  return {
    connectionStatus: 'disconnected',
    transport: null,
    endpointUrl: null,
    spkiFp: null,
    hostName: null,
    latencyMs: null,
    lastConnectedAt: null,
    lastEventAt: null,
    lastPingAt: null,
    lastError: null,
    reconnectAttempt: 0,
    globalCursor: 0,
    cursors: {},
    threads: [],
    eventsByThread: {},
    pendingApprovalsByThread: {},
    counts: { waitingApproval: 0, running: 0, error: 0, idle: 0 },
    lastAck: null,
  };
}

function extractPreview(event: ServerEventFrame): string | null {
  const data = event.data;
  switch (event.kind) {
    case 'user_prompt':
      return typeof data.text === 'string' ? data.text : null;
    case 'assistant_delta':
      if (typeof data.text === 'string') return data.text;
      if (typeof data.delta === 'string') return data.delta;
      return null;
    case 'tool_call': {
      const tool =
        typeof data.tool === 'string'
          ? data.tool
          : typeof data.toolName === 'string'
            ? data.toolName
            : typeof data.name === 'string'
              ? data.name
              : 'tool';
      return `Tool: ${tool}`;
    }
    case 'tool_result': {
      const tool = typeof data.tool === 'string' ? data.tool : 'tool';
      return typeof data.summary === 'string' ? data.summary : `Result: ${tool}`;
    }
    case 'approval_requested': {
      const tool = typeof data.tool === 'string' ? data.tool : 'action';
      return `Approval required: ${tool}`;
    }
    case 'approval_resolved': {
      const decision = typeof data.decision === 'string' ? data.decision : 'resolved';
      const tool = typeof data.tool === 'string' ? data.tool : 'action';
      return `Approval ${decision}: ${tool}`;
    }
    case 'pty_output':
      return typeof data.chunk === 'string'
        ? data.chunk
        : typeof data.text === 'string'
          ? data.text
          : null;
    case 'error':
      return typeof data.message === 'string' ? data.message : 'Agent error';
    case 'status_change':
      return null;
  }
}

function truncatePreview(text: string, maxLen = 140): string {
  const normalized = text.replace(/\s+/g, ' ').trim();
  if (normalized.length <= maxLen) return normalized;
  return `${normalized.slice(0, maxLen - 1)}…`;
}

function parsePendingApprovalFromEvent(event: ServerEventFrame): PendingApproval | null {
  if (event.kind !== 'approval_requested') return null;
  const data = event.data;
  const approvalId = typeof data.approvalId === 'string' ? data.approvalId : '';
  const actionHash = typeof data.actionHash === 'string' ? data.actionHash : '';
  if (!approvalId || !actionHash) return null;

  const tool =
    typeof data.tool === 'string'
      ? data.tool
      : typeof data.toolName === 'string'
        ? data.toolName
        : 'unknown';
  const riskRaw = data.riskLevel ?? data.risk;
  const riskLevel: RiskLevel = isRiskLevel(riskRaw) ? riskRaw : 'high';
  const reason = typeof data.reason === 'string' ? data.reason : undefined;
  const ruleId = typeof data.ruleId === 'string' ? data.ruleId : undefined;

  return {
    approvalId,
    threadId: event.threadId,
    tool,
    input: 'input' in data ? data.input : data.args ?? {},
    actionHash,
    riskLevel,
    ...(reason ? { reason } : {}),
    ...(ruleId ? { ruleId } : {}),
    createdAt: event.ts,
  };
}

function applySingleEvent(
  threadsMap: Map<string, DerivedThread>,
  eventsByThread: Record<string, ServerEventFrame[]>,
  pendingApprovalsByThread: Record<string, PendingApproval[]>,
  cursors: Record<string, number>,
  globalCursorRef: { value: number },
  event: ServerEventFrame,
): void {
  const existingCursor = cursors[event.threadId] ?? 0;
  const list = eventsByThread[event.threadId] ?? [];

  // Deduplicate by per-thread seq
  if (event.seq <= existingCursor && list.some((e) => e.seq === event.seq)) {
    return;
  }

  const nextList = [...list, event].sort((a, b) => a.seq - b.seq);
  eventsByThread[event.threadId] = nextList;
  cursors[event.threadId] = Math.max(existingCursor, event.seq);
  globalCursorRef.value = Math.max(globalCursorRef.value, event.globalId);

  const existingThread = threadsMap.get(event.threadId);
  const titleFromData =
    typeof event.data.title === 'string' && event.data.title.trim().length > 0
      ? event.data.title.trim()
      : undefined;
  const providerFromData =
    typeof event.data.provider === 'string' && event.data.provider.trim().length > 0
      ? event.data.provider.trim()
      : undefined;
  const repoFromData =
    typeof event.data.repo === 'string' && event.data.repo.trim().length > 0
      ? event.data.repo.trim()
      : undefined;
  const branchFromData =
    typeof event.data.branch === 'string' && event.data.branch.trim().length > 0
      ? event.data.branch.trim()
      : undefined;

  const thread: DerivedThread = existingThread
    ? { ...existingThread }
    : {
        id: event.threadId,
        title: titleFromData ?? `Thread ${event.threadId.slice(0, 8)}`,
        provider: providerFromData ?? 'agent',
        status: 'idle',
        lastSeq: 0,
        lastPreview: '',
        lastActivityAt: event.ts,
        pendingApprovalCount: 0,
        eventCount: 0,
      };

  if (titleFromData) thread.title = titleFromData;
  if (providerFromData) thread.provider = providerFromData;
  if (repoFromData) thread.repo = repoFromData;
  if (branchFromData) thread.branch = branchFromData;

  thread.lastSeq = Math.max(thread.lastSeq, event.seq);
  thread.lastActivityAt = Math.max(thread.lastActivityAt, event.ts);
  thread.eventCount = nextList.length;

  const preview = extractPreview(event);
  if (preview !== null && preview.trim().length > 0) {
    thread.lastPreview = truncatePreview(preview);
  }

  let pending = [...(pendingApprovalsByThread[event.threadId] ?? [])];

  if (event.kind === 'approval_requested') {
    const approval = parsePendingApprovalFromEvent(event);
    if (approval && !pending.some((p) => p.approvalId === approval.approvalId)) {
      pending.push(approval);
    }
    thread.status = 'waiting_approval';
  } else if (event.kind === 'approval_resolved') {
    const resolvedId = typeof event.data.approvalId === 'string' ? event.data.approvalId : '';
    if (resolvedId) {
      pending = pending.filter((p) => p.approvalId !== resolvedId);
    }
    if (pending.length === 0 && thread.status === 'waiting_approval') {
      thread.status = 'running';
    }
  } else if (event.kind === 'status_change') {
    if (isThreadStatus(event.data.status)) {
      thread.status = event.data.status;
    }
  } else if (event.kind === 'error') {
    if (pending.length === 0) {
      thread.status = 'error';
    }
  }

  if (pending.length > 0) {
    thread.status = 'waiting_approval';
  }

  pendingApprovalsByThread[event.threadId] = pending;
  thread.pendingApprovalCount = pending.length;
  threadsMap.set(event.threadId, thread);
}

/**
 * Pure reducer applying a validated `WsServerFrame` to `WsControllerState`.
 */
export function applyServerFrame(
  state: WsControllerState,
  frame: WsServerFrame,
  nowMs = Date.now(),
): WsControllerState {
  if (frame.type === 'ping') {
    return {
      ...state,
      lastPingAt: frame.ts,
      lastEventAt: nowMs,
    };
  }

  if (frame.type === 'ack') {
    return {
      ...state,
      lastAck: frame,
      lastEventAt: nowMs,
      lastError: frame.ok ? state.lastError : frame.message ?? frame.error ?? 'Command failed',
    };
  }

  const eventsToApply = frame.type === 'replay_batch' ? frame.events : [frame];
  const threadsMap = new Map<string, DerivedThread>(state.threads.map((t) => [t.id, t]));
  const eventsByThread: Record<string, ServerEventFrame[]> = { ...state.eventsByThread };
  const pendingApprovalsByThread: Record<string, PendingApproval[]> = {
    ...state.pendingApprovalsByThread,
  };
  const cursors: Record<string, number> = { ...state.cursors };
  const globalCursorRef = { value: state.globalCursor };

  for (const ev of eventsToApply) {
    applySingleEvent(
      threadsMap,
      eventsByThread,
      pendingApprovalsByThread,
      cursors,
      globalCursorRef,
      ev,
    );
  }

  const sortedThreads = sortThreads(Array.from(threadsMap.values()));

  return {
    ...state,
    lastEventAt: nowMs,
    globalCursor: globalCursorRef.value,
    cursors,
    threads: sortedThreads,
    eventsByThread,
    pendingApprovalsByThread,
    counts: computeThreadCounts(sortedThreads),
  };
}

/* ------------------------------------------------------------------ */
/* WsController                                                        */
/* ------------------------------------------------------------------ */

export interface WsControllerConnectConfig {
  baseUrl: string;
  transport: TransportKind;
  spkiFp: string;
  hostName: string;
  deviceId: string;
  bearerToken: string;
  privateKey?: Uint8Array | DevicePrivateKeyJwk;
  latencyMs?: number;
  includeBearerInUrl?: boolean;
}

export interface WsControllerOptions {
  wsFactory?: WebSocketFactory;
  baseReconnectMs?: number;
  maxReconnectMs?: number;
  jitterRatio?: number;
  asleepAfterAttempts?: number;
  now?: () => number;
  random?: () => number;
  onRevoked?: (reason: string) => void;
}

export class WsController {
  private state: WsControllerState = createInitialWsState();
  private readonly listeners = new Set<(state: WsControllerState) => void>();
  private readonly wsFactory: WebSocketFactory;
  private readonly baseReconnectMs: number;
  private readonly maxReconnectMs: number;
  private readonly jitterRatio: number;
  private readonly asleepAfterAttempts: number;
  private readonly now: () => number;
  private readonly random: () => number;
  private readonly onRevoked?: (reason: string) => void;

  private config: WsControllerConnectConfig | null = null;
  private socket: WebSocketLike | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private manualDisconnect = false;

  constructor(options?: WsControllerOptions) {
    this.wsFactory = options?.wsFactory ?? defaultWebSocketFactory;
    this.baseReconnectMs = options?.baseReconnectMs ?? 500;
    this.maxReconnectMs = options?.maxReconnectMs ?? 30_000;
    this.jitterRatio = options?.jitterRatio ?? 0.2;
    this.asleepAfterAttempts = options?.asleepAfterAttempts ?? 4;
    this.now = options?.now ?? (() => Date.now());
    this.random = options?.random ?? Math.random;
    this.onRevoked = options?.onRevoked;
  }

  getState(): WsControllerState {
    return this.state;
  }

  subscribe(listener: (state: WsControllerState) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private setState(next: WsControllerState): void {
    this.state = next;
    for (const listener of this.listeners) {
      listener(this.state);
    }
  }

  connect(config: WsControllerConnectConfig): void {
    this.clearReconnectTimer();
    this.closeSocketSilently();
    this.config = config;
    this.manualDisconnect = false;

    this.setState({
      ...this.state,
      connectionStatus: 'connecting',
      transport: config.transport,
      endpointUrl: config.baseUrl,
      spkiFp: config.spkiFp,
      hostName: config.hostName,
      latencyMs: config.latencyMs ?? this.state.latencyMs,
      lastError: null,
      reconnectAttempt: 0,
    });

    this.openSocket();
  }

  reconnectNow(): void {
    if (!this.config) return;
    this.clearReconnectTimer();
    this.closeSocketSilently();
    this.manualDisconnect = false;
    this.setState({
      ...this.state,
      connectionStatus: 'reconnecting',
      reconnectAttempt: 0,
      lastError: null,
    });
    this.openSocket();
  }

  disconnect(): void {
    this.manualDisconnect = true;
    this.clearReconnectTimer();
    this.closeSocketSilently();
    this.setState({
      ...this.state,
      connectionStatus: 'disconnected',
      reconnectAttempt: 0,
    });
  }

  reset(): void {
    this.manualDisconnect = true;
    this.clearReconnectTimer();
    this.closeSocketSilently();
    this.config = null;
    this.setState(createInitialWsState());
  }

  hydrateFromSummary(summary: SummaryResponse): void {
    const threadsMap = new Map<string, DerivedThread>(this.state.threads.map((t) => [t.id, t]));
    for (const item of summary.items) {
      const existing = threadsMap.get(item.id);
      const pendingCount = (this.state.pendingApprovalsByThread[item.id] ?? []).length;
      threadsMap.set(item.id, {
        id: item.id,
        title: item.title,
        provider: existing?.provider ?? 'agent',
        repo: item.repo,
        branch: item.branch,
        status: pendingCount > 0 ? 'waiting_approval' : item.status,
        lastSeq: existing?.lastSeq ?? 0,
        lastPreview: existing?.lastPreview ?? '',
        lastActivityAt: Math.max(existing?.lastActivityAt ?? 0, item.updatedAt),
        pendingApprovalCount: pendingCount,
        eventCount: (this.state.eventsByThread[item.id] ?? []).length,
      });
    }
    const sorted = sortThreads(Array.from(threadsMap.values()));
    this.setState({
      ...this.state,
      hostName: summary.host.name,
      threads: sorted,
      counts: computeThreadCounts(sorted),
    });
  }

  hydrateThreads(rows: readonly ThreadRow[]): void {
    const threadsMap = new Map<string, DerivedThread>(this.state.threads.map((t) => [t.id, t]));
    for (const row of rows) {
      const existing = threadsMap.get(row.id);
      const pendingCount = (this.state.pendingApprovalsByThread[row.id] ?? []).length;
      const repoSegment = row.cwd.split(/[\\/]/).filter(Boolean).pop();
      threadsMap.set(row.id, {
        id: row.id,
        title: row.title,
        provider: row.provider,
        repo: existing?.repo ?? repoSegment,
        branch: existing?.branch,
        status: pendingCount > 0 ? 'waiting_approval' : row.status,
        lastSeq: Math.max(existing?.lastSeq ?? 0, row.last_seq),
        lastPreview: existing?.lastPreview || row.last_preview,
        lastActivityAt: Math.max(existing?.lastActivityAt ?? 0, row.last_activity_at),
        pendingApprovalCount: pendingCount,
        eventCount: (this.state.eventsByThread[row.id] ?? []).length,
      });
    }
    const sorted = sortThreads(Array.from(threadsMap.values()));
    this.setState({
      ...this.state,
      threads: sorted,
      counts: computeThreadCounts(sorted),
    });
  }

  handleRawMessage(raw: string): boolean {
    let decoded: unknown;
    try {
      decoded = JSON.parse(raw);
    } catch {
      return false;
    }
    const parsed = safeParseWsServerFrame(decoded);
    if (!parsed.ok) {
      return false;
    }
    this.setState(applyServerFrame(this.state, parsed.data, this.now()));
    return true;
  }

  sendFrame(frame: WsClientFrame): boolean {
    if (!this.socket || this.socket.readyState !== WS_OPEN) {
      return false;
    }
    this.socket.send(serializeWsFrame(frame));
    return true;
  }

  sendPrompt(threadId: string, text: string, reqId?: string): SendPromptFrame {
    const frame = buildSendPromptFrame({ threadId, text, reqId });
    const sent = this.sendFrame(frame);
    if (!sent) {
      throw new Error('WebSocket is not connected');
    }
    return frame;
  }

  resolveApproval(input: {
    approvalId: string;
    decision: ApprovalDecision;
    actionHash: string;
    reqId?: string;
  }): ResolveApprovalFrame {
    const frame = buildResolveApprovalFrame(input);
    const sent = this.sendFrame(frame);
    if (!sent) {
      throw new Error('WebSocket is not connected');
    }
    return frame;
  }

  interruptThread(threadId: string, reqId?: string): InterruptThreadFrame {
    const frame = buildInterruptThreadFrame({ threadId, reqId });
    const sent = this.sendFrame(frame);
    if (!sent) {
      throw new Error('WebSocket is not connected');
    }
    return frame;
  }

  getDiffsForThread(threadId: string): DiffFile[] {
    const events = this.state.eventsByThread[threadId] ?? [];
    return extractDiffsFromEvents(events);
  }

  private openSocket(): void {
    const cfg = this.config;
    if (!cfg) return;

    const descriptor = buildWsConnectDescriptor({
      baseUrl: cfg.baseUrl,
      deviceId: cfg.deviceId,
      bearerToken: cfg.bearerToken,
      privateKey: cfg.privateKey,
      timestampMs: this.now(),
      includeBearerInUrl: cfg.includeBearerInUrl,
    });

    let ws: WebSocketLike;
    try {
      ws = this.wsFactory(descriptor.url, descriptor.headers);
    } catch (err) {
      this.scheduleReconnect(err instanceof Error ? err.message : 'Failed to open WebSocket');
      return;
    }

    this.socket = ws;

    ws.onopen = () => {
      if (this.socket !== ws) return;
      const nowMs = this.now();
      this.setState({
        ...this.state,
        connectionStatus: 'connected',
        lastConnectedAt: nowMs,
        lastEventAt: nowMs,
        lastError: null,
        reconnectAttempt: 0,
      });

      const hello = buildHelloFrame(this.state.cursors, this.state.globalCursor);
      ws.send(serializeWsFrame(hello));
    };

    ws.onmessage = (event) => {
      if (this.socket !== ws) return;
      if (typeof event.data === 'string') {
        this.handleRawMessage(event.data);
      }
    };

    ws.onerror = () => {
      if (this.socket !== ws) return;
      this.setState({
        ...this.state,
        lastError: 'Connection error',
      });
    };

    ws.onclose = (event) => {
      if (this.socket !== ws) return;
      this.socket = null;

      if (this.manualDisconnect) {
        return;
      }

      if (event.code === 1008) {
        const reason = event.reason || 'Device revoked or unauthorized';
        this.setState({
          ...this.state,
          connectionStatus: 'revoked',
          lastError: reason,
        });
        this.onRevoked?.(reason);
        return;
      }

      this.scheduleReconnect(event.reason || `Disconnected (code ${event.code ?? 1006})`);
    };
  }

  private scheduleReconnect(reason: string): void {
    if (this.manualDisconnect || !this.config) return;
    this.clearReconnectTimer();

    const attempt = this.state.reconnectAttempt;
    const delayMs = computeReconnectDelayMs(attempt, {
      baseDelayMs: this.baseReconnectMs,
      maxDelayMs: this.maxReconnectMs,
      jitterRatio: this.jitterRatio,
      random: this.random,
    });

    const nextAttempt = attempt + 1;
    const nextStatus: ConnectionStatus =
      nextAttempt >= this.asleepAfterAttempts ? 'host_asleep' : 'reconnecting';

    this.setState({
      ...this.state,
      connectionStatus: nextStatus,
      reconnectAttempt: nextAttempt,
      lastError: reason,
    });

    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (!this.manualDisconnect && this.config) {
        this.openSocket();
      }
    }, delayMs);
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private closeSocketSilently(): void {
    const ws = this.socket;
    this.socket = null;
    if (!ws) return;
    ws.onopen = null;
    ws.onmessage = null;
    ws.onerror = null;
    ws.onclose = null;
    try {
      ws.close(1000, 'Client closing');
    } catch {
      // ignore close errors
    }
  }
}
