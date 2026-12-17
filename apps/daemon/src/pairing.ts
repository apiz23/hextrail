import { timingSafeEqual, type JsonWebKey } from 'node:crypto';
import {
  buildPairingQrUrl,
  generatePairToken,
  generateSasCode,
  hashPairToken,
  normalizePublicJwk,
} from '@hextrail/crypto';
import { ERROR_CODES, type ErrorCode } from '@hextrail/protocol';
import { generateId, type DaemonStore } from './store.js';

export const DEFAULT_PAIRING_TTL_MS = 60_000;
const RATE_LIMIT_MAX_FAILURES = 5;
const RATE_LIMIT_WINDOW_MS = 5 * 60 * 1000;

export interface PairingManagerOptions {
  store: DaemonStore;
  pairingTtlMs?: number;
  now?: () => number;
}

export interface PendingPairingView {
  requestId: string;
  deviceName: string;
  sasCode: string;
  createdAt: number;
  expiresAt: number;
}

interface ApprovedTokens {
  deviceId: string;
  bearerToken: string;
  widgetToken: string;
  hostName: string;
}

interface PairingRequestRecord {
  requestId: string;
  tokenHash: string;
  deviceName: string;
  devicePubKey: JsonWebKey;
  sasCode: string;
  createdAt: number;
  expiresAt: number;
  status: 'pending' | 'approved' | 'rejected' | 'expired';
  approvedTokens: ApprovedTokens | null;
}

export interface PairingHttpResult {
  status: number;
  body: unknown;
  revokedDeviceIds?: string[];
}

export class PairingManager {
  private readonly store: DaemonStore;
  private readonly pairingTtlMs: number;
  private readonly now: () => number;
  private readonly requests = new Map<string, PairingRequestRecord>();
  private readonly failuresByIp = new Map<string, number[]>();

  constructor(options: PairingManagerOptions) {
    this.store = options.store;
    this.pairingTtlMs = options.pairingTtlMs ?? DEFAULT_PAIRING_TTL_MS;
    this.now = options.now ?? Date.now;
  }

  startPairing(input: {
    tailscaleUrl?: unknown;
    lanUrl?: unknown;
    spkiFingerprint: string;
    defaultUrl: string;
  }): PairingHttpResult {
    if (input.tailscaleUrl !== undefined && typeof input.tailscaleUrl !== 'string') {
      return errorResult(400, ERROR_CODES.BAD_REQUEST, 'tailscaleUrl must be a string');
    }
    if (input.lanUrl !== undefined && typeof input.lanUrl !== 'string') {
      return errorResult(400, ERROR_CODES.BAD_REQUEST, 'lanUrl must be a string');
    }

    const tailscaleUrl =
      typeof input.tailscaleUrl === 'string' && input.tailscaleUrl.trim().length > 0
        ? input.tailscaleUrl.trim()
        : input.defaultUrl;
    const lanUrl =
      typeof input.lanUrl === 'string' && input.lanUrl.trim().length > 0
        ? input.lanUrl.trim()
        : undefined;

    const { token: pairToken, tokenHash } = generatePairToken();
    const sasCode = generateSasCode();
    const expiresAt = this.now() + this.pairingTtlMs;
    const pairingId = generateId('pair');

    let qrUrl: string;
    try {
      qrUrl = buildPairingQrUrl({
        tailscaleUrl,
        lanUrl,
        spkiFingerprint: input.spkiFingerprint,
        pairToken,
      });
    } catch (err) {
      return errorResult(
        400,
        ERROR_CODES.BAD_REQUEST,
        err instanceof Error ? err.message : 'Invalid pairing URL',
      );
    }

    this.store.createPairingToken({ tokenHash, sasCode, expiresAt });

    return {
      status: 201,
      body: {
        pairingId,
        qrUrl,
        sasCode,
        expiresAt,
        fingerprint: input.spkiFingerprint,
      },
    };
  }

