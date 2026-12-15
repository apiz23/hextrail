import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { SummaryResponse, WsServerFrame } from '@hextrail/protocol';
import { WebSocket } from 'ws';
import { DaemonServer } from '../server.js';
import { DaemonStore } from '../store.js';
import { Supervisor } from '../supervisor.js';

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    const fn = cleanups.pop()!;
    await fn();
  }
});

function setupDaemon(opts?: { approvalTimeoutMs?: number; pingIntervalMs?: number }) {
  const workspaceRoot = mkdtempSync(path.join(os.tmpdir(), 'agentd-srv-test-'));
  const store = new DaemonStore(':memory:');
  const supervisor = new Supervisor({
    store,
    workspaceRoots: [workspaceRoot],
    approvalTimeoutMs: opts?.approvalTimeoutMs ?? 300_000,
  });
  const server = new DaemonServer({
    store,
    supervisor,
    host: '127.0.0.1',
    port: 0,
    pingIntervalMs: opts?.pingIntervalMs ?? 15_000,
    hostName: 'test-host',
  });

  cleanups.push(async () => {
    supervisor.stopAll();
    await server.stop();
    store.close();
    rmSync(workspaceRoot, { recursive: true, force: true });
  });

  return { workspaceRoot, store, supervisor, server };
}

class WsHarness {
  readonly frames: WsServerFrame[] = [];
  private waiters: Array<(f: WsServerFrame) => boolean> = [];

  constructor(readonly ws: WebSocket) {
    ws.on('message', (raw) => {
      const frame = JSON.parse(raw.toString()) as WsServerFrame;
      this.frames.push(frame);
      this.waiters = this.waiters.filter((fn) => !fn(frame));
    });
  }

  waitFor<T extends WsServerFrame>(predicate: (f: WsServerFrame) => f is T): Promise<T>;
  waitFor(predicate: (f: WsServerFrame) => boolean): Promise<WsServerFrame>;
  waitFor(predicate: (f: WsServerFrame) => boolean): Promise<WsServerFrame> {
    const existing = this.frames.find(predicate);
    if (existing) return Promise.resolve(existing);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error(`Timed out waiting for WS frame. Seen: ${JSON.stringify(this.frames)}`));
      }, 3000);
      this.waiters.push((frame) => {
        if (predicate(frame)) {
          clearTimeout(timer);
          resolve(frame);
          return true;
        }
        return false;
      });
    });
  }

  send(frame: unknown): void {
    this.ws.send(JSON.stringify(frame));
  }
}

