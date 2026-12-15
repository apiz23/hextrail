import { describe, expect, it } from 'vitest';
import {
  APPROVAL_DECISIONS,
  APPROVAL_STATUSES,
  DEVICE_STATUSES,
  ERROR_CODES,
  ERROR_CODE_VALUES,
  EVENT_KINDS,
  PROVIDERS,
  ProtocolParseError,
  RISK_LEVELS,
  THREAD_STATUSES,
  ackFrameSchema,
  approvalRowSchema,
  deviceRowSchema,
  eventRowSchema,
  helloFrameSchema,
  interruptThreadFrameSchema,
  isAckFrame,
  isApprovalDecision,
  isApprovalRow,
  isApprovalStatus,
  isDeviceRow,
  isDeviceStatus,
  isErrorCode,
  isEventKind,
  isEventRow,
  isHelloFrame,
  isInterruptThreadFrame,
  isPingFrame,
  isProtocolParseError,
  isProvider,
  isReplayBatchFrame,
  isResolveApprovalFrame,
  isRiskLevel,
  isSendPromptFrame,
  isServerEventFrame,
  isSummaryItem,
  isSummaryResponse,
  isThreadRow,
  isThreadStatus,
  isWsClientFrame,
  isWsServerFrame,
  parseApprovalRow,
  parseDeviceRow,
  parseEventRow,
  parseSummaryResponse,
  parseSummaryResponseJson,
  parseThreadRow,
  parseWsClientFrame,
  parseWsClientFrameJson,
  parseWsServerFrame,
  parseWsServerFrameJson,
  pingFrameSchema,
  replayBatchFrameSchema,
  resolveApprovalFrameSchema,
  safeParseSummaryResponse,
  safeParseWsClientFrame,
  safeParseWsServerFrame,
  sendPromptFrameSchema,
  serializeWsFrame,
  serverEventFrameSchema,
  summaryResponseSchema,
  threadRowSchema,
  wsClientFrameSchema,
  wsServerFrameSchema,
  type AckFrame,
  type ApprovalRow,
  type DeviceRow,
  type EventRow,
  type HelloFrame,
  type InterruptThreadFrame,
  type PingFrame,
  type ReplayBatchFrame,
  type ResolveApprovalFrame,
  type SendPromptFrame,
  type ServerEventFrame,
  type SummaryResponse,
  type ThreadRow,
  type WsClientFrame,
  type WsServerFrame,
} from './index.js';

describe('@hextrail/protocol constants and enum guards', () => {
  it('validates all pinned enum values and rejects unknown ones', () => {
    for (const v of THREAD_STATUSES) expect(isThreadStatus(v)).toBe(true);
    for (const v of EVENT_KINDS) expect(isEventKind(v)).toBe(true);
    for (const v of APPROVAL_STATUSES) expect(isApprovalStatus(v)).toBe(true);
    for (const v of RISK_LEVELS) expect(isRiskLevel(v)).toBe(true);
    for (const v of PROVIDERS) expect(isProvider(v)).toBe(true);
    for (const v of DEVICE_STATUSES) expect(isDeviceStatus(v)).toBe(true);
    for (const v of APPROVAL_DECISIONS) expect(isApprovalDecision(v)).toBe(true);
    for (const v of ERROR_CODE_VALUES) expect(isErrorCode(v)).toBe(true);

    expect(isThreadStatus('unknown')).toBe(false);
    expect(isEventKind('unknown_event')).toBe(false);
    expect(isApprovalStatus('cancelled')).toBe(false);
    expect(isRiskLevel('critical')).toBe(false);
    expect(isProvider('vim')).toBe(false);
    expect(isDeviceStatus('suspended')).toBe(false);
    expect(isApprovalDecision('deny')).toBe(false);
    expect(isErrorCode('teapot')).toBe(false);
    expect(isErrorCode(400)).toBe(false);
    expect(Object.values(ERROR_CODES)).toEqual([...ERROR_CODE_VALUES]);
  });
});