  exchange(input: { clientIp: string | null | undefined; body: Record<string, unknown> }): PairingHttpResult {
    const now = this.now();
    this.sweepExpired(now);

    const ipKey = normalizeIpKey(input.clientIp);
    if (this.isRateLimited(ipKey, now)) {
      return errorResult(429, ERROR_CODES.RATE_LIMITED, 'Too many pairing attempts');
    }

    const rawName = input.body.deviceName;
    if (typeof rawName !== 'string') {
      this.recordFailure(ipKey, now);
      return errorResult(400, ERROR_CODES.BAD_REQUEST, 'deviceName is required');
    }
    const deviceName = rawName.trim();
    if (deviceName.length < 1 || deviceName.length > 64) {
      this.recordFailure(ipKey, now);
      return errorResult(400, ERROR_CODES.BAD_REQUEST, 'deviceName must be 1..64 characters');
    }

    const rawPubKey = input.body.devicePubKey;
    if (!isPlainObject(rawPubKey)) {
      this.recordFailure(ipKey, now);
      return errorResult(400, ERROR_CODES.BAD_REQUEST, 'devicePubKey must be a JWK object');
    }

    let normalizedPubKey: JsonWebKey;
    try {
      normalizedPubKey = normalizePublicJwk(rawPubKey as JsonWebKey);
    } catch {
      this.recordFailure(ipKey, now);
      return errorResult(400, ERROR_CODES.BAD_REQUEST, 'Invalid Ed25519 devicePubKey JWK');
    }

    const rawToken = input.body.pairToken;
    if (typeof rawToken !== 'string' || rawToken.length === 0) {
      this.recordFailure(ipKey, now);
      return errorResult(401, ERROR_CODES.UNAUTHORIZED, 'Invalid or expired pairing token');
    }

    const tokenHash = hashPairToken(rawToken);
    if (!this.store.isPairingTokenValid(tokenHash, now)) {
      this.recordFailure(ipKey, now);
      return errorResult(401, ERROR_CODES.UNAUTHORIZED, 'Invalid or expired pairing token');
    }

    if (this.hasPendingRequest(now)) {
      return errorResult(
        409,
        ERROR_CODES.CONFLICT,
        'Another pairing request is already pending',
      );
    }

    const consumed = this.store.consumePairingToken(tokenHash, now);
    if (!consumed) {
      this.recordFailure(ipKey, now);
      return errorResult(401, ERROR_CODES.UNAUTHORIZED, 'Invalid or expired pairing token');
    }

    const requestId = generateId('preq');
    this.requests.set(requestId, {
      requestId,
      tokenHash,
      deviceName,
      devicePubKey: normalizedPubKey,
      sasCode: consumed.sasCode,
      createdAt: now,
      expiresAt: consumed.expiresAt,
      status: 'pending',
      approvedTokens: null,
    });

    return {
      status: 202,
      body: {
        requestId,
        sasCode: consumed.sasCode,
        expiresAt: consumed.expiresAt,
      },
    };
  }

  pollRequest(requestId: string, pairTokenHeader: string | null): PairingHttpResult {
    const now = this.now();
    this.sweepExpired(now);

    if (!pairTokenHeader) {
      return errorResult(401, ERROR_CODES.UNAUTHORIZED, 'Missing X-Pair-Token header');
    }

    const req = this.requests.get(requestId);
    if (!req) {
      return errorResult(404, ERROR_CODES.NOT_FOUND, 'Pairing request not found');
    }

    const candidateHash = hashPairToken(pairTokenHeader);
    if (!timingSafeEqualHex(candidateHash, req.tokenHash)) {
      return errorResult(401, ERROR_CODES.UNAUTHORIZED, 'Invalid pairing token');
    }

    if (req.status === 'pending') {
      return { status: 202, body: { status: 'pending' } };
    }
    if (req.status === 'rejected') {
      return { status: 403, body: { status: 'rejected' } };
    }
    if (req.status === 'expired') {
      return { status: 408, body: { status: 'expired' } };
    }

    if (!req.approvedTokens) {
      return errorResult(409, ERROR_CODES.CONFLICT, 'Pairing tokens already claimed');
    }

    const tokens = req.approvedTokens;
    req.approvedTokens = null;

    return {
      status: 200,
      body: {
        status: 'approved',
        deviceId: tokens.deviceId,
        bearerToken: tokens.bearerToken,
        widgetToken: tokens.widgetToken,
        hostName: tokens.hostName,
      },
    };
  }

  listPending(): PendingPairingView[] {
    const now = this.now();
    this.sweepExpired(now);
    const out: PendingPairingView[] = [];
    for (const req of this.requests.values()) {
      if (req.status === 'pending') {
        out.push({
          requestId: req.requestId,
          deviceName: req.deviceName,
          sasCode: req.sasCode,
          createdAt: req.createdAt,
          expiresAt: req.expiresAt,
        });
      }
    }
    return out;
  }

