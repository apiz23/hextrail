import {
  ackFrameSchema,
  adminPairConfirmRequestSchema,
  adminPairConfirmResponseSchema,
  adminPairPendingItemSchema,
  adminPairPendingResponseSchema,
  adminPairStartRequestSchema,
  adminPairStartResponseSchema,
  approvalDecisionSchema,
  approvalRowSchema,
  approvalStatusSchema,
  deviceRowSchema,
  deviceStatusSchema,
  ed25519PublicJwkSchema,
  errorCodeSchema,
  eventKindSchema,
  eventRowSchema,
  helloFrameSchema,
  interruptThreadFrameSchema,
  pairConfirmStatusSchema,
  pairExchangePendingSchema,
  pairExchangeRequestSchema,
  pairPollResponseSchema,
  pairPollStatusSchema,
  pingFrameSchema,
  providerSchema,
  replayBatchFrameSchema,
  resolveApprovalFrameSchema,
  riskLevelSchema,
  sendPromptFrameSchema,
  serverEventFrameSchema,
  statsDailyRowSchema,
  statsModelRowSchema,
  statsProviderRowSchema,
  statsResponseSchema,
  statsStatusCountsSchema,
  statsTokenFieldsSchema,
  statsToolRowSchema,
  statsTotalsSchema,
  summaryItemSchema,
  summaryResponseSchema,
  t3PairPayloadSchema,
  threadRowSchema,
  threadStatusSchema,
  wsClientFrameSchema,
  wsServerFrameSchema,
} from './schemas.js';
import type {
  AckFrame,
  AdminPairConfirmRequest,
  AdminPairConfirmResponse,
  AdminPairPendingItem,
  AdminPairPendingResponse,
  AdminPairStartRequest,
  AdminPairStartResponse,
  ApprovalDecision,
  ApprovalRow,
  ApprovalStatus,
  DeviceRow,
  DeviceStatus,
  Ed25519PublicJwk,
  ErrorCode,
  EventKind,
  EventRow,
  HelloFrame,
  InterruptThreadFrame,
  PairConfirmStatus,
  PairExchangePending,
  PairExchangeRequest,
  PairPollResponse,
  PairPollStatus,
  PingFrame,
  Provider,
  ReplayBatchFrame,
  ResolveApprovalFrame,
  RiskLevel,
  SendPromptFrame,
  ServerEventFrame,
  StatsDailyRow,
  StatsModelRow,
  StatsProviderRow,
  StatsResponse,
  StatsStatusCounts,
  StatsTokenFields,
  StatsToolRow,
  StatsTotals,
  SummaryItem,
  SummaryResponse,
  T3PairPayload,
  ThreadRow,
  ThreadStatus,
  WsClientFrame,
  WsServerFrame,
} from './types.js';

export function isThreadStatus(value: unknown): value is ThreadStatus {
  return threadStatusSchema.safeParse(value).success;
}

export function isEventKind(value: unknown): value is EventKind {
  return eventKindSchema.safeParse(value).success;
}

export function isApprovalStatus(value: unknown): value is ApprovalStatus {
  return approvalStatusSchema.safeParse(value).success;
}

export function isRiskLevel(value: unknown): value is RiskLevel {
  return riskLevelSchema.safeParse(value).success;
}

export function isProvider(value: unknown): value is Provider {
  return providerSchema.safeParse(value).success;
}

export function isDeviceStatus(value: unknown): value is DeviceStatus {
  return deviceStatusSchema.safeParse(value).success;
}

export function isApprovalDecision(value: unknown): value is ApprovalDecision {
  return approvalDecisionSchema.safeParse(value).success;
}

export function isErrorCode(value: unknown): value is ErrorCode {
  return errorCodeSchema.safeParse(value).success;
}

export function isThreadRow(value: unknown): value is ThreadRow {
  return threadRowSchema.safeParse(value).success;
}

export function isEventRow(value: unknown): value is EventRow {
  return eventRowSchema.safeParse(value).success;
}

export function isApprovalRow(value: unknown): value is ApprovalRow {
  return approvalRowSchema.safeParse(value).success;
}

export function isDeviceRow(value: unknown): value is DeviceRow {
  return deviceRowSchema.safeParse(value).success;
}

export function isHelloFrame(value: unknown): value is HelloFrame {
  return helloFrameSchema.safeParse(value).success;
}

export function isSendPromptFrame(value: unknown): value is SendPromptFrame {
  return sendPromptFrameSchema.safeParse(value).success;
}

