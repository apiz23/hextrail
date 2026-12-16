/**
 * @hextrail/protocol — pinned Phase 1 contract types and constants.
 * See docs/agent-monitor-design.md §5–§6 and docs/agent-monitor-phase1-contract.md.
 */

export const THREAD_STATUSES = [
  'idle',
  'running',
  'waiting_approval',
  'error',
  'interrupted',
  'archived',
] as const;
export type ThreadStatus = (typeof THREAD_STATUSES)[number];

export const EVENT_KINDS = [
  'user_prompt',
  'assistant_delta',
  'tool_call',
  'tool_result',
  'approval_requested',
  'approval_resolved',
  'pty_output',
  'status_change',
  'error',
] as const;
export type EventKind = (typeof EVENT_KINDS)[number];

export const APPROVAL_STATUSES = ['pending', 'approved', 'rejected', 'expired'] as const;
export type ApprovalStatus = (typeof APPROVAL_STATUSES)[number];

export const RISK_LEVELS = ['low', 'medium', 'high'] as const;
export type RiskLevel = (typeof RISK_LEVELS)[number];

export const PROVIDERS = ['claude_code', 'codex', 'opencode', 'pty', 'shell', 'demo'] as const;
export type Provider = (typeof PROVIDERS)[number];

export const DEVICE_STATUSES = ['active', 'revoked'] as const;
export type DeviceStatus = (typeof DEVICE_STATUSES)[number];

export const APPROVAL_DECISIONS = ['approve', 'reject'] as const;
export type ApprovalDecision = (typeof APPROVAL_DECISIONS)[number];

/* ---------- Errors ---------- */

export const ERROR_CODES = {
  BAD_REQUEST: 'bad_request',
  UNAUTHORIZED: 'unauthorized',
  FORBIDDEN: 'forbidden',
  NOT_FOUND: 'not_found',
  CONFLICT: 'conflict',
  RATE_LIMITED: 'rate_limited',
  APPROVAL_EXPIRED: 'approval_expired',
  POLICY_DENIED: 'policy_denied',
  INTERNAL: 'internal',
} as const;

export type ErrorCode = (typeof ERROR_CODES)[keyof typeof ERROR_CODES];

export const ERROR_CODE_VALUES = [
  ERROR_CODES.BAD_REQUEST,
  ERROR_CODES.UNAUTHORIZED,
  ERROR_CODES.FORBIDDEN,
  ERROR_CODES.NOT_FOUND,
  ERROR_CODES.CONFLICT,
  ERROR_CODES.RATE_LIMITED,
  ERROR_CODES.APPROVAL_EXPIRED,
  ERROR_CODES.POLICY_DENIED,
  ERROR_CODES.INTERNAL,
] as const;

/* ---------- DB row shapes (design §5) ---------- */

export interface ThreadRow {
  id: string;
  title: string;
  provider: Provider;
  provider_session_id: string | null;
  cwd: string;
  model: string | null;
  status: ThreadStatus;
  last_seq: number;
  last_preview: string;
  active_pid: number | null;
  last_activity_at: number;
  created_at: number;
}

export interface EventRow {
  id: number;
  thread_id: string;
  seq: number;
  kind: EventKind;
  payload_json: string;
  created_at: number;
}

export interface ApprovalRow {
  id: string;
  thread_id: string;
  tool_name: string;
  input_json: string;
  action_hash: string;
  risk_level: RiskLevel;
  status: ApprovalStatus;
  resolved_by_device_id: string | null;
  decision_note: string | null;
  created_at: number;
  resolved_at: number | null;
}

export interface DeviceRow {
  id: string;
  name: string;
  token_hash: string;
  widget_token_hash: string;
  public_key_jwk: string;
  status: 'active' | 'revoked';
  last_seen_at: number | null;
  last_ip: string | null;
  paired_at: number;
  revoked_at: number | null;
}

/* ---------- WebSocket frames (design §6) ---------- */