  confirmPairing(input: {
    requestId: unknown;
    approve: unknown;
    hostName: string;
  }): PairingHttpResult {
    if (typeof input.requestId !== 'string' || input.requestId.trim().length === 0) {
      return errorResult(400, ERROR_CODES.BAD_REQUEST, 'requestId is required');
    }
    if (typeof input.approve !== 'boolean') {
      return errorResult(400, ERROR_CODES.BAD_REQUEST, 'approve must be a boolean');
    }

    const now = this.now();
    this.sweepExpired(now);

    const req = this.requests.get(input.requestId);
    if (!req) {
      return errorResult(404, ERROR_CODES.NOT_FOUND, 'Pairing request not found');
    }

    if (req.status === 'expired') {
      return errorResult(408, ERROR_CODES.APPROVAL_EXPIRED, 'Pairing request expired');
    }

    if (req.status !== 'pending') {
      return errorResult(409, ERROR_CODES.CONFLICT, 'Pairing request already resolved');
    }

    if (!input.approve) {
      req.status = 'rejected';
      return {
        status: 200,
        body: { resolved: true, status: 'rejected' },
      };
    }

    const { revokedIds, added, widgetCompanion } = this.store.transaction(() => {
      const revokedIds = this.store.revokeAllActiveDevices(undefined, now);
      const added = this.store.addDevice({
        name: req.deviceName,
        publicKeyJwk: JSON.stringify(req.devicePubKey),
        pairedAt: now,
      });
      // Native home-screen widgets are bearer-only. Give them a keyless,
      // widget-scoped companion row so the keyed phone device keeps strict DPoP.
      const widgetCompanion = this.store.addDevice({
        name: `${req.deviceName.slice(0, 57)} (widget)`,
        widgetOnly: true,
        pairedAt: now,
        parentDeviceId: added.device.id,
      });
      return { revokedIds, added, widgetCompanion };
    });

    req.status = 'approved';
    req.approvedTokens = {
      deviceId: added.device.id,
      bearerToken: added.token,
      widgetToken: widgetCompanion.token,
      hostName: input.hostName,
    };

    return {
      status: 200,
      body: { resolved: true, status: 'approved' },
      revokedDeviceIds: revokedIds,
    };
  }

  private sweepExpired(now: number): void {
    for (const req of this.requests.values()) {
      if (req.status === 'pending' && now >= req.expiresAt) {
        req.status = 'expired';
      }
    }
  }

  private hasPendingRequest(now: number): boolean {
    for (const req of this.requests.values()) {
      if (req.status === 'pending' && now < req.expiresAt) {
        return true;
      }
    }
    return false;
  }

  private isRateLimited(ipKey: string, now: number): boolean {
    const timestamps = this.pruneFailures(ipKey, now);
    return timestamps.length >= RATE_LIMIT_MAX_FAILURES;
  }

  private recordFailure(ipKey: string, now: number): void {
    const timestamps = this.pruneFailures(ipKey, now);
    timestamps.push(now);
    this.failuresByIp.set(ipKey, timestamps);
  }

  private pruneFailures(ipKey: string, now: number): number[] {
    const cutoff = now - RATE_LIMIT_WINDOW_MS;
    const existing = this.failuresByIp.get(ipKey);
    if (!existing) return [];
    const recent = existing.filter((ts) => ts > cutoff);
    if (recent.length === 0) {
      this.failuresByIp.delete(ipKey);
    } else if (recent.length !== existing.length) {
      this.failuresByIp.set(ipKey, recent);
    }
    return recent;
  }
}

function errorResult(status: number, error: ErrorCode, message: string): PairingHttpResult {
  return { status, body: { error, message } };
}

function normalizeIpKey(ip: string | null | undefined): string {
  if (!ip) return 'unknown';
  const lower = ip.trim().toLowerCase();
  return lower.startsWith('::ffff:') ? lower.slice('::ffff:'.length) : lower;
}

function timingSafeEqualHex(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  return bufA.length === bufB.length && timingSafeEqual(bufA, bufB);
}

function isPlainObject(val: unknown): val is Record<string, unknown> {
  return val !== null && typeof val === 'object' && !Array.isArray(val);
}
