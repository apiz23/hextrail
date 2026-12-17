import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import type {
  ApprovalRow,
  DeviceRow,
  EventKind,
  EventRow,
  Provider,
  RiskLevel,
  ThreadRow,
  ThreadStatus,
} from '@hextrail/protocol';
import { redactSecrets } from './redact.js';

/**
 * Generates an identifier.
 *
 * Phase 1 deviation documented per `docs/agent-monitor-phase1-contract.md`:
 * uses `crypto.randomUUID()` (UUIDv4) instead of UUIDv7.
 */
export function generateId(prefix?: string): string {
  const id = randomUUID();
  return prefix ? `${prefix}_${id}` : id;
}

export function sha256Hex(input: string): string {
  return createHash('sha256').update(input, 'utf8').digest('hex');
}

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS threads (
  id                  TEXT PRIMARY KEY,
  title               TEXT NOT NULL,
  provider            TEXT NOT NULL,
  provider_session_id TEXT,
  cwd                 TEXT NOT NULL,
  model               TEXT,
  status              TEXT NOT NULL,
  last_seq            INTEGER NOT NULL DEFAULT 0,
  last_preview        TEXT NOT NULL DEFAULT '',
  active_pid          INTEGER,
  last_activity_at    INTEGER NOT NULL,
  created_at          INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_threads_status_activity ON threads(status, last_activity_at DESC);

CREATE TABLE IF NOT EXISTS events (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  thread_id    TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
  seq          INTEGER NOT NULL,
  kind         TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  created_at   INTEGER NOT NULL,
  UNIQUE(thread_id, seq)
);
CREATE INDEX IF NOT EXISTS idx_events_thread_seq ON events(thread_id, seq);
CREATE INDEX IF NOT EXISTS idx_events_created_at ON events(created_at);

CREATE TABLE IF NOT EXISTS approvals (
  id                    TEXT PRIMARY KEY,
  thread_id             TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
  tool_name             TEXT NOT NULL,
  input_json            TEXT NOT NULL,
  action_hash           TEXT NOT NULL,
  risk_level            TEXT NOT NULL,
  status                TEXT NOT NULL,
  resolved_by_device_id TEXT REFERENCES devices(id),
  decision_note         TEXT,
  created_at            INTEGER NOT NULL,
  resolved_at           INTEGER
);
CREATE INDEX IF NOT EXISTS idx_approvals_pending ON approvals(created_at DESC) WHERE status = 'pending';

CREATE TABLE IF NOT EXISTS devices (
  id                TEXT PRIMARY KEY,
  name              TEXT NOT NULL,
  token_hash        TEXT NOT NULL UNIQUE,
  widget_token_hash TEXT NOT NULL UNIQUE,
  public_key_jwk    TEXT NOT NULL,
  status            TEXT NOT NULL,
  last_seen_at      INTEGER,
  last_ip           TEXT,
  paired_at         INTEGER NOT NULL,
  revoked_at        INTEGER,
  parent_device_id  TEXT REFERENCES devices(id) ON DELETE SET NULL
);

CREATE TABLE IF NOT EXISTS pairing_tokens (
  token_hash  TEXT PRIMARY KEY,
  sas_code    TEXT NOT NULL,
  expires_at  INTEGER NOT NULL,
  consumed_at INTEGER
);
`;

export interface CreateThreadInput {
  id?: string;
  title: string;
  provider: Provider;
  cwd: string;
  model?: string | null;
  providerSessionId?: string | null;
  status?: ThreadStatus;
  createdAt?: number;
}

export interface StatsEventRow {
  id: number;
  thread_id: string;
  kind: EventKind;
  payload_json: string;
  created_at: number;
  provider: Provider;
  model: string | null;
}

export interface CreateApprovalInput {
  id?: string;
  threadId: string;
  toolName: string;
  inputJson: string;
  actionHash: string;
  riskLevel: RiskLevel;
  createdAt?: number;
}

export type ResolveApprovalResult =
  | { ok: true; approval: ApprovalRow }
  | {
      ok: false;
      code: 'not_found' | 'approval_expired' | 'policy_denied';
      message: string;
    };

export interface AddDeviceResult {
  device: DeviceRow;
  token: string;
  widgetToken: string;
  tokenType: 'full' | 'widget';
}

export interface PairingTokenData {
  sasCode: string;
  expiresAt: number;
}

export interface AuthDeviceResult {
  device: DeviceRow;
  scope: 'full' | 'widget';
}

export class DaemonStore {
  private readonly db: DatabaseSync;
  private txDepth = 0;
  private closed = false;

  get isOpen(): boolean {
    return !this.closed;
  }

  constructor(dbPath: string) {
    if (dbPath !== ':memory:') {
      mkdirSync(path.dirname(path.resolve(dbPath)), { recursive: true });
    }
    this.db = new DatabaseSync(dbPath);
    this.db.exec('PRAGMA journal_mode = WAL;');
    this.db.exec('PRAGMA foreign_keys = ON;');
    this.db.exec('PRAGMA busy_timeout = 5000;');
    this.migrate();
  }

  private migrate(): void {
    this.transaction(() => {
      this.db.exec(SCHEMA_SQL);
      const deviceColumns = this.db.prepare('PRAGMA table_info(devices)').all() as Array<{
        name: string;
      }>;
      if (!deviceColumns.some((col) => col.name === 'parent_device_id')) {
        this.db.exec('ALTER TABLE devices ADD COLUMN parent_device_id TEXT');
      }
      const row = this.db.prepare('PRAGMA user_version').get() as { user_version: number } | undefined;
      if ((row?.user_version ?? 0) < 1) {
        this.db.exec('PRAGMA user_version = 1;');
      }
    });
  }

  getJournalMode(): string {
    const row = this.db.prepare('PRAGMA journal_mode').get() as { journal_mode: string } | undefined;
    return row?.journal_mode ?? '';
  }

  /**
   * Executes `fn` inside a SQLite transaction (BEGIN IMMEDIATE at top level,
   * SAVEPOINT if nested). Rolls back cleanly on error.
   */
  transaction<T>(fn: () => T): T {
    if (this.txDepth === 0) {
      this.db.exec('BEGIN IMMEDIATE');
    } else {
      this.db.exec(`SAVEPOINT sp_${this.txDepth}`);
    }
    this.txDepth += 1;
    try {
      const result = fn();
      this.txDepth -= 1;
      if (this.txDepth === 0) {
        this.db.exec('COMMIT');
      } else {
        this.db.exec(`RELEASE SAVEPOINT sp_${this.txDepth}`);
      }
      return result;
    } catch (err) {
      this.txDepth -= 1;
      try {
        if (this.txDepth === 0) {
          this.db.exec('ROLLBACK');
        } else {
          this.db.exec(`ROLLBACK TO SAVEPOINT sp_${this.txDepth}`);
          this.db.exec(`RELEASE SAVEPOINT sp_${this.txDepth}`);
        }
      } catch {
        // ignore secondary rollback errors
      }
      throw err;
    }
  }

  insertThread(input: CreateThreadInput): ThreadRow {
    const now = input.createdAt ?? Date.now();
    const row: ThreadRow = {
      id: input.id ?? generateId('thr'),
      title: input.title,
      provider: input.provider,
      provider_session_id: input.providerSessionId ?? null,
      cwd: input.cwd,
      model: input.model ?? null,
      status: input.status ?? 'idle',
      last_seq: 0,
      last_preview: '',
      active_pid: null,
      last_activity_at: now,
      created_at: now,
    };

    this.db
      .prepare(
        `INSERT INTO threads (
          id, title, provider, provider_session_id, cwd, model, status,
          last_seq, last_preview, active_pid, last_activity_at, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        row.id,
        row.title,
        row.provider,
        row.provider_session_id,
        row.cwd,
        row.model,
        row.status,
        row.last_seq,
        row.last_preview,
        row.active_pid,
        row.last_activity_at,
        row.created_at,
      );

    return row;
  }

  getThread(id: string): ThreadRow | undefined {
    const row = this.db.prepare('SELECT * FROM threads WHERE id = ?').get(id);
    return row as ThreadRow | undefined;
  }

  listThreads(filter?: { status?: ThreadStatus; limit?: number }): ThreadRow[] {
    const clauses: string[] = [];
    const params: SQLInputValue[] = [];
    if (filter?.status) {
      clauses.push('status = ?');
      params.push(filter.status);
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const limitClause = filter?.limit ? 'LIMIT ?' : '';
    if (filter?.limit) {
      params.push(filter.limit);
    }
    const sql = `SELECT * FROM threads ${where} ORDER BY last_activity_at DESC, created_at DESC ${limitClause}`;
    return this.db.prepare(sql).all(...params) as unknown as ThreadRow[];
  }

  updateThreadStatus(
    id: string,
    status: ThreadStatus,
    opts?: { activePid?: number | null; lastActivityAt?: number },
  ): ThreadRow | undefined {
    return this.transaction(() => {
      const existing = this.getThread(id);
      if (!existing) return undefined;
      const now = opts?.lastActivityAt ?? Date.now();
      const activePid = opts && 'activePid' in opts ? (opts.activePid ?? null) : existing.active_pid;
      this.db
        .prepare('UPDATE threads SET status = ?, active_pid = ?, last_activity_at = ? WHERE id = ?')
        .run(status, activePid, now, id);
      return this.getThread(id);
    });
  }

  updateThreadPid(id: string, pid: number | null): void {
    this.db.prepare('UPDATE threads SET active_pid = ? WHERE id = ?').run(pid, id);
  }

  updateThreadProviderSessionId(id: string, providerSessionId: string): void {
    this.db
      .prepare('UPDATE threads SET provider_session_id = ? WHERE id = ?')
      .run(providerSessionId, id);
  }

  /**
   * Appends an event, assigns the next per-thread `seq` and global `id`,
   * and updates `threads.last_seq`, `last_activity_at`, and `last_preview`
   * atomically in a single SQLite transaction.
   */
  appendEvent(
    threadId: string,
    kind: EventKind,
    data: Record<string, unknown>,
    createdAt?: number,
  ): { event: EventRow; thread: ThreadRow } {
    return this.transaction(() => {
      const thread = this.getThread(threadId);
      if (!thread) {
        throw new Error(`Thread not found: ${threadId}`);
      }

      const nextSeq = thread.last_seq + 1;
      const ts = createdAt ?? Date.now();
      const payloadJson = JSON.stringify(data);

      const info = this.db
        .prepare(
          'INSERT INTO events (thread_id, seq, kind, payload_json, created_at) VALUES (?, ?, ?, ?, ?)',
        )
        .run(threadId, nextSeq, kind, payloadJson, ts);

      const globalId = Number(info.lastInsertRowid);
      const preview = derivePreview(kind, data) ?? thread.last_preview;

      this.db
        .prepare('UPDATE threads SET last_seq = ?, last_activity_at = ?, last_preview = ? WHERE id = ?')
        .run(nextSeq, ts, preview, threadId);

      const event: EventRow = {
        id: globalId,
        thread_id: threadId,
        seq: nextSeq,
        kind,
        payload_json: payloadJson,
        created_at: ts,
      };

      const updatedThread: ThreadRow = {
        ...thread,
        last_seq: nextSeq,
        last_activity_at: ts,
        last_preview: preview,
      };

      return { event, thread: updatedThread };
    });
  }

  /**
   * Replays events with `id > globalCursor` and `seq > cursors[threadId]`,
   * ordered by ascending global `id`.
   */
  replayEvents(opts: {
    globalCursor?: number;
    cursors?: Record<string, number>;
    limit?: number;
  }): EventRow[] {
    const globalCursor = opts.globalCursor ?? 0;
    const cursors = opts.cursors ?? {};
    const rows = this.db
      .prepare('SELECT * FROM events WHERE id > ? ORDER BY id ASC')
      .all(globalCursor) as unknown as EventRow[];

    const filtered: EventRow[] = [];
    for (const row of rows) {
      const threadCursor = cursors[row.thread_id] ?? 0;
      if (row.seq > threadCursor) {
        filtered.push(row);
        if (opts.limit && filtered.length >= opts.limit) {
          break;
        }
      }
    }
    return filtered;
  }

  getEventsForThread(threadId: string, afterSeq = 0): EventRow[] {
    return this.db
      .prepare('SELECT * FROM events WHERE thread_id = ? AND seq > ? ORDER BY seq ASC')
      .all(threadId, afterSeq) as unknown as EventRow[];
  }

  /**
   * Returns events with `created_at >= sinceMs` joined with their thread's
   * `provider` and `model` for read-only stats aggregation (no cwd/title/paths).
   */
  listStatsEvents(sinceMs: number): StatsEventRow[] {
    const cutoff = Number.isFinite(sinceMs) ? Math.max(0, Math.floor(sinceMs)) : 0;
    return this.db
      .prepare(
        `SELECT
           e.id,
           e.thread_id,
           e.kind,
           e.payload_json,
           e.created_at,
           t.provider,
           t.model
         FROM events e
         JOIN threads t ON t.id = e.thread_id
         WHERE e.created_at >= ?
         ORDER BY e.created_at ASC, e.id ASC`,
      )
      .all(cutoff) as unknown as StatsEventRow[];
  }

  insertApproval(input: CreateApprovalInput): ApprovalRow {
    const now = input.createdAt ?? Date.now();
    const row: ApprovalRow = {
      id: input.id ?? generateId('apr'),
      thread_id: input.threadId,
      tool_name: input.toolName,
      input_json: input.inputJson,
      action_hash: input.actionHash,
      risk_level: input.riskLevel,
      status: 'pending',
      resolved_by_device_id: null,
      decision_note: null,
      created_at: now,
      resolved_at: null,
    };

    this.db
      .prepare(
        `INSERT INTO approvals (
          id, thread_id, tool_name, input_json, action_hash, risk_level,
          status, resolved_by_device_id, decision_note, created_at, resolved_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        row.id,
        row.thread_id,
        row.tool_name,
        row.input_json,
        row.action_hash,
        row.risk_level,
        row.status,
        row.resolved_by_device_id,
        row.decision_note,
        row.created_at,
        row.resolved_at,
      );

    return row;
  }

  getApproval(id: string): ApprovalRow | undefined {
    return this.db.prepare('SELECT * FROM approvals WHERE id = ?').get(id) as
      | ApprovalRow
      | undefined;
  }

  pendingApprovals(threadId?: string): ApprovalRow[] {
    if (threadId) {
      return this.db
        .prepare(
          "SELECT * FROM approvals WHERE status = 'pending' AND thread_id = ? ORDER BY created_at DESC",
        )
        .all(threadId) as unknown as ApprovalRow[];
    }
    return this.db
      .prepare("SELECT * FROM approvals WHERE status = 'pending' ORDER BY created_at DESC")
      .all() as unknown as ApprovalRow[];
  }

  resolveApproval(input: {
    approvalId: string;
    actionHash: string;
    decision: 'approve' | 'reject';
    deviceId?: string | null;
    note?: string | null;
    resolvedAt?: number;
  }): ResolveApprovalResult {
    return this.transaction(() => {
      const existing = this.getApproval(input.approvalId);
      if (!existing) {
        return { ok: false, code: 'not_found', message: 'Approval not found' };
      }
      if (existing.status !== 'pending') {
        return {
          ok: false,
          code: 'approval_expired',
          message: `Approval is no longer pending (status: ${existing.status})`,
        };
      }
      if (existing.action_hash !== input.actionHash) {
        return {
          ok: false,
          code: 'policy_denied',
          message: 'Action hash mismatch',
        };
      }

      const nextStatus = input.decision === 'approve' ? 'approved' : 'rejected';
      const now = input.resolvedAt ?? Date.now();
      const info = this.db
        .prepare(
          `UPDATE approvals
           SET status = ?, resolved_by_device_id = ?, decision_note = ?, resolved_at = ?
           WHERE id = ? AND status = 'pending' AND action_hash = ?`,
        )
        .run(
          nextStatus,
          input.deviceId ?? null,
          input.note ?? null,
          now,
          input.approvalId,
          input.actionHash,
        );

      if (info.changes !== 1) {
        return {
          ok: false,
          code: 'approval_expired',
          message: 'Approval could not be resolved',
        };
      }

      const updated = this.getApproval(input.approvalId)!;
      return { ok: true, approval: updated };
    });
  }

  expireApproval(approvalId: string, resolvedAt?: number): ApprovalRow | undefined {
    return this.transaction(() => {
      const now = resolvedAt ?? Date.now();
      const info = this.db
        .prepare(
          `UPDATE approvals
           SET status = 'expired', decision_note = 'timeout', resolved_at = ?
           WHERE id = ? AND status = 'pending'`,
        )
        .run(now, approvalId);
      if (info.changes !== 1) return undefined;
      return this.getApproval(approvalId);
    });
  }

  addDevice(input: {
    name: string;
    widgetOnly?: boolean;
    publicKeyJwk?: string;
    pairedAt?: number;
    parentDeviceId?: string;
  }): AddDeviceResult {
    const now = input.pairedAt ?? Date.now();
    const id = generateId('dev');
    const primarySecret = randomBytes(32).toString('hex');
    const secondarySecret = randomBytes(32).toString('hex');

    const tokenType: 'full' | 'widget' = input.widgetOnly ? 'widget' : 'full';
    const tokenHash = input.widgetOnly ? sha256Hex(secondarySecret) : sha256Hex(primarySecret);
    const widgetTokenHash = input.widgetOnly
      ? sha256Hex(primarySecret)
      : sha256Hex(secondarySecret);

    const device: DeviceRow = {
      id,
      name: input.name,
      token_hash: tokenHash,
      widget_token_hash: widgetTokenHash,
      public_key_jwk: input.publicKeyJwk ?? '{}',
      status: 'active',
      last_seen_at: null,
      last_ip: null,
      paired_at: now,
      revoked_at: null,
    };

    this.db
      .prepare(
        `INSERT INTO devices (
          id, name, token_hash, widget_token_hash, public_key_jwk,
          status, last_seen_at, last_ip, paired_at, revoked_at, parent_device_id
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        device.id,
        device.name,
        device.token_hash,
        device.widget_token_hash,
        device.public_key_jwk,
        device.status,
        device.last_seen_at,
        device.last_ip,
        device.paired_at,
        device.revoked_at,
        input.parentDeviceId ?? null,
      );

    const widgetToken = input.widgetOnly ? primarySecret : secondarySecret;
    return { device, token: primarySecret, widgetToken, tokenType };
  }

  authenticateToken(rawToken: string, clientIp?: string | null): AuthDeviceResult | null {
    if (!rawToken) return null;
    const hash = sha256Hex(rawToken);
    const device = this.db
      .prepare(
        "SELECT * FROM devices WHERE status = 'active' AND (token_hash = ? OR widget_token_hash = ?)",
      )
      .get(hash, hash) as DeviceRow | undefined;

    if (!device) return null;

    const now = Date.now();
    const nextIp = clientIp ?? device.last_ip;
    this.db
      .prepare('UPDATE devices SET last_seen_at = ?, last_ip = ? WHERE id = ?')
      .run(now, nextIp, device.id);

    const scope: 'full' | 'widget' = device.token_hash === hash ? 'full' : 'widget';
    return {
      device: { ...device, last_seen_at: now, last_ip: nextIp },
      scope,
    };
  }

  listDevices(): DeviceRow[] {
    return this.db
      .prepare('SELECT * FROM devices ORDER BY paired_at DESC')
      .all() as unknown as DeviceRow[];
  }

  revokeDevice(id: string, revokedAt?: number): DeviceRow | undefined {
    return this.transaction(() => {
      const existing = this.db.prepare('SELECT * FROM devices WHERE id = ?').get(id) as
        | DeviceRow
        | undefined;
      if (!existing) return undefined;
      if (existing.status === 'revoked') return existing;
      const now = revokedAt ?? Date.now();
      this.db
        .prepare(
          "UPDATE devices SET status = 'revoked', revoked_at = ? WHERE status = 'active' AND (id = ? OR parent_device_id = ?)",
        )
        .run(now, id, id);
      return this.db.prepare('SELECT * FROM devices WHERE id = ?').get(id) as unknown as DeviceRow;
    });
  }

  revokeAllActiveDevices(exceptId?: string, revokedAt?: number): string[] {
    return this.transaction(() => {
      const now = revokedAt ?? Date.now();
      const rows = (
        exceptId
          ? this.db
              .prepare(
                "SELECT id FROM devices WHERE status = 'active' AND id != ? AND (parent_device_id IS NULL OR parent_device_id != ?)",
              )
              .all(exceptId, exceptId)
          : this.db.prepare("SELECT id FROM devices WHERE status = 'active'").all()
      ) as Array<{ id: string }>;

      if (rows.length === 0) return [];

      if (exceptId) {
        this.db
          .prepare(
            "UPDATE devices SET status = 'revoked', revoked_at = ? WHERE status = 'active' AND id != ? AND (parent_device_id IS NULL OR parent_device_id != ?)",
          )
          .run(now, exceptId, exceptId);
      } else {
        this.db
          .prepare("UPDATE devices SET status = 'revoked', revoked_at = ? WHERE status = 'active'")
          .run(now);
      }

      return rows.map((r) => r.id);
    });
  }

  isDeviceActive(id: string): boolean {
    const row = this.db
      .prepare("SELECT 1 FROM devices WHERE id = ? AND status = 'active'")
      .get(id);
    return row !== undefined;
  }

  createPairingToken(input: { tokenHash: string; sasCode: string; expiresAt: number }): void {
    this.db
      .prepare(
        'INSERT INTO pairing_tokens (token_hash, sas_code, expires_at, consumed_at) VALUES (?, ?, ?, NULL)',
      )
      .run(input.tokenHash, input.sasCode, input.expiresAt);
  }

  isPairingTokenValid(tokenHash: string, now: number = Date.now()): boolean {
    const row = this.db
      .prepare(
        'SELECT 1 FROM pairing_tokens WHERE token_hash = ? AND consumed_at IS NULL AND expires_at > ?',
      )
      .get(tokenHash, now);
    return row !== undefined;
  }

  consumePairingToken(tokenHash: string, now: number = Date.now()): PairingTokenData | null {
    return this.transaction(() => {
      const info = this.db
        .prepare(
          'UPDATE pairing_tokens SET consumed_at = ? WHERE token_hash = ? AND consumed_at IS NULL AND expires_at > ?',
        )
        .run(now, tokenHash, now);

      if (info.changes !== 1) return null;

      const row = this.db
        .prepare('SELECT sas_code, expires_at FROM pairing_tokens WHERE token_hash = ?')
        .get(tokenHash) as { sas_code: string; expires_at: number } | undefined;

      if (!row) return null;
      return { sasCode: row.sas_code, expiresAt: row.expires_at };
    });
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.db.close();
  }
}

function derivePreview(kind: EventKind, data: Record<string, unknown>): string | null {
  let raw: unknown;
  if (kind === 'user_prompt' || kind === 'assistant_delta' || kind === 'pty_output') {
    raw = data.text ?? data.delta ?? data.message;
  } else if (kind === 'tool_call') {
    raw = data.tool ?? data.toolName ?? data.name;
  } else if (kind === 'approval_requested') {
    raw = `Approval needed: ${String(data.tool ?? data.toolName ?? 'tool')}`;
  } else if (kind === 'error') {
    raw = data.message ?? data.error;
  }
  if (typeof raw !== 'string' || raw.length === 0) return null;
  const cleaned = redactSecrets(raw).replace(/\s+/g, ' ').trim();
  return cleaned.length > 160 ? `${cleaned.slice(0, 157)}...` : cleaned;
}
