import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { actionHash } from '@hextrail/policy';
import { DaemonStore, sha256Hex } from '../store.js';

const tempDirs: string[] = [];

function makeTempDb(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'agentd-store-test-'));
  tempDirs.push(dir);
  return path.join(dir, 'agentd.db');
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('DaemonStore', () => {
  it('applies §5 schema idempotently with WAL mode enabled', () => {
    const dbPath = makeTempDb();
    const store1 = new DaemonStore(dbPath);
    expect(store1.getJournalMode().toLowerCase()).toBe('wal');
    store1.close();

    // Reopening the same DB must run migrations idempotently
    const store2 = new DaemonStore(dbPath);
    expect(store2.getJournalMode().toLowerCase()).toBe('wal');
    expect(store2.listThreads()).toEqual([]);
    expect(store2.listDevices()).toEqual([]);
    store2.close();
  });

  it('assigns monotonic per-thread seq and global id atomically in one transaction', () => {
    const store = new DaemonStore(':memory:');
    const t1 = store.insertThread({
      title: 'Thread 1',
      provider: 'demo',
      cwd: process.cwd(),
    });
    const t2 = store.insertThread({
      title: 'Thread 2',
      provider: 'demo',
      cwd: process.cwd(),
    });

    const e1 = store.appendEvent(t1.id, 'user_prompt', { text: 'first' });
    const e2 = store.appendEvent(t2.id, 'user_prompt', { text: 'second' });
    const e3 = store.appendEvent(t1.id, 'assistant_delta', { text: 'reply' });

    expect(e1.event.seq).toBe(1);
    expect(e1.event.id).toBe(1);
    expect(e2.event.seq).toBe(1);
    expect(e2.event.id).toBe(2);
    expect(e3.event.seq).toBe(2);
    expect(e3.event.id).toBe(3);

    expect(store.getThread(t1.id)?.last_seq).toBe(2);
    expect(store.getThread(t2.id)?.last_seq).toBe(1);

    // Transaction rollback leaves state untouched
    expect(() =>
      store.transaction(() => {
        store.appendEvent(t1.id, 'assistant_delta', { text: 'should rollback' });
        throw new Error('forced failure');
      }),
    ).toThrow('forced failure');

    expect(store.getThread(t1.id)?.last_seq).toBe(2);
    expect(store.getEventsForThread(t1.id)).toHaveLength(2);

    // Replay honors both globalCursor and per-thread seq cursors
    const replayed = store.replayEvents({
      globalCursor: 1,
      cursors: { [t1.id]: 1 },
    });
    expect(replayed.map((r) => [r.thread_id, r.seq, r.id])).toEqual([
      [t2.id, 1, 2],
      [t1.id, 2, 3],
    ]);

    store.close();
  });

  it('stores SHA-256 device token hashes and enforces revocation', () => {
    const store = new DaemonStore(':memory:');
    const { device, token, tokenType } = store.addDevice({ name: 'Pixel 9' });
    expect(tokenType).toBe('full');
    expect(token).toMatch(/^[0-9a-f]{64}$/);
    expect(device.token_hash).toBe(sha256Hex(token));
    expect(device.token_hash).not.toBe(token);

    const authOk = store.authenticateToken(token, '127.0.0.1');
    expect(authOk?.device.id).toBe(device.id);
    expect(authOk?.scope).toBe('full');

    expect(store.authenticateToken('wrong-token')).toBeNull();

    const widget = store.addDevice({ name: 'LockScreen', widgetOnly: true });
    expect(widget.tokenType).toBe('widget');
    expect(store.authenticateToken(widget.token)?.scope).toBe('widget');

    store.revokeDevice(device.id);
    expect(store.authenticateToken(token)).toBeNull();
    store.close();
  });

  it('validates action_hash and pending status on resolveApproval', () => {
    const store = new DaemonStore(':memory:');
    const t = store.insertThread({
      title: 'Approval Test',
      provider: 'demo',
      cwd: process.cwd(),
    });
    const hash = actionHash({ tool: 'bash', inputJson: '{"command":"ls"}', cwd: t.cwd });
    const approval = store.insertApproval({
      threadId: t.id,
      toolName: 'bash',
      inputJson: '{"command":"ls"}',
      actionHash: hash,
      riskLevel: 'medium',
    });

    const mismatch = store.resolveApproval({
      approvalId: approval.id,
      actionHash: 'deadbeef',
      decision: 'approve',
    });
    expect(mismatch).toEqual({
      ok: false,
      code: 'policy_denied',
      message: 'Action hash mismatch',
    });
    expect(store.pendingApprovals(t.id)).toHaveLength(1);

    const ok = store.resolveApproval({
      approvalId: approval.id,
      actionHash: hash,
      decision: 'approve',
    });
    expect(ok.ok).toBe(true);
    expect(store.pendingApprovals(t.id)).toHaveLength(0);

    // Second resolution must fail as approval_expired
    const second = store.resolveApproval({
      approvalId: approval.id,
      actionHash: hash,
      decision: 'reject',
    });
    expect(second.ok).toBe(false);
    if (!second.ok) {
      expect(second.code).toBe('approval_expired');
    }

    store.close();
  });
});
