import type { JsonWebKey } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import {
  normalizePublicJwk,
  verifyDpopProof,
  type DpopReplayCache,
} from '@hextrail/crypto';
import type { DeviceRow } from '@hextrail/protocol';

export type DeviceDpopKeyState =
  | { required: false }
  | { required: true; publicJwk: JsonWebKey | null };

export type DpopCheckResult = { ok: true } | { ok: false; reason: string };

/**
 * Legacy devices added via `agentd devices add` store `'{}'` and stay bearer-only.
 * Any non-empty key requires DPoP verification and fails closed if malformed.
 */
export function parseDeviceDpopKey(publicKeyJwk: string): DeviceDpopKeyState {
  const trimmed = publicKeyJwk.trim();
  if (!trimmed || trimmed === '{}') {
    return { required: false };
  }
  try {
    return { required: true, publicJwk: normalizePublicJwk(trimmed) };
  } catch {
    return { required: true, publicJwk: null };
  }
}

export function extractDpopHeader(req: IncomingMessage): string | null {
  const raw = req.headers.dpop;
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export function verifyRequestDpop(opts: {
  req: IncomingMessage;
  device: DeviceRow;
  accessToken: string;
  pathname: string;
  replayCache: DpopReplayCache;
  now?: number;
  maxSkewMs?: number;
}): DpopCheckResult {
  const keyState = parseDeviceDpopKey(opts.device.public_key_jwk);
  if (!keyState.required) {
    return { ok: true };
  }
  if (!keyState.publicJwk) {
    return { ok: false, reason: 'invalid_device_key' };
  }

  const proof = extractDpopHeader(opts.req);
  if (!proof) {
    return { ok: false, reason: 'missing_dpop' };
  }

  const verified = verifyDpopProof({
    proof,
    publicJwk: keyState.publicJwk,
    htm: (opts.req.method ?? 'GET').toUpperCase(),
    htu: opts.pathname,
    accessToken: opts.accessToken,
    now: opts.now,
    maxSkewMs: opts.maxSkewMs,
    replayCache: opts.replayCache,
  });

  if (!verified.ok) {
    return { ok: false, reason: verified.reason };
  }

  return { ok: true };
}