export interface HelloFrame {
  type: 'hello';
  cursors: Record<string, number>;
  globalCursor?: number;
}

export interface SendPromptFrame {
  type: 'send_prompt';
  reqId: string;
  threadId: string;
  text: string;
}

export interface ResolveApprovalFrame {
  type: 'resolve_approval';
  reqId: string;
  approvalId: string;
  decision: 'approve' | 'reject';
  actionHash: string;
}

export interface InterruptThreadFrame {
  type: 'interrupt_thread';
  reqId: string;
  threadId: string;
}

export type WsClientFrame = HelloFrame | SendPromptFrame | ResolveApprovalFrame | InterruptThreadFrame;

export interface AckFrame {
  type: 'ack';
  reqId: string;
  ok: boolean;
  error?: (typeof ERROR_CODES)[keyof typeof ERROR_CODES];
  message?: string;
}

export interface ServerEventFrame {
  type: 'event';
  globalId: number;
  threadId: string;
  seq: number;
  kind: EventKind;
  ts: number;
  data: Record<string, unknown>;
}

export interface ReplayBatchFrame {
  type: 'replay_batch';
  events: ServerEventFrame[];
}

export interface PingFrame {
  type: 'ping';
  ts: number;
}

export type WsServerFrame = AckFrame | ServerEventFrame | ReplayBatchFrame | PingFrame;

/* ---------- Phase 2 pairing DTOs ---------- */

export interface DevicePublicKey {
  kty: 'EC';
  crv: 'P-256';
  x: string;
  y: string;
}

export interface PairExchangeRequest {
  pairToken: string;
  deviceName: string;
  devicePubKey: DevicePublicKey;
}

export interface PairExchangeResponse {
  pairingId: string;
  pollToken: string;
  sasCode: string;
  expiresAt: number;
}

export interface PairPollRequest {
  pairingId: string;
  pollToken: string;
}

export type PairPollResponse =
  | { status: 'pending' }
  | { status: 'rejected' }
  | { status: 'expired' }
  | {
      status: 'paired';
      deviceId: string;
      bearerToken: string;
      widgetToken: string;
      hostName: string;
    };

/* ---------- Widget summary (design §6) ---------- */

export interface SummaryItem {
  id: string;
  title: string;
  repo: string;
  branch: string;
  status: ThreadStatus;
  updatedAt: number;
}

export interface SummaryResponse {
  ts: number;
  host: { name: string; online: boolean };
  counts: { waitingApproval: number; running: number; error: number; idle: number };
  items: SummaryItem[];
  /** Optional additive today stats (aggregates only, lock-screen safe). */
  stats?: StatsTotals;
}

/* ---------- Read-only stats monitoring ---------- */

export interface StatsTokenFields {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  totalTokens: number;
  cacheHitRate: number;
  turns: number;
  reportedCostUsd: number;
  estimatedCostUsd: number;
  totalCostUsd: number;
}

export interface StatsTotals extends StatsTokenFields {
  toolCalls: number;
  approvalRequests: number;
  errors: number;
}

export interface StatsProviderRow extends StatsTokenFields {
  provider: Provider;
}

export interface StatsModelRow extends StatsTokenFields {
  provider: Provider;
  model: string;
}

export interface StatsDailyRow extends StatsTokenFields {
  /** UTC calendar day, YYYY-MM-DD. */
  day: string;
}

export interface StatsToolRow {
  tool: string;
  calls: number;
  errors: number;
}

export interface StatsStatusCounts {
  waitingApproval: number;
  running: number;
  error: number;
  idle: number;
}

export interface StatsResponse {
  ts: number;
  windowDays: number;
  windowStart: number;
  totals: StatsTotals;
  statusCounts: StatsStatusCounts;
  byProvider: StatsProviderRow[];
  byModel: StatsModelRow[];
  byTool: StatsToolRow[];
  daily: StatsDailyRow[];
  unpricedModels: string[];
}