describe('WebSocket client frames', () => {
  const validClientFrames: WsClientFrame[] = [
    { type: 'hello', cursors: { thr_01: 42, thr_02: 0 }, globalCursor: 1080 } satisfies HelloFrame,
    { type: 'hello', cursors: {} } satisfies HelloFrame,
    {
      type: 'send_prompt',
      reqId: 'req_1',
      threadId: 'thr_01',
      text: 'Run tests and summarize failures',
    } satisfies SendPromptFrame,
    {
      type: 'send_prompt',
      reqId: 'req_empty',
      threadId: 'thr_01',
      text: '',
    } satisfies SendPromptFrame,
    {
      type: 'resolve_approval',
      reqId: 'req_2',
      approvalId: 'apr_01',
      decision: 'approve',
      actionHash: 'a'.repeat(64),
    } satisfies ResolveApprovalFrame,
    {
      type: 'resolve_approval',
      reqId: 'req_3',
      approvalId: 'apr_02',
      decision: 'reject',
      actionHash: 'b'.repeat(64),
    } satisfies ResolveApprovalFrame,
    {
      type: 'interrupt_thread',
      reqId: 'req_4',
      threadId: 'thr_01',
    } satisfies InterruptThreadFrame,
  ];

  it('round-trips every client frame kind through JSON serialization and parsing', () => {
    for (const frame of validClientFrames) {
      expect(isWsClientFrame(frame)).toBe(true);
      const encoded = serializeWsFrame(frame);
      const decoded = parseWsClientFrameJson(encoded);
      expect(decoded).toEqual(frame);
      expect(wsClientFrameSchema.parse(frame)).toEqual(frame);

      const safe = safeParseWsClientFrame(frame);
      expect(safe.ok).toBe(true);
      if (safe.ok) {
        expect(safe.data).toEqual(frame);
      }
    }
  });

  it('narrows individual client frame guards accurately', () => {
    const hello: HelloFrame = { type: 'hello', cursors: { t1: 1 } };
    const prompt: SendPromptFrame = { type: 'send_prompt', reqId: 'r1', threadId: 't1', text: 'hi' };
    const resolve: ResolveApprovalFrame = {
      type: 'resolve_approval',
      reqId: 'r2',
      approvalId: 'a1',
      decision: 'approve',
      actionHash: 'hash',
    };
    const interrupt: InterruptThreadFrame = { type: 'interrupt_thread', reqId: 'r3', threadId: 't1' };

    expect(isHelloFrame(hello)).toBe(true);
    expect(isHelloFrame(prompt)).toBe(false);
    expect(isSendPromptFrame(prompt)).toBe(true);
    expect(isSendPromptFrame(hello)).toBe(false);
    expect(isResolveApprovalFrame(resolve)).toBe(true);
    expect(isResolveApprovalFrame(interrupt)).toBe(false);
    expect(isInterruptThreadFrame(interrupt)).toBe(true);
    expect(isInterruptThreadFrame(resolve)).toBe(false);

    expect(helloFrameSchema.parse(hello)).toEqual(hello);
    expect(sendPromptFrameSchema.parse(prompt)).toEqual(prompt);
    expect(resolveApprovalFrameSchema.parse(resolve)).toEqual(resolve);
    expect(interruptThreadFrameSchema.parse(interrupt)).toEqual(interrupt);
  });

  it('rejects malformed client frames with ProtocolParseError', () => {
    const invalidInputs: unknown[] = [
      null,
      undefined,
      'hello',
      42,
      [],
      {},
      { type: 'unknown_cmd', reqId: 'r1' },
      { type: 'hello', cursors: { thr_1: -1 } },
      { type: 'hello', cursors: { thr_1: 1.5 } },
      { type: 'hello', cursors: {}, globalCursor: -5 },
      { type: 'hello', cursors: {}, globalCursor: Number.NaN },
      { type: 'hello' },
      { type: 'send_prompt', reqId: '', threadId: 'thr_1', text: 'hi' },
      { type: 'send_prompt', reqId: 'r1', threadId: '', text: 'hi' },
      { type: 'send_prompt', reqId: 'r1', threadId: 'thr_1', text: 123 },
      {
        type: 'resolve_approval',
        reqId: 'r2',
        approvalId: 'apr_1',
        decision: 'maybe',
        actionHash: 'abc',
      },
      {
        type: 'resolve_approval',
        reqId: 'r2',
        approvalId: 'apr_1',
        decision: 'approve',
        actionHash: '',
      },
      { type: 'interrupt_thread', reqId: 'r3' },
      { type: 'interrupt_thread', reqId: 'r3', threadId: '' },
    ];

    for (const bad of invalidInputs) {
      expect(isWsClientFrame(bad)).toBe(false);
      expect(() => parseWsClientFrame(bad)).toThrow(ProtocolParseError);
      const safe = safeParseWsClientFrame(bad);
      expect(safe.ok).toBe(false);
      if (!safe.ok) {
        expect(isProtocolParseError(safe.error)).toBe(true);
        expect(safe.error.code).toBe(ERROR_CODES.BAD_REQUEST);
        expect(safe.error.target).toBe('WsClientFrame');
        expect(safe.error.issues.length).toBeGreaterThan(0);
      }
    }
  });

  it('throws ProtocolParseError on invalid JSON strings without leaking payload secrets', () => {
    const secretPayload = '{"type":"send_prompt", sk-ant-supersecret1234567890';
    try {
      parseWsClientFrameJson(secretPayload);
      expect.unreachable('should have thrown');
    } catch (err) {
      expect(isProtocolParseError(err)).toBe(true);
      if (isProtocolParseError(err)) {
        expect(err.code).toBe(ERROR_CODES.BAD_REQUEST);
        expect(err.issues[0]?.code).toBe('invalid_json');
        expect(err.message).not.toContain('sk-ant-supersecret');
      }
    }
  });
});

