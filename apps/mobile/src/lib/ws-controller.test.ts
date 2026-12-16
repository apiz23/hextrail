import { parseWsClientFrameJson, type ServerEventFrame } from '@hextrail/protocol';
import { describe, expect, it, vi } from 'vitest';
import { extractDiffsFromEvents, parseUnifiedDiff } from './diff.js';
import { generateDeviceKeyPair, parseDpopHeader, verifyRequestSignature } from './dpop.js';
import {
  buildWsConnectDescriptor,
  buildWsUrl,
  computeReconnectDelayMs,
  deriveConnectionPill,
  sortThreads,
  WsController,
  type DerivedThread,
  type WebSocketLike,
} from './ws-controller.js';

class FakeSocket implements WebSocketLike {
  readyState = 0;
  onopen: ((event?: unknown) => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onerror: ((event?: unknown) => void) | null = null;
  onclose: ((event: { code?: number; reason?: string }) => void) | null = null;
  readonly sent: string[] = [];
  closedWith: { code?: number; reason?: string } | null = null;

  send(data: string): void {
    this.sent.push(data);
  }

  close(code?: number, reason?: string): void {
    this.readyState = 3;
    this.closedWith = { code, reason };
  }

  triggerOpen(): void {
    this.readyState = 1;
    this.onopen?.();
  }

  triggerMessage(payload: unknown): void {
    this.onmessage?.({ data: typeof payload === 'string' ? payload : JSON.stringify(payload) });
  }

  triggerClose(code = 1006, reason = ''): void {
    this.readyState = 3;
    this.onclose?.({ code, reason });
  }
}

describe('ws-controller & diff', () => {
  it('builds wss:// URL and signed DPoP + Bearer upgrade headers', () => {
    const kp = generateDeviceKeyPair();
    expect(buildWsUrl('https://100.88.12.4:8443')).toBe('wss://100.88.12.4:8443/ws');
    expect(buildWsUrl('https://100.88.12.4:8443', 'tok_abc')).toBe(
      'wss://100.88.12.4:8443/ws?bearer=tok_abc',
    );

    const descriptor = buildWsConnectDescriptor({
      baseUrl: 'https://100.88.12.4:8443',
      deviceId: 'dev_1',
      bearerToken: 'secret_bearer',
      privateKey: kp.privateKeyJwk,
      timestampMs: 1730000055555,
      nonce: 'ws_nonce_1',
    });

    expect(descriptor.url).toBe('wss://100.88.12.4:8443/ws');
    expect(descriptor.headers.Authorization).toBe('Bearer secret_bearer');
    const parsedDpop = parseDpopHeader(descriptor.headers.DPoP!);
    expect(parsedDpop).not.toBeNull();
    expect(
      verifyRequestSignature({
        method: 'GET',
        path: '/ws',
        timestampMs: parsedDpop!.timestampMs,
        nonce: parsedDpop!.nonce,
        body: '',
        signature: parsedDpop!.signature,
        publicKey: kp.publicKey,
      }),
    ).toBe(true);
  });

  it('sorts threads strictly by waiting_approval > running > error > idle > interrupted > archived', () => {
    const base = {
      provider: 'claude_code',
      lastSeq: 1,
      lastPreview: '',
      pendingApprovalCount: 0,
      eventCount: 1,
    };
    const unsorted: DerivedThread[] = [
      { ...base, id: 't_arch', title: 'Arch', status: 'archived', lastActivityAt: 999 },
      { ...base, id: 't_idle', title: 'Idle', status: 'idle', lastActivityAt: 900 },
      { ...base, id: 't_err', title: 'Err', status: 'error', lastActivityAt: 100 },
      { ...base, id: 't_run_old', title: 'Run Old', status: 'running', lastActivityAt: 200 },
      { ...base, id: 't_run_new', title: 'Run New', status: 'running', lastActivityAt: 500 },
      { ...base, id: 't_int', title: 'Int', status: 'interrupted', lastActivityAt: 999 },
      { ...base, id: 't_wait', title: 'Wait', status: 'waiting_approval', lastActivityAt: 10 },
    ];

    const sorted = sortThreads(unsorted);
    expect(sorted.map((t) => t.id)).toEqual([
      't_wait',
      't_run_new',
      't_run_old',
      't_err',
      't_idle',
      't_int',
      't_arch',
    ]);
  });

  it('handles hello, replay_batch, live events, approvals, acks, pings, and command serialization', () => {
    const sockets: FakeSocket[] = [];
    const kp = generateDeviceKeyPair();
    const controller = new WsController({
      wsFactory: () => {
        const s = new FakeSocket();
        sockets.push(s);
        return s;
      },
      now: () => 1730000100000,
    });

    controller.connect({
      baseUrl: 'https://mbp.local:8443',
      transport: 'lan',
      spkiFp: `sha256:${'a'.repeat(64)}`,
      hostName: 'ocgt-mbp',
      deviceId: 'dev_1',
      bearerToken: 'tok_1',
      privateKey: kp.privateKeyJwk,
      latencyMs: 12,
    });

    const sock = sockets[0]!;
    sock.triggerOpen();

    // Verify hello frame sent immediately on open
    expect(sock.sent).toHaveLength(1);
    const helloFrame = parseWsClientFrameJson(sock.sent[0]!);
    expect(helloFrame).toEqual({ type: 'hello', cursors: {}, globalCursor: 0 });
    expect(deriveConnectionPill(controller.getState(), 1730000100000)).toBe('LAN');

    // Replay batch with 2 threads + 1 pending approval
    const replayEvents: ServerEventFrame[] = [
      {
        type: 'event',
        globalId: 10,
        threadId: 'thr_idle',
        seq: 1,
        kind: 'status_change',
        ts: 1730000090000,
        data: { status: 'idle', title: 'Refactor SDK' },
      },
      {
        type: 'event',
        globalId: 11,
        threadId: 'thr_hot',
        seq: 1,
        kind: 'status_change',
        ts: 1730000095000,
        data: { status: 'running', title: 'Fix Auth' },
      },
      {
        type: 'event',
        globalId: 12,
        threadId: 'thr_hot',
        seq: 2,
        kind: 'approval_requested',
        ts: 1730000096000,
        data: {
          approvalId: 'apr_1',
          tool: 'bash',
          input: { command: 'rm -rf dist' },
          actionHash: 'hash_abc',
          riskLevel: 'high',
          reason: 'Destructive command',
        },
      },
    ];
    sock.triggerMessage({ type: 'replay_batch', events: replayEvents });

    let state = controller.getState();
    expect(state.globalCursor).toBe(12);
    expect(state.cursors).toEqual({ thr_idle: 1, thr_hot: 2 });
    expect(state.threads.map((t) => t.id)).toEqual(['thr_hot', 'thr_idle']);
    expect(state.threads[0]!.status).toBe('waiting_approval');
    expect(state.counts).toEqual({ waitingApproval: 1, running: 0, error: 0, idle: 1 });
    expect(state.pendingApprovalsByThread.thr_hot).toHaveLength(1);
    expect(state.pendingApprovalsByThread.thr_hot![0]!.riskLevel).toBe('high');

    // Duplicate event seq should be ignored
    sock.triggerMessage(replayEvents[2]!);
    expect(controller.getState().eventsByThread.thr_hot).toHaveLength(2);

    // Send commands and validate serialization against @hextrail/protocol
    const resolveCmd = controller.resolveApproval({
      approvalId: 'apr_1',
      decision: 'approve',
      actionHash: 'hash_abc',
      reqId: 'req_apr_1',
    });
    expect(parseWsClientFrameJson(sock.sent[1]!)).toEqual(resolveCmd);

    const promptCmd = controller.sendPrompt('thr_hot', 'Continue', 'req_prompt_1');
    expect(parseWsClientFrameJson(sock.sent[2]!)).toEqual(promptCmd);

    const interruptCmd = controller.interruptThread('thr_hot', 'req_int_1');
    expect(parseWsClientFrameJson(sock.sent[3]!)).toEqual(interruptCmd);

    // Receive ack, ping, and approval_resolved
    sock.triggerMessage({ type: 'ack', reqId: 'req_apr_1', ok: true });
    sock.triggerMessage({ type: 'ping', ts: 1730000105000 });
    sock.triggerMessage({
      type: 'event',
      globalId: 13,
      threadId: 'thr_hot',
      seq: 3,
      kind: 'approval_resolved',
      ts: 1730000106000,
      data: { approvalId: 'apr_1', decision: 'approved', tool: 'bash' },
    });

    state = controller.getState();
    expect(state.lastAck?.reqId).toBe('req_apr_1');
    expect(state.lastPingAt).toBe(1730000105000);
    expect(state.pendingApprovalsByThread.thr_hot).toHaveLength(0);
    expect(state.threads[0]!.status).toBe('running');
    expect(state.counts).toEqual({ waitingApproval: 0, running: 1, error: 0, idle: 1 });
  });

  it('reconnects with backoff, transitions to Host Asleep, and halts on close 1008 revoke', () => {
    vi.useFakeTimers();
    try {
      const sockets: FakeSocket[] = [];
      const onRevoked = vi.fn();
      const controller = new WsController({
        wsFactory: () => {
          const s = new FakeSocket();
          sockets.push(s);
          return s;
        },
        baseReconnectMs: 100,
        maxReconnectMs: 1000,
        jitterRatio: 0,
        asleepAfterAttempts: 2,
        onRevoked,
      });

      expect(computeReconnectDelayMs(0, { baseDelayMs: 500, jitterRatio: 0 })).toBe(500);
      expect(computeReconnectDelayMs(1, { baseDelayMs: 500, jitterRatio: 0 })).toBe(1000);
      expect(computeReconnectDelayMs(10, { baseDelayMs: 500, maxDelayMs: 5000, jitterRatio: 0 })).toBe(
        5000,
      );

      controller.connect({
        baseUrl: 'https://100.88.12.4:8443',
        transport: 'tailscale',
        spkiFp: `sha256:${'b'.repeat(64)}`,
        hostName: 'mac-studio',
        deviceId: 'dev_2',
        bearerToken: 'tok_2',
      });

      sockets[0]!.triggerClose(1006, 'network lost');
      expect(controller.getState().connectionStatus).toBe('reconnecting');
      expect(deriveConnectionPill(controller.getState())).toBe('Reconnecting');

      vi.advanceTimersByTime(100);
      expect(sockets).toHaveLength(2);

      sockets[1]!.triggerClose(1006, 'still offline');
      expect(controller.getState().connectionStatus).toBe('host_asleep');
      expect(deriveConnectionPill(controller.getState())).toBe('Host Asleep');

      vi.advanceTimersByTime(200);
      expect(sockets).toHaveLength(3);

      // Revoked (1008) stops auto-reconnect
      sockets[2]!.triggerClose(1008, 'Device revoked');
      expect(controller.getState().connectionStatus).toBe('revoked');
      expect(onRevoked).toHaveBeenCalledWith('Device revoked');

      vi.advanceTimersByTime(10_000);
      expect(sockets).toHaveLength(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it('parses multi-file unified diffs and extracts them from thread events', () => {
    const rawDiff = [
      'diff --git a/src/auth.ts b/src/auth.ts',
      'index 1111111..2222222 100644',
      '--- a/src/auth.ts',
      '+++ b/src/auth.ts',
      '@@ -10,3 +10,4 @@ export function verify() {',
      ' const ok = checkToken();',
      '-return false;',
      '+if (!ok) return false;',
      '+return true;',
      'diff --git a/README.md b/README.md',
      '--- a/README.md',
      '+++ b/README.md',
      '@@ -1,2 +1,2 @@',
      '-Old title',
      '+New title',
      ' Body',
    ].join('\n');

    const files = parseUnifiedDiff(rawDiff);
    expect(files).toHaveLength(2);
    expect(files[0]!.path).toBe('src/auth.ts');
    expect(files[0]!.additions).toBe(2);
    expect(files[0]!.deletions).toBe(1);
    const addedLine = files[0]!.lines.find((l) => l.text === '+if (!ok) return false;');
    expect(addedLine?.kind).toBe('add');
    expect(addedLine?.newLineNumber).toBe(11);

    expect(files[1]!.path).toBe('README.md');
    expect(files[1]!.additions).toBe(1);
    expect(files[1]!.deletions).toBe(1);

    const events: ServerEventFrame[] = [
      {
        type: 'event',
        globalId: 1,
        threadId: 'thr_1',
        seq: 1,
        kind: 'tool_result',
        ts: 1000,
        data: { tool: 'edit_file', diff: rawDiff },
      },
      {
        type: 'event',
        globalId: 2,
        threadId: 'thr_1',
        seq: 2,
        kind: 'tool_result',
        ts: 2000,
        data: {
          tool: 'edit_file',
          path: 'README.md',
          diff: '@@ -1,1 +1,1 @@\n-New title\n+Final title\n',
        },
      },
    ];

    const extracted = extractDiffsFromEvents(events);
    expect(extracted).toHaveLength(2);
    const readme = extracted.find((f) => f.path === 'README.md');
    expect(readme?.eventSeq).toBe(2);
    expect(readme?.lines.some((l) => l.text === '+Final title')).toBe(true);
  });
});
