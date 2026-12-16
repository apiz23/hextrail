import { z } from 'zod';
import {
  APPROVAL_DECISIONS,
  APPROVAL_STATUSES,
  DEVICE_STATUSES,
  ERROR_CODE_VALUES,
  EVENT_KINDS,
  PROVIDERS,
  RISK_LEVELS,
  THREAD_STATUSES,
  type AckFrame,
  type ApprovalRow,
  type DevicePublicKey,
  type DeviceRow,
  type PairExchangeRequest,
  type PairExchangeResponse,
  type PairPollRequest,
  type PairPollResponse,
  type EventRow,
  type HelloFrame,
  type InterruptThreadFrame,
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

/* ---------- Phase 2 pairing DTO schemas ---------- */

export const devicePublicKeySchema = z.object({
  kty: z.literal('EC'),
  crv: z.literal('P-256'),
  x: nonEmptyString,
  y: nonEmptyString,
}) satisfies z.ZodType<DevicePublicKey>;

export const pairExchangeRequestSchema = z.object({
  pairToken: nonEmptyString.max(512),
  deviceName: nonEmptyString.max(64),
  devicePubKey: devicePublicKeySchema,
}) satisfies z.ZodType<PairExchangeRequest>;

export const pairExchangeResponseSchema = z.object({
  pairingId: nonEmptyString,
  pollToken: nonEmptyString,
  sasCode: z.string().regex(/^\d{4}$/),
  expiresAt: nonNegativeInt,
}) satisfies z.ZodType<PairExchangeResponse>;

export const pairPollRequestSchema = z.object({
  pairingId: nonEmptyString,
  pollToken: nonEmptyString,
}) satisfies z.ZodType<PairPollRequest>;

export const pairPollResponseSchema = z.discriminatedUnion('status', [
  z.object({ status: z.literal('pending') }),
  z.object({ status: z.literal('rejected') }),
  z.object({ status: z.literal('expired') }),
  z.object({
    status: z.literal('paired'),
    deviceId: nonEmptyString,
    bearerToken: nonEmptyString,
    widgetToken: nonEmptyString,
    hostName: nonEmptyString,
  }),
]) satisfies z.ZodType<PairPollResponse>;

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

export const summaryResponseSchema = z.object({
  ts: nonNegativeInt,
  host: summaryHostSchema,
  counts: summaryCountsSchema,
  items: z.array(summaryItemSchema),
  stats: statsTotalsSchema.optional(),
}) satisfies z.ZodType<SummaryResponse>;