describe('DaemonServer', () => {
  it('refuses non-loopback bind unless unsafeBind is true', () => {
    const store = new DaemonStore(':memory:');
    const supervisor = new Supervisor({ store, workspaceRoots: [process.cwd()] });
    expect(
      () => new DaemonServer({ store, supervisor, host: '0.0.0.0', port: 0 }),
    ).toThrow(/non-loopback/i);
    store.close();
  });

  it('enforces fail-closed 401 on /api/summary, redacts secrets/paths, <1.5KB, and supports ETag/304', async () => {
    const { workspaceRoot, store, supervisor, server } = setupDaemon();
    const bound = await server.start();
    const baseUrl = `http://${bound.host}:${bound.port}`;

    // Unauthenticated -> 401
    const unauth = await fetch(`${baseUrl}/api/summary`);
    expect(unauth.status).toBe(401);

    // Bad token -> 401
    const badAuth = await fetch(`${baseUrl}/api/summary`, {
      headers: { Authorization: 'Bearer invalid-token' },
    });
    expect(badAuth.status).toBe(401);

    // Widget token works on summary, forbidden on POST /api/threads
    const widget = store.addDevice({ name: 'Widget', widgetOnly: true });
    supervisor.createThread({
      title: 'Fix auth with sk-ant-secretkey1234567890',
      provider: 'demo',
      cwd: workspaceRoot,
    });

    const res1 = await fetch(`${baseUrl}/api/summary`, {
      headers: { Authorization: `Bearer ${widget.token}` },
    });
    expect(res1.status).toBe(200);
    const etag = res1.headers.get('etag');
    expect(etag).toBeTruthy();

    const text = await res1.text();
    expect(Buffer.byteLength(text, 'utf8')).toBeLessThan(1536);
    expect(text).not.toContain('sk-ant-secretkey1234567890');
    expect(text).toContain('[REDACTED:anthropic-key]');
    // No full workspace path in summary
    expect(text).not.toContain(workspaceRoot);

    const summary = JSON.parse(text) as SummaryResponse;
    expect(summary.host).toEqual({ name: 'test-host', online: true });
    expect(summary.counts.running).toBe(1);
    expect(summary.items[0]?.repo).toBe(path.win32.basename(workspaceRoot));

    // ETag -> 304 Not Modified
    const res304 = await fetch(`${baseUrl}/api/summary`, {
      headers: {
        Authorization: `Bearer ${widget.token}`,
        'If-None-Match': etag!,
      },
    });
    expect(res304.status).toBe(304);

    // Widget token cannot create threads (403)
    const writeRes = await fetch(`${baseUrl}/api/threads`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${widget.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ provider: 'demo', title: 'Should fail' }),
    });
    expect(writeRes.status).toBe(403);
  });

  it('closes unauthenticated WS upgrades with 1008', async () => {
    const { store, server } = setupDaemon();
    const bound = await server.start();

    const closeCodeNoAuth = await new Promise<number>((resolve) => {
      const ws = new WebSocket(`ws://${bound.host}:${bound.port}/ws`);
      ws.on('close', (code) => resolve(code));
    });
    expect(closeCodeNoAuth).toBe(1008);

    const widget = store.addDevice({ name: 'Widget', widgetOnly: true });
    const closeCodeWidget = await new Promise<number>((resolve) => {
      const ws = new WebSocket(`ws://${bound.host}:${bound.port}/ws`, {
        headers: { Authorization: `Bearer ${widget.token}` },
      });
      ws.on('close', (code) => resolve(code));
    });
    expect(closeCodeWidget).toBe(1008);
  });

  it('runs end-to-end approval flow over real WS client and rejects action_hash mismatch', async () => {
    const { workspaceRoot, store, server } = setupDaemon({ pingIntervalMs: 50 });
    const bound = await server.start();
    const baseUrl = `http://${bound.host}:${bound.port}`;
    const { token } = store.addDevice({ name: 'Test Phone' });

    // Create thread via POST /api/threads
    const createRes = await fetch(`${baseUrl}/api/threads`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        title: 'Demo Run',
        provider: 'demo',
        cwd: workspaceRoot,
      }),
    });
    expect(createRes.status).toBe(201);
    const { thread } = (await createRes.json()) as { thread: { id: string } };

    // Connect authenticated WS client
    const ws = new WebSocket(`ws://${bound.host}:${bound.port}/ws`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    await new Promise<void>((resolve, reject) => {
      ws.once('open', () => resolve());
      ws.once('error', reject);
    });
    cleanups.push(() => {
      ws.close();
    });

    const harness = new WsHarness(ws);

    // Hello replay receives initial status_change event
    harness.send({ type: 'hello', cursors: {}, globalCursor: 0 });
    const replay = await harness.waitFor((f) => f.type === 'replay_batch');
    expect(replay.type).toBe('replay_batch');
    if (replay.type === 'replay_batch') {
      expect(replay.events.length).toBeGreaterThanOrEqual(1);
    }

    // Heartbeat ping arrives
    const ping = await harness.waitFor((f) => f.type === 'ping');
    expect(ping.type).toBe('ping');

    // Send bash prompt -> triggers approval_requested
    harness.send({
      type: 'send_prompt',
      reqId: 'req_prompt_1',
      threadId: thread.id,
      text: 'bash: echo sk-ant-secretvalue123456',
    });

    const ackPrompt = await harness.waitFor(
      (f) => f.type === 'ack' && f.reqId === 'req_prompt_1',
    );
    expect(ackPrompt).toMatchObject({ type: 'ack', reqId: 'req_prompt_1', ok: true });

    const approvalReq = await harness.waitFor(
      (f) => f.type === 'event' && f.kind === 'approval_requested',
    );
    expect(approvalReq.type).toBe('event');
    if (approvalReq.type !== 'event') throw new Error('unreachable');

    // Secret must be redacted on outbound WS payload
    expect(JSON.stringify(approvalReq)).not.toContain('sk-ant-secretvalue123456');

    const approvalId = approvalReq.data.approvalId as string;
    const realHash = approvalReq.data.actionHash as string;

    // Mismatched actionHash must be rejected with policy_denied
    harness.send({
      type: 'resolve_approval',
      reqId: 'req_bad_hash',
      approvalId,
      decision: 'approve',
      actionHash: '00000000000000000000000000000000',
    });
    const badAck = await harness.waitFor(
      (f) => f.type === 'ack' && f.reqId === 'req_bad_hash',
    );
    expect(badAck).toMatchObject({
      type: 'ack',
      reqId: 'req_bad_hash',
      ok: false,
      error: 'policy_denied',
    });

    // Matching actionHash approves and forwards to DemoAdapter
    harness.send({
      type: 'resolve_approval',
      reqId: 'req_good_hash',
      approvalId,
      decision: 'approve',
      actionHash: realHash,
    });
    const goodAck = await harness.waitFor(
      (f) => f.type === 'ack' && f.reqId === 'req_good_hash',
    );
    expect(goodAck).toMatchObject({ type: 'ack', reqId: 'req_good_hash', ok: true });

    const resolvedEv = await harness.waitFor(
      (f) => f.type === 'event' && f.kind === 'approval_resolved',
    );
    expect(resolvedEv.type).toBe('event');

    const toolResult = await harness.waitFor(
      (f) => f.type === 'event' && f.kind === 'tool_result',
    );
    expect(toolResult.type).toBe('event');
    if (toolResult.type === 'event') {
      expect(toolResult.data.ok).toBe(true);
    }

    // Interrupt thread over WS
    harness.send({
      type: 'interrupt_thread',
      reqId: 'req_int',
      threadId: thread.id,
    });
    const intAck = await harness.waitFor((f) => f.type === 'ack' && f.reqId === 'req_int');
    expect(intAck).toMatchObject({ type: 'ack', reqId: 'req_int', ok: true });
    expect(store.getThread(thread.id)?.status).toBe('interrupted');
  });
});