export function isResolveApprovalFrame(value: unknown): value is ResolveApprovalFrame {
  return resolveApprovalFrameSchema.safeParse(value).success;
}

export function isInterruptThreadFrame(value: unknown): value is InterruptThreadFrame {
  return interruptThreadFrameSchema.safeParse(value).success;
}

export function isWsClientFrame(value: unknown): value is WsClientFrame {
  return wsClientFrameSchema.safeParse(value).success;
}

export function isAckFrame(value: unknown): value is AckFrame {
  return ackFrameSchema.safeParse(value).success;
}

export function isServerEventFrame(value: unknown): value is ServerEventFrame {
  return serverEventFrameSchema.safeParse(value).success;
}

export function isReplayBatchFrame(value: unknown): value is ReplayBatchFrame {
  return replayBatchFrameSchema.safeParse(value).success;
}

export function isPingFrame(value: unknown): value is PingFrame {
  return pingFrameSchema.safeParse(value).success;
}

export function isWsServerFrame(value: unknown): value is WsServerFrame {
  return wsServerFrameSchema.safeParse(value).success;
}

export function isSummaryItem(value: unknown): value is SummaryItem {
  return summaryItemSchema.safeParse(value).success;
}

export function isSummaryResponse(value: unknown): value is SummaryResponse {
  return summaryResponseSchema.safeParse(value).success;
}

/* ---------- Phase 2: Pairing guards ---------- */

export function isPairPollStatus(value: unknown): value is PairPollStatus {
  return pairPollStatusSchema.safeParse(value).success;
}

export function isPairConfirmStatus(value: unknown): value is PairConfirmStatus {
  return pairConfirmStatusSchema.safeParse(value).success;
}

export function isEd25519PublicJwk(value: unknown): value is Ed25519PublicJwk {
  return ed25519PublicJwkSchema.safeParse(value).success;
}

export function isT3PairPayload(value: unknown): value is T3PairPayload {
  return t3PairPayloadSchema.safeParse(value).success;
}

export function isPairExchangeRequest(value: unknown): value is PairExchangeRequest {
  return pairExchangeRequestSchema.safeParse(value).success;
}

export function isPairExchangePending(value: unknown): value is PairExchangePending {
  return pairExchangePendingSchema.safeParse(value).success;
}

export function isPairPollResponse(value: unknown): value is PairPollResponse {
  return pairPollResponseSchema.safeParse(value).success;
}

export function isAdminPairStartRequest(value: unknown): value is AdminPairStartRequest {
  return adminPairStartRequestSchema.safeParse(value).success;
}

export function isAdminPairStartResponse(value: unknown): value is AdminPairStartResponse {
  return adminPairStartResponseSchema.safeParse(value).success;
}

export function isAdminPairPendingItem(value: unknown): value is AdminPairPendingItem {
  return adminPairPendingItemSchema.safeParse(value).success;
}

export function isAdminPairPendingResponse(value: unknown): value is AdminPairPendingResponse {
  return adminPairPendingResponseSchema.safeParse(value).success;
}

export function isAdminPairConfirmRequest(value: unknown): value is AdminPairConfirmRequest {
  return adminPairConfirmRequestSchema.safeParse(value).success;
}

export function isAdminPairConfirmResponse(value: unknown): value is AdminPairConfirmResponse {
  return adminPairConfirmResponseSchema.safeParse(value).success;
}

/* ---------- Read-only stats monitoring guards ---------- */

export function isStatsTokenFields(value: unknown): value is StatsTokenFields {
  return statsTokenFieldsSchema.safeParse(value).success;
}

export function isStatsTotals(value: unknown): value is StatsTotals {
  return statsTotalsSchema.safeParse(value).success;
}

export function isStatsProviderRow(value: unknown): value is StatsProviderRow {
  return statsProviderRowSchema.safeParse(value).success;
}

export function isStatsModelRow(value: unknown): value is StatsModelRow {
  return statsModelRowSchema.safeParse(value).success;
}

export function isStatsDailyRow(value: unknown): value is StatsDailyRow {
  return statsDailyRowSchema.safeParse(value).success;
}

export function isStatsToolRow(value: unknown): value is StatsToolRow {
  return statsToolRowSchema.safeParse(value).success;
}

export function isStatsStatusCounts(value: unknown): value is StatsStatusCounts {
  return statsStatusCountsSchema.safeParse(value).success;
}

export function isStatsResponse(value: unknown): value is StatsResponse {
  return statsResponseSchema.safeParse(value).success;
}
