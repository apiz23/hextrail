import { z } from 'zod';
import {
  APPROVAL_DECISIONS,
  APPROVAL_STATUSES,
  DEVICE_STATUSES,
  ERROR_CODE_VALUES,
  EVENT_KINDS,
  PAIR_CONFIRM_STATUSES,
  PAIR_POLL_STATUSES,
  PROVIDERS,
  RISK_LEVELS,
  THREAD_STATUSES,
  type AckFrame,
  type AdminPairConfirmRequest,
  type AdminPairConfirmResponse,
  type AdminPairPendingItem,
  type AdminPairPendingResponse,
  type AdminPairStartRequest,
  type AdminPairStartResponse,
  type ApprovalRow,
  type DeviceRow,
  type Ed25519PublicJwk,
  type EventRow,
  type HelloFrame,
  type InterruptThreadFrame,
  type PairExchangePending,
  type PairExchangeRequest,
  type PairPollApprovedResponse,
  type PairPollExpiredResponse,
  type PairPollPendingResponse,
  type PairPollRejectedResponse,
  type PairPollResponse,
  type PingFrame,
  type ReplayBatchFrame,
  type ResolveApprovalFrame,
  type SendPromptFrame,
  type ServerEventFrame,
  type StatsDailyRow,
  type StatsModelRow,
  type StatsProviderRow,
  type StatsResponse,
  type StatsStatusCounts,
  type StatsTokenFields,
  type StatsToolRow,
  type StatsTotals,
  type SummaryItem,
  type SummaryResponse,
  type SummaryTokensByDay,
  type T3PairPayload,
  type ThreadRow,
  type WsClientFrame,
  type WsServerFrame,
} from './types.js';

const nonEmptyString = z.string().min(1);
const nonNegativeInt = z.number().int().nonnegative();
const positiveInt = z.number().int().positive();

/* ---------- Enum schemas ---------- */

export const threadStatusSchema = z.enum(THREAD_STATUSES);
export const eventKindSchema = z.enum(EVENT_KINDS);
export const approvalStatusSchema = z.enum(APPROVAL_STATUSES);
export const riskLevelSchema = z.enum(RISK_LEVELS);
export const providerSchema = z.enum(PROVIDERS);
export const deviceStatusSchema = z.enum(DEVICE_STATUSES);
export const approvalDecisionSchema = z.enum(APPROVAL_DECISIONS);
export const errorCodeSchema = z.enum(ERROR_CODE_VALUES);

/* ---------- DB row schemas (design §5) ---------- */

export const threadRowSchema = z.object({
  id: nonEmptyString,
  title: z.string(),
  provider: providerSchema,
  provider_session_id: z.string().nullable(),
  cwd: nonEmptyString,
  model: z.string().nullable(),
  status: threadStatusSchema,
  last_seq: nonNegativeInt,
  last_preview: z.string(),
  active_pid: positiveInt.nullable(),
  last_activity_at: nonNegativeInt,
  created_at: nonNegativeInt,
}) satisfies z.ZodType<ThreadRow>;

export const eventRowSchema = z.object({
  id: nonNegativeInt,
  thread_id: nonEmptyString,
  seq: positiveInt,
  kind: eventKindSchema,
  payload_json: z.string(),
  created_at: nonNegativeInt,
}) satisfies z.ZodType<EventRow>;

export const approvalRowSchema = z.object({
  id: nonEmptyString,
  thread_id: nonEmptyString,
  tool_name: nonEmptyString,
  input_json: z.string(),
  action_hash: nonEmptyString,
  risk_level: riskLevelSchema,
  status: approvalStatusSchema,
  resolved_by_device_id: nonEmptyString.nullable(),
  decision_note: z.string().nullable(),
  created_at: nonNegativeInt,
  resolved_at: nonNegativeInt.nullable(),
}) satisfies z.ZodType<ApprovalRow>;

export const deviceRowSchema = z.object({
  id: nonEmptyString,
  name: nonEmptyString,
  token_hash: nonEmptyString,
  widget_token_hash: nonEmptyString,
  public_key_jwk: z.string(),
  status: deviceStatusSchema,
  last_seen_at: nonNegativeInt.nullable(),
  last_ip: z.string().nullable(),
  paired_at: nonNegativeInt,
  revoked_at: nonNegativeInt.nullable(),
}) satisfies z.ZodType<DeviceRow>;

