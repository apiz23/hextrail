import type { z } from 'zod';
import { ProtocolParseError, type ProtocolValidationIssue } from './errors.js';
import {
  approvalRowSchema,
  deviceRowSchema,
  eventRowSchema,
  pairExchangeRequestSchema,
  pairExchangeResponseSchema,
  pairPollRequestSchema,
  pairPollResponseSchema,
  statsResponseSchema,
  summaryResponseSchema,
  threadRowSchema,
  wsClientFrameSchema,
  wsServerFrameSchema,
} from './schemas.js';
import type {
  ApprovalRow,
  DeviceRow,
  EventRow,
  PairExchangeRequest,
  PairExchangeResponse,
  PairPollRequest,
  PairPollResponse,
  StatsResponse,
  SummaryResponse,
  ThreadRow,
  WsClientFrame,
  WsServerFrame,
} from './types.js';

export type ParseResult<T> =
  | { ok: true; data: T }
  | { ok: false; error: ProtocolParseError };

function formatZodIssues(error: z.ZodError): ProtocolValidationIssue[] {
  return error.issues.map((issue) => ({
    path: issue.path.length > 0 ? issue.path.map(String).join('.') : '(root)',
    message: issue.message,
    code: issue.code,
  }));
}

function parseWithSchema<T>(schema: z.ZodType<T>, target: string, input: unknown): T {
  const result = schema.safeParse(input);
  if (result.success) {
    return result.data;
  }
  throw new ProtocolParseError(target, formatZodIssues(result.error), { cause: result.error });
}

function safeParseWithSchema<T>(
  schema: z.ZodType<T>,
  target: string,
  input: unknown,
): ParseResult<T> {
  const result = schema.safeParse(input);
  if (result.success) {
    return { ok: true, data: result.data };
  }
  return {
    ok: false,
    error: new ProtocolParseError(target, formatZodIssues(result.error), { cause: result.error }),
  };
}

function decodeJson(target: string, raw: string): unknown {
  if (typeof raw !== 'string') {
    throw new ProtocolParseError(target, [
      { path: '(root)', message: 'Expected JSON string', code: 'invalid_type' },
    ]);
  }
  try {
    return JSON.parse(raw);
  } catch (err) {
    throw new ProtocolParseError(
      target,
      [{ path: '(root)', message: 'Malformed JSON payload', code: 'invalid_json' }],
      { cause: err },
    );
  }
}

/* ---------- Throwing parsers ---------- */

export function parseWsClientFrame(input: unknown): WsClientFrame {
  return parseWithSchema(wsClientFrameSchema, 'WsClientFrame', input);
}

export function parseWsClientFrameJson(raw: string): WsClientFrame {
  return parseWsClientFrame(decodeJson('WsClientFrame', raw));
}

export function parseWsServerFrame(input: unknown): WsServerFrame {
  return parseWithSchema(wsServerFrameSchema, 'WsServerFrame', input);
}

export function parseWsServerFrameJson(raw: string): WsServerFrame {
  return parseWsServerFrame(decodeJson('WsServerFrame', raw));
}

export function parseSummaryResponse(input: unknown): SummaryResponse {
  return parseWithSchema(summaryResponseSchema, 'SummaryResponse', input);
}

export function parseSummaryResponseJson(raw: string): SummaryResponse {
  return parseSummaryResponse(decodeJson('SummaryResponse', raw));
}

export function parseStatsResponse(input: unknown): StatsResponse {
  return parseWithSchema(statsResponseSchema, 'StatsResponse', input);
}

export function parseStatsResponseJson(raw: string): StatsResponse {
  return parseStatsResponse(decodeJson('StatsResponse', raw));
}

export function parseThreadRow(input: unknown): ThreadRow {
  return parseWithSchema(threadRowSchema, 'ThreadRow', input);
}

export function parseEventRow(input: unknown): EventRow {
  return parseWithSchema(eventRowSchema, 'EventRow', input);
}

export function parseApprovalRow(input: unknown): ApprovalRow {
  return parseWithSchema(approvalRowSchema, 'ApprovalRow', input);
}

export function parseDeviceRow(input: unknown): DeviceRow {
  return parseWithSchema(deviceRowSchema, 'DeviceRow', input);
}

export function parsePairExchangeRequest(input: unknown): PairExchangeRequest {
  return parseWithSchema(pairExchangeRequestSchema, 'PairExchangeRequest', input);
}

export function parsePairExchangeResponse(input: unknown): PairExchangeResponse {
  return parseWithSchema(pairExchangeResponseSchema, 'PairExchangeResponse', input);
}

export function parsePairPollRequest(input: unknown): PairPollRequest {
  return parseWithSchema(pairPollRequestSchema, 'PairPollRequest', input);
}

export function parsePairPollResponse(input: unknown): PairPollResponse {
  return parseWithSchema(pairPollResponseSchema, 'PairPollResponse', input);
}

/* ---------- Non-throwing parsers ---------- */

export function safeParseWsClientFrame(input: unknown): ParseResult<WsClientFrame> {
  return safeParseWithSchema(wsClientFrameSchema, 'WsClientFrame', input);
}

export function safeParseWsServerFrame(input: unknown): ParseResult<WsServerFrame> {
  return safeParseWithSchema(wsServerFrameSchema, 'WsServerFrame', input);
}

export function safeParseSummaryResponse(input: unknown): ParseResult<SummaryResponse> {
  return safeParseWithSchema(summaryResponseSchema, 'SummaryResponse', input);
}

export function safeParseStatsResponse(input: unknown): ParseResult<StatsResponse> {
  return safeParseWithSchema(statsResponseSchema, 'StatsResponse', input);
}

/* ---------- Serialization ---------- */

export function serializeWsFrame(frame: WsClientFrame | WsServerFrame): string {
  return JSON.stringify(frame);
}