describe('WebSocket server frames', () => {
  const sampleEvent: ServerEventFrame = {
    type: 'event',
    globalId: 1081,
    threadId: 'thr_01',
    seq: 43,
    kind: 'approval_requested',
    ts: 1797314701000,
    data: { approvalId: 'apr_01', tool: 'bash', risk: 'medium' },
  };

  const validServerFrames: WsServerFrame[] = [
    { type: 'ack', reqId: 'req_1', ok: true } satisfies AckFrame,
    {
      type: 'ack',
      reqId: 'req_2',
      ok: false,
      error: ERROR_CODES.APPROVAL_EXPIRED,
      message: 'Approval timed out',
    } satisfies AckFrame,
    ...EVENT_KINDS.map(
      (kind, idx): ServerEventFrame => ({
        type: 'event',
        globalId: idx,
        threadId: 'thr_01',
        seq: idx + 1,
        kind,
        ts: 1797314700000 + idx,
        data: { kind },
      }),
    ),
    { type: 'replay_batch', events: [] } satisfies ReplayBatchFrame,
    { type: 'replay_batch', events: [sampleEvent] } satisfies ReplayBatchFrame,
    { type: 'ping', ts: 1797314701000 } satisfies PingFrame,
  ];

  it('round-trips every server frame kind and event kind', () => {
    for (const frame of validServerFrames) {
      expect(isWsServerFrame(frame)).toBe(true);
      const encoded = serializeWsFrame(frame);
      const decoded = parseWsServerFrameJson(encoded);
      expect(decoded).toEqual(frame);
      expect(wsServerFrameSchema.parse(frame)).toEqual(frame);

      const safe = safeParseWsServerFrame(frame);
      expect(safe.ok).toBe(true);
      if (safe.ok) {
        expect(safe.data).toEqual(frame);
      }
    }
  });

  it('narrows individual server frame guards accurately', () => {
    const ack: AckFrame = { type: 'ack', reqId: 'r1', ok: true };
    const replay: ReplayBatchFrame = { type: 'replay_batch', events: [sampleEvent] };
    const ping: PingFrame = { type: 'ping', ts: 123 };

    expect(isAckFrame(ack)).toBe(true);
    expect(isAckFrame(ping)).toBe(false);
    expect(isServerEventFrame(sampleEvent)).toBe(true);
    expect(isServerEventFrame(ack)).toBe(false);
    expect(isReplayBatchFrame(replay)).toBe(true);
    expect(isReplayBatchFrame(sampleEvent)).toBe(false);
    expect(isPingFrame(ping)).toBe(true);
    expect(isPingFrame(replay)).toBe(false);

    expect(ackFrameSchema.parse(ack)).toEqual(ack);
    expect(serverEventFrameSchema.parse(sampleEvent)).toEqual(sampleEvent);
    expect(replayBatchFrameSchema.parse(replay)).toEqual(replay);
    expect(pingFrameSchema.parse(ping)).toEqual(ping);
  });

  it('rejects malformed server frames', () => {
    const invalidInputs: unknown[] = [
      null,
      {},
      { type: 'pong', ts: 123 },
      { type: 'ack', reqId: '', ok: true },
      { type: 'ack', reqId: 'r1', ok: 'yes' },
      { type: 'ack', reqId: 'r1', ok: false, error: 'not_a_real_error_code' },
      { ...sampleEvent, seq: 0 },
      { ...sampleEvent, seq: -1 },
      { ...sampleEvent, globalId: -1 },
      { ...sampleEvent, kind: 'bogus_kind' },
      { ...sampleEvent, data: 'not-an-object' },
      { ...sampleEvent, ts: Number.POSITIVE_INFINITY },
      { type: 'replay_batch', events: [{ ...sampleEvent, seq: 0 }] },
      { type: 'replay_batch', events: 'none' },
      { type: 'ping', ts: -1 },
      { type: 'ping', ts: 12.34 },
    ];

    for (const bad of invalidInputs) {
      expect(isWsServerFrame(bad)).toBe(false);
      expect(() => parseWsServerFrame(bad)).toThrow(ProtocolParseError);
      const safe = safeParseWsServerFrame(bad);
      expect(safe.ok).toBe(false);
    }

    expect(() => parseWsServerFrameJson('{bad json')).toThrow(ProtocolParseError);
  });
});