/* ---------- WebSocket client frame schemas (design §6) ---------- */

export const helloFrameSchema = z.object({
  type: z.literal('hello'),
  cursors: z.record(z.string(), nonNegativeInt),
  globalCursor: nonNegativeInt.optional(),
}) satisfies z.ZodType<HelloFrame>;

export const sendPromptFrameSchema = z.object({
  type: z.literal('send_prompt'),
  reqId: nonEmptyString,
  threadId: nonEmptyString,
  text: z.string(),
}) satisfies z.ZodType<SendPromptFrame>;

export const resolveApprovalFrameSchema = z.object({
  type: z.literal('resolve_approval'),
  reqId: nonEmptyString,
  approvalId: nonEmptyString,
  decision: approvalDecisionSchema,
  actionHash: nonEmptyString,
}) satisfies z.ZodType<ResolveApprovalFrame>;

export const interruptThreadFrameSchema = z.object({
  type: z.literal('interrupt_thread'),
  reqId: nonEmptyString,
  threadId: nonEmptyString,
}) satisfies z.ZodType<InterruptThreadFrame>;

export const wsClientFrameSchema = z.discriminatedUnion('type', [
  helloFrameSchema,
  sendPromptFrameSchema,
  resolveApprovalFrameSchema,
  interruptThreadFrameSchema,
]) satisfies z.ZodType<WsClientFrame>;

/* ---------- WebSocket server frame schemas (design §6) ---------- */

export const ackFrameSchema = z.object({
  type: z.literal('ack'),
  reqId: nonEmptyString,
  ok: z.boolean(),
  error: errorCodeSchema.optional(),
  message: z.string().optional(),
}) satisfies z.ZodType<AckFrame>;

export const serverEventFrameSchema = z.object({
  type: z.literal('event'),
  globalId: nonNegativeInt,
  threadId: nonEmptyString,
  seq: positiveInt,
  kind: eventKindSchema,
  ts: nonNegativeInt,
  data: z.record(z.string(), z.unknown()),
}) satisfies z.ZodType<ServerEventFrame>;

export const replayBatchFrameSchema = z.object({
  type: z.literal('replay_batch'),
  events: z.array(serverEventFrameSchema),
}) satisfies z.ZodType<ReplayBatchFrame>;

export const pingFrameSchema = z.object({
  type: z.literal('ping'),
  ts: nonNegativeInt,
}) satisfies z.ZodType<PingFrame>;

export const wsServerFrameSchema = z.discriminatedUnion('type', [
  ackFrameSchema,
  serverEventFrameSchema,
  replayBatchFrameSchema,
  pingFrameSchema,
]) satisfies z.ZodType<WsServerFrame>;

/* ---------- Widget summary schemas (design §6) ---------- */

export const summaryHostSchema = z.object({
  name: nonEmptyString,
  online: z.boolean(),
});

export const summaryCountsSchema = z.object({
  waitingApproval: nonNegativeInt,
  running: nonNegativeInt,
  error: nonNegativeInt,
  idle: nonNegativeInt,
});

export const summaryItemSchema = z.object({
  id: nonEmptyString,
  title: z.string(),
  repo: z.string(),
  branch: z.string(),
  status: threadStatusSchema,
  updatedAt: nonNegativeInt,
}) satisfies z.ZodType<SummaryItem>;

/* ---------- Read-only stats monitoring schemas ---------- */

const nonNegativeNumber = z.number().nonnegative();
const nonNegativeUsd = z.number().nonnegative();

export const statsTokenFieldsSchema = z.object({
  inputTokens: nonNegativeInt,
  outputTokens: nonNegativeInt,
  cacheReadTokens: nonNegativeInt,
  cacheWriteTokens: nonNegativeInt,
  totalTokens: nonNegativeInt,
  cacheHitRate: z.number().min(0).max(1),
  turns: nonNegativeInt,
  reportedCostUsd: nonNegativeUsd,
  estimatedCostUsd: nonNegativeUsd,
  totalCostUsd: nonNegativeUsd,
}) satisfies z.ZodType<StatsTokenFields>;

export const statsTotalsSchema = statsTokenFieldsSchema.extend({
  toolCalls: nonNegativeInt,
  approvalRequests: nonNegativeInt,
  errors: nonNegativeInt,
}) satisfies z.ZodType<StatsTotals>;

