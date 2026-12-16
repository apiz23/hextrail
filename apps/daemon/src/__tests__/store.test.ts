import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { generateDeviceKeyPair } from '@hextrail/crypto';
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

  it('migrates Phase 1 user_version 0 DB to user_version 2 without data loss', () => {
    const dbPath = makeTempDb();
    const raw = new DatabaseSync(dbPath);
    raw.exec(`
      CREATE TABLE threads (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        provider TEXT NOT NULL,
        provider_session_id TEXT,
        cwd TEXT NOT NULL,
        model TEXT,
        status TEXT NOT NULL,
        last_seq INTEGER NOT NULL DEFAULT 0,
        last_preview TEXT NOT NULL DEFAULT '',
        active_pid INTEGER,
        last_activity_at INTEGER NOT NULL,
        created_at INTEGER NOT NULL
      );
      CREATE TABLE events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
        seq INTEGER NOT NULL,
        kind TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        UNIQUE(thread_id, seq)
      );
      CREATE TABLE approvals (
        id TEXT PRIMARY KEY,
        thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
        tool_name TEXT NOT NULL,
        input_json TEXT NOT NULL,
        action_hash TEXT NOT NULL,
        risk_level TEXT NOT NULL,
        status TEXT NOT NULL,
        resolved_by_device_id TEXT,
        decision_note TEXT,
        created_at INTEGER NOT NULL,
        resolved_at INTEGER
      );
      CREATE TABLE devices (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        token_hash TEXT NOT NULL UNIQUE,
        widget_token_hash TEXT NOT NULL UNIQUE,
        public_key_jwk TEXT NOT NULL,
        status TEXT NOT NULL,
        last_seen_at INTEGER,
        last_ip TEXT,
        paired_at INTEGER NOT NULL,
        revoked_at INTEGER
      );
      CREATE TABLE pairing_tokens (
        token_hash TEXT PRIMARY KEY,
        sas_code TEXT NOT NULL,
        expires_at INTEGER NOT NULL,
        consumed_at INTEGER
      );
    `);
    raw
      .prepare(
        `INSERT INTO threads (id, title, provider, cwd, status, last_activity_at, created_at)
         VALUES ('thr_v1', 'Legacy Thread', 'demo', '/tmp', 'idle', 1000, 1000)`,
      )
      .run();
    raw
      .prepare(
        `INSERT INTO devices (id, name, token_hash, widget_token_hash, public_key_jwk, status, paired_at)
         VALUES ('dev_v1', 'Legacy CLI', ?, ?, '{}', 'active', 1000)`,
      )
      .run(sha256Hex('legacy-tok'), sha256Hex('legacy-widget'));
    raw.close();

    const store = new DaemonStore(dbPath);
    expect(store.getSchemaVersion()).toBe(2);
    expect(store.getThread('thr_v1')?.title).toBe('Legacy Thread');
    expect(store.authenticateToken('legacy-tok')?.device.id).toBe('dev_v1');
    expect(store.listPendingPairingSessions()).toEqual([]);
    store.close();
  });

  it('consumes pairing tokens atomically, manages sessions, revokes all prior devices, and delivers tokens once', () => {
    const store = new DaemonStore(':memory:');
    const now = 1_700_000_000_000;

    // Seed two active devices (full + widget) to verify single-device revocation
    const prevFull = store.addDevice({ name: 'Old Phone' });
    const prevWidget = store.addDevice({ name: 'Old Widget', widgetOnly: true });

    const { pairToken } = store.createPairingToken({ ttlMs: 60_000, now });
    const kp1 = generateDeviceKeyPair();

    // Expired attempt fails
    const expiredAttempt = store.consumePairingTokenAndCreateSession({
      pairToken,
      deviceName: 'New iPhone',
      devicePubKey: kp1.publicKey,
      now: now + 60_000,
    });
    expect(expiredAttempt).toEqual({ ok: false, reason: 'invalid_or_expired' });

    // Valid consume succeeds once
    const first = store.consumePairingTokenAndCreateSession({
      pairToken,
      deviceName: 'New iPhone',
      devicePubKey: kp1.publicKey,
      sessionTtlMs: 300_000,
      now: now + 1000,
    });
    expect(first.ok).toBe(true);
    if (!first.ok) throw new Error('unreachable');

    // Second consume of same token fails atomically
    const replay = store.consumePairingTokenAndCreateSession({
      pairToken,
      deviceName: 'Attacker',
      devicePubKey: kp1.publicKey,
      now: now + 1001,
    });
    expect(replay).toEqual({ ok: false, reason: 'invalid_or_expired' });

    // Pending before approval
    expect(store.listPendingPairingSessions(now + 2000)).toHaveLength(1);
    expect(store.finalizePairingPoll(first.session.id, first.pollToken, now + 2000)).toEqual({
      ok: true,
      status: 'pending',
    });

    // Wrong pollToken -> unauthorized
    expect(store.finalizePairingPoll(first.session.id, 'wrong-secret', now + 2000)).toEqual({
      ok: false,
      code: 'unauthorized',
    });

    // Approve -> first poll returns paired with both tokens and revokes ALL previous active devices
    const approved = store.approvePairingSession(first.session.id, now + 3000);
    expect(approved.ok).toBe(true);
    expect(store.listPendingPairingSessions(now + 3000)).toHaveLength(0);

    const finalized = store.finalizePairingPoll(first.session.id, first.pollToken, now + 4000);
    expect(finalized.ok).toBe(true);
    if (!finalized.ok || finalized.status !== 'paired') throw new Error('expected paired');
    expect(finalized.revokedDeviceIds.sort()).toEqual([prevFull.device.id, prevWidget.device.id].sort());
    expect(finalized.bearerToken).toBeTruthy();
    expect(finalized.widgetToken).toBeTruthy();
    expect(finalized.bearerToken).not.toBe(finalized.widgetToken);

    // Previous devices are revoked; new device has both full and widget tokens + real pubkey
    expect(store.authenticateToken(prevFull.token)).toBeNull();
    expect(store.authenticateToken(prevWidget.token)).toBeNull();
    const authFull = store.authenticateToken(finalized.bearerToken);
    expect(authFull?.scope).toBe('full');
    expect(authFull?.device.id).toBe(finalized.deviceId);
    expect(JSON.parse(authFull!.device.public_key_jwk)).toEqual(kp1.publicKey);
    const authWidget = store.authenticateToken(finalized.widgetToken);
    expect(authWidget?.scope).toBe('widget');
    expect(authWidget?.device.id).toBe(finalized.deviceId);

    // Subsequent polls return expired without re-delivering tokens
    expect(store.finalizePairingPoll(first.session.id, first.pollToken, now + 5000)).toEqual({
      ok: true,
      status: 'expired',
    });

    // Rejection & expiration paths
    const tok2 = store.createPairingToken({ ttlMs: 60_000, now });
    const ex2 = store.consumePairingTokenAndCreateSession({
      pairToken: tok2.pairToken,
      deviceName: 'Rejected Phone',
      devicePubKey: kp1.publicKey,
      sessionTtlMs: 10_000,
      now,
    });
    if (!ex2.ok) throw new Error('expected ok');
    expect(store.rejectPairingSession(ex2.session.id, now + 100).ok).toBe(true);
    expect(store.approvePairingSession(ex2.session.id, now + 200).ok).toBe(false);
    expect(store.finalizePairingPoll(ex2.session.id, ex2.pollToken, now + 300)).toEqual({
      ok: true,
      status: 'rejected',
    });

    const tok3 = store.createPairingToken({ ttlMs: 60_000, now });
    const ex3 = store.consumePairingTokenAndCreateSession({
      pairToken: tok3.pairToken,
      deviceName: 'Expired Phone',
      devicePubKey: kp1.publicKey,
      sessionTtlMs: 5_000,
      now,
    });
    if (!ex3.ok) throw new Error('expected ok');
    expect(store.finalizePairingPoll(ex3.session.id, ex3.pollToken, now + 5_000)).toEqual({
      ok: true,
      status: 'expired',
    });
    expect(store.getPairingSession(ex3.session.id)?.status).toBe('expired');

    store.close();
  });
});