describe('Widget SummaryResponse schema & helpers', () => {
  const validSummary: SummaryResponse = {
    ts: 1797314701000,
    host: { name: 'ocgt-mbp', online: true },
    counts: { waitingApproval: 1, running: 2, error: 0, idle: 3 },
    items: [
      {
        id: 'thr_01JXYZ',
        title: 'Fix auth middleware',
        repo: 'hextrail',
        branch: 'feat/jwt',
        status: 'waiting_approval',
        updatedAt: 1797314680000,
      },
    ],
  };

  it('validates and round-trips design §6 summary payload', () => {
    expect(isSummaryResponse(validSummary)).toBe(true);
    expect(isSummaryItem(validSummary.items[0])).toBe(true);
    expect(summaryResponseSchema.parse(validSummary)).toEqual(validSummary);
    expect(parseSummaryResponse(validSummary)).toEqual(validSummary);
    expect(parseSummaryResponseJson(JSON.stringify(validSummary))).toEqual(validSummary);

    const safe = safeParseSummaryResponse(validSummary);
    expect(safe.ok).toBe(true);
  });

  it('rejects malformed summary payloads', () => {
    const badPayloads: unknown[] = [
      null,
      { ...validSummary, ts: -1 },
      { ...validSummary, host: { name: '', online: true } },
      { ...validSummary, counts: { ...validSummary.counts, running: -1 } },
      {
        ...validSummary,
        items: [{ ...validSummary.items[0], status: 'exploding' }],
      },
      {
        ...validSummary,
        items: [{ ...validSummary.items[0], id: '' }],
      },
    ];

    for (const bad of badPayloads) {
      expect(isSummaryResponse(bad)).toBe(false);
      expect(() => parseSummaryResponse(bad)).toThrow(ProtocolParseError);
      expect(safeParseSummaryResponse(bad).ok).toBe(false);
    }

    expect(() => parseSummaryResponseJson('not-json')).toThrow(ProtocolParseError);
  });
});