export const statsProviderRowSchema = statsTokenFieldsSchema.extend({
  provider: providerSchema,
}) satisfies z.ZodType<StatsProviderRow>;

export const statsModelRowSchema = statsTokenFieldsSchema.extend({
  provider: providerSchema,
  model: nonEmptyString,
}) satisfies z.ZodType<StatsModelRow>;

export const statsDailyRowSchema = statsTokenFieldsSchema.extend({
  day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  byProvider: z
    .array(z.object({ provider: providerSchema, totalTokens: nonNegativeInt }))
    .optional(),
}) satisfies z.ZodType<StatsDailyRow>;

export const statsToolRowSchema = z.object({
  tool: nonEmptyString,
  calls: nonNegativeInt,
  errors: nonNegativeInt,
}) satisfies z.ZodType<StatsToolRow>;

export const statsStatusCountsSchema = z.object({
  waitingApproval: nonNegativeInt,
  running: nonNegativeInt,
  error: nonNegativeInt,
  idle: nonNegativeInt,
}) satisfies z.ZodType<StatsStatusCounts>;

export const statsResponseSchema = z.object({
  ts: nonNegativeInt,
  windowDays: z.number().int().min(1).max(30),
  windowStart: nonNegativeInt,
  totals: statsTotalsSchema,
  statusCounts: statsStatusCountsSchema,
  byProvider: z.array(statsProviderRowSchema),
  byModel: z.array(statsModelRowSchema),
  byTool: z.array(statsToolRowSchema),
  daily: z.array(statsDailyRowSchema),
  unpricedModels: z.array(nonEmptyString),
}) satisfies z.ZodType<StatsResponse>;

export const summaryTokensByDaySchema = z.object({
  lastDay: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  totals: z.array(nonNegativeInt).min(1).max(7),
  byProvider: z
    .array(
      z.object({ provider: providerSchema, totals: z.array(nonNegativeInt).min(1).max(7) }),
    )
    .optional(),
}) satisfies z.ZodType<SummaryTokensByDay>;

export const summaryResponseSchema = z.object({
  ts: nonNegativeInt,
  host: summaryHostSchema,
  counts: summaryCountsSchema,
  items: z.array(summaryItemSchema),
  stats: statsTotalsSchema.optional(),
  tokensByDay: summaryTokensByDaySchema.optional(),
}) satisfies z.ZodType<SummaryResponse>;

/* ---------- Phase 2: Pairing & device key schemas ---------- */

