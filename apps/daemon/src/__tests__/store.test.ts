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

  it('migrates a legacy user_version 0 DB without data loss', () => {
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
    expect(store.getThread('thr_v1')?.title).toBe('Legacy Thread');
    expect(store.authenticateToken('legacy-tok')?.device.id).toBe('dev_v1');
    store.close();
  });

  it('consumes pairing tokens atomically and revokes prior active devices', () => {
    const store = new DaemonStore(':memory:');
    const now = 1_700_000_000_000;

    const prevFull = store.addDevice({ name: 'Old Phone' });
    const prevWidget = store.addDevice({ name: 'Old Widget', widgetOnly: true });

    const tokenHash = sha256Hex('one-time-pair-token');
    store.createPairingToken({ tokenHash, sasCode: '4821', expiresAt: now + 60_000 });

    // Expired attempt fails
    expect(store.consumePairingToken(tokenHash, now + 60_000)).toBeNull();

    // Valid consume succeeds exactly once
    const first = store.consumePairingToken(tokenHash, now + 1_000);
    expect(first).toEqual({ sasCode: '4821', expiresAt: now + 60_000 });
    expect(store.consumePairingToken(tokenHash, now + 1_001)).toBeNull();

    // Revoke all previous active devices, then add the newly paired keyed device
    const revoked = store.revokeAllActiveDevices();
    expect(revoked.sort()).toEqual([prevFull.device.id, prevWidget.device.id].sort());

    const kp = generateDeviceKeyPair();
    const added = store.addDevice({
      name: 'New iPhone',
      publicKeyJwk: JSON.stringify(kp.publicJwk),
    });
    expect(store.authenticateToken(prevFull.token)).toBeNull();
    expect(store.authenticateToken(prevWidget.token)).toBeNull();
    const authFull = store.authenticateToken(added.token);
    expect(authFull?.scope).toBe('full');
    expect(authFull?.device.id).toBe(added.device.id);
    expect(JSON.parse(authFull!.device.public_key_jwk)).toEqual(kp.publicJwk);
    const authWidget = store.authenticateToken(added.widgetToken);
    expect(authWidget?.scope).toBe('widget');
    expect(authWidget?.device.id).toBe(added.device.id);

    store.close();
  });

  it('cascades revocation from a paired device to its widget companion', () => {
    const store = new DaemonStore(':memory:');
    const phone = store.addDevice({ name: 'Phone', publicKeyJwk: '{}' });
    const widget = store.addDevice({
      name: 'Phone (widget)',
      widgetOnly: true,
      parentDeviceId: phone.device.id,
    });
    expect(store.authenticateToken(phone.token)?.scope).toBe('full');
    expect(store.authenticateToken(widget.token)?.scope).toBe('widget');

    store.revokeDevice(phone.device.id);
    expect(store.authenticateToken(phone.token)).toBeNull();
    expect(store.authenticateToken(widget.token)).toBeNull();
    expect(store.isDeviceActive(phone.device.id)).toBe(false);
    expect(store.isDeviceActive(widget.device.id)).toBe(false);
    store.close();
  });
});