describe('SQLite DB row schemas & parsers (§5)', () => {
  const thread: ThreadRow = {
    id: 'thr_01',
    title: 'Implement policy engine',
    provider: 'claude_code',
    provider_session_id: 'sess_123',
    cwd: 'C:\\work\\hextrail',
    model: 'claude-sonnet',
    status: 'running',
    last_seq: 12,
    last_preview: 'Running vitest...',
    active_pid: 4242,
    last_activity_at: 1797314701000,
    created_at: 1797314600000,
  };

  const event: EventRow = {
    id: 1,
    thread_id: 'thr_01',
    seq: 1,
    kind: 'user_prompt',
    payload_json: '{"text":"hello"}',
    created_at: 1797314600000,
  };

  const approval: ApprovalRow = {
    id: 'apr_01',
    thread_id: 'thr_01',
    tool_name: 'bash',
    input_json: '{"cmd":"rm -rf dist"}',
    action_hash: 'f'.repeat(64),
    risk_level: 'high',
    status: 'pending',
    resolved_by_device_id: null,
    decision_note: null,
    created_at: 1797314650000,
    resolved_at: null,
  };

  const device: DeviceRow = {
    id: 'dev_01',
    name: 'iPhone 16 Pro',
    token_hash: '1'.repeat(64),
    widget_token_hash: '2'.repeat(64),
    public_key_jwk: '{"kty":"EC"}',
    status: 'active',
    last_seen_at: 1797314700000,
    last_ip: '127.0.0.1',
    paired_at: 1797314000000,
    revoked_at: null,
  };

  it('validates all four DB row types (including nullable fields)', () => {
    expect(isThreadRow(thread)).toBe(true);
    expect(parseThreadRow(thread)).toEqual(thread);
    expect(
      threadRowSchema.parse({
        ...thread,
        provider_session_id: null,
        model: null,
        active_pid: null,
      }),
    ).toBeDefined();

    expect(isEventRow(event)).toBe(true);
    expect(parseEventRow(event)).toEqual(event);
    expect(eventRowSchema.parse(event)).toEqual(event);

    expect(isApprovalRow(approval)).toBe(true);
    expect(parseApprovalRow(approval)).toEqual(approval);
    expect(
      approvalRowSchema.parse({
        ...approval,
        status: 'approved',
        resolved_by_device_id: 'dev_01',
        decision_note: 'looks safe',
        resolved_at: 1797314700000,
      }),
    ).toBeDefined();

    expect(isDeviceRow(device)).toBe(true);
    expect(parseDeviceRow(device)).toEqual(device);
    expect(
      deviceRowSchema.parse({
        ...device,
        status: 'revoked',
        last_seen_at: null,
        last_ip: null,
        revoked_at: 1797314900000,
      }),
    ).toBeDefined();
  });

  it('rejects malformed DB rows', () => {
    expect(isThreadRow({ ...thread, active_pid: 0 })).toBe(false);
    expect(() => parseThreadRow({ ...thread, provider: 'unknown' })).toThrow(ProtocolParseError);
    expect(isEventRow({ ...event, seq: 0 })).toBe(false);
    expect(() => parseEventRow({ ...event, kind: 'nope' })).toThrow(ProtocolParseError);
    expect(isApprovalRow({ ...approval, risk_level: 'extreme' })).toBe(false);
    expect(() => parseApprovalRow({ ...approval, status: 'invalid' })).toThrow(ProtocolParseError);
    expect(isDeviceRow({ ...device, status: 'deleted' })).toBe(false);
    expect(() => parseDeviceRow({ ...device, name: '' })).toThrow(ProtocolParseError);
  });
});