const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;
const CONTROL_OR_SPACE_RE = /[\u0000-\u001f\u007f\s]/;
const HTTPS_ORIGIN_RAW_RE = /^https:\/\/[^/?#@\\\s\u0000-\u001f\u007f]+(?:\/)?$/;
const CANONICAL_32_BYTE_B64URL_RE = /^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/;
const SPKI_FINGERPRINT_RE = /^sha256:[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/;
const PAIR_TOKEN_RE = /^[A-Za-z0-9_-]{32,256}$/;
const SAS_CODE_RE = /^\d{4}$/;

function isValidHttpsOriginUrl(value: string): boolean {
  if (value.length === 0 || value.length > 512 || CONTROL_OR_SPACE_RE.test(value)) {
    return false;
  }
  if (!HTTPS_ORIGIN_RAW_RE.test(value)) {
    return false;
  }
  try {
    const url = new URL(value);
    return (
      url.protocol === 'https:' &&
      url.username === '' &&
      url.password === '' &&
      url.hostname.length > 0 &&
      url.hostname !== '0.0.0.0' &&
      url.hostname !== '[::]' &&
      url.hostname !== '::' &&
      url.pathname === '/' &&
      url.search === '' &&
      url.hash === ''
    );
  } catch {
    return false;
  }
}

const httpsOriginUrlSchema = z
  .string()
  .refine(isValidHttpsOriginUrl, 'Expected an origin-only https:// URL without userinfo');

const spkiFingerprintSchema = z
  .string()
  .regex(SPKI_FINGERPRINT_RE, 'Expected sha256:<canonical-base64url-32-bytes> SPKI fingerprint');

const pairTokenSchema = z
  .string()
  .regex(PAIR_TOKEN_RE, 'Expected base64url pair token (32..256 chars)');

const sasCodeSchema = z.string().regex(SAS_CODE_RE, 'Expected 4-digit SAS code');

const deviceNameSchema = z
  .string()
  .min(1)
  .max(64)
  .refine(
    (v) => v.trim().length > 0 && !CONTROL_CHAR_RE.test(v),
    'Device name must be 1..64 printable characters',
  );

const pairingQrUrlSchema = z
  .string()
  .min(1)
  .max(2048)
  .refine(
    (v) => v.startsWith('t3pair://v1?') && !CONTROL_OR_SPACE_RE.test(v) && !v.includes('\\'),
    'Expected t3pair://v1?... QR URL',
  );

export const pairPollStatusSchema = z.enum(PAIR_POLL_STATUSES);
export const pairConfirmStatusSchema = z.enum(PAIR_CONFIRM_STATUSES);

export const ed25519PublicJwkSchema = z.object({
  kty: z.literal('OKP'),
  crv: z.literal('Ed25519'),
  x: z.string().regex(CANONICAL_32_BYTE_B64URL_RE, 'Invalid Ed25519 public key x'),
  d: z.never().optional(),
}) satisfies z.ZodType<Ed25519PublicJwk>;

export const t3PairPayloadSchema = z.object({
  ts: httpsOriginUrlSchema,
  lan: httpsOriginUrlSchema.nullable().optional(),
  fp: spkiFingerprintSchema,
  tok: pairTokenSchema,
}) satisfies z.ZodType<T3PairPayload>;

export const pairExchangeRequestSchema = z.object({
  pairToken: pairTokenSchema,
  deviceName: deviceNameSchema,
  devicePubKey: ed25519PublicJwkSchema,
}) satisfies z.ZodType<PairExchangeRequest>;

export const pairExchangePendingSchema = z.object({
  requestId: nonEmptyString,
  sasCode: sasCodeSchema,
  expiresAt: nonNegativeInt,
}) satisfies z.ZodType<PairExchangePending>;

export const pairPollPendingResponseSchema = z.object({
  status: z.literal('pending'),
}) satisfies z.ZodType<PairPollPendingResponse>;

export const pairPollApprovedResponseSchema = z.object({
  status: z.literal('approved'),
  deviceId: nonEmptyString,
  bearerToken: nonEmptyString,
  widgetToken: nonEmptyString,
  hostName: nonEmptyString,
}) satisfies z.ZodType<PairPollApprovedResponse>;

export const pairPollRejectedResponseSchema = z.object({
  status: z.literal('rejected'),
}) satisfies z.ZodType<PairPollRejectedResponse>;

export const pairPollExpiredResponseSchema = z.object({
  status: z.literal('expired'),
}) satisfies z.ZodType<PairPollExpiredResponse>;

export const pairPollResponseSchema = z.discriminatedUnion('status', [
  pairPollPendingResponseSchema,
  pairPollApprovedResponseSchema,
  pairPollRejectedResponseSchema,
  pairPollExpiredResponseSchema,
]) satisfies z.ZodType<PairPollResponse>;

export const adminPairStartRequestSchema = z.object({
  tailscaleUrl: httpsOriginUrlSchema.optional(),
  lanUrl: httpsOriginUrlSchema.optional(),
}) satisfies z.ZodType<AdminPairStartRequest>;

export const adminPairStartResponseSchema = z.object({
  pairingId: nonEmptyString,
  qrUrl: pairingQrUrlSchema,
  sasCode: sasCodeSchema,
  expiresAt: nonNegativeInt,
  fingerprint: spkiFingerprintSchema,
}) satisfies z.ZodType<AdminPairStartResponse>;

export const adminPairPendingItemSchema = z.object({
  requestId: nonEmptyString,
  deviceName: deviceNameSchema,
  sasCode: sasCodeSchema,
  createdAt: nonNegativeInt,
  expiresAt: nonNegativeInt,
}) satisfies z.ZodType<AdminPairPendingItem>;

export const adminPairPendingResponseSchema = z.object({
  pending: z.array(adminPairPendingItemSchema),
}) satisfies z.ZodType<AdminPairPendingResponse>;

export const adminPairConfirmRequestSchema = z.object({
  requestId: nonEmptyString,
  approve: z.boolean(),
}) satisfies z.ZodType<AdminPairConfirmRequest>;

export const adminPairConfirmResponseSchema = z.object({
  resolved: z.literal(true),
  status: pairConfirmStatusSchema,
}) satisfies z.ZodType<AdminPairConfirmResponse>;
