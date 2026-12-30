import type { IncomingMessage } from 'node:http';
import { isIPv4, isIPv6 } from 'node:net';

export function isLoopbackRemoteAddress(addr: string | undefined | null): boolean {
  if (!addr) return false;
  let normalized = addr.trim().toLowerCase();
  const zoneIdx = normalized.indexOf('%');
  if (zoneIdx !== -1) {
    normalized = normalized.slice(0, zoneIdx);
  }
  if (normalized.startsWith('::ffff:')) {
    normalized = normalized.slice('::ffff:'.length);
  }
  if (normalized === '::1') return true;
  if (isIPv4(normalized) && normalized.startsWith('127.')) return true;
  return false;
}

interface ParsedHostHeader {
  hostname: string;
  port: string | null;
}

function parseHostHeaderValue(raw: string): ParsedHostHeader | null {
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed || /[\s@/\\?#]/.test(trimmed)) return null;

  if (trimmed.startsWith('[')) {
    const match = /^\[([^\]]+)\](?::(\d{1,5}))?$/.exec(trimmed);
    if (!match) return null;
    const hostname = match[1]!;
    const port = match[2] ?? null;
    if (!isIPv6(hostname)) return null;
    if (port !== null && !isValidPort(port)) return null;
    return { hostname, port };
  }

  if (isIPv6(trimmed)) {
    return { hostname: trimmed, port: null };
  }

  const colonCount = (trimmed.match(/:/g) ?? []).length;
  if (colonCount > 1) return null;

  if (colonCount === 1) {
    const idx = trimmed.indexOf(':');
    const hostname = trimmed.slice(0, idx);
    const port = trimmed.slice(idx + 1);
    if (!hostname || !isValidPort(port)) return null;
    return { hostname, port };
  }

  return { hostname: trimmed, port: null };
}

function isValidPort(portStr: string): boolean {
  if (!/^\d+$/.test(portStr)) return false;
  const num = Number(portStr);
  return num >= 1 && num <= 65535;
}

function isWildcardHost(hostname: string): boolean {
  return hostname === '0.0.0.0' || hostname === '::' || hostname === '0:0:0:0:0:0:0:0';
}

/**
 * Validates an operator-supplied allowed host (`host` or `host:port`) and returns
 * its bare hostname, or null when `HostAllowlist` would silently ignore it.
 */
export function parseAllowedHost(raw: string): string | null {
  const parsed = parseHostHeaderValue(raw);
  if (!parsed || isWildcardHost(parsed.hostname)) return null;
  return parsed.hostname;
}

export class HostAllowlist {
  private readonly allowedHostnames = new Set<string>();
  private readonly allowedHostPorts = new Set<string>();

  constructor(bindHost: string, extraAllowedHosts?: string[]) {
    const candidates = ['localhost', '127.0.0.1', '::1', bindHost, ...(extraAllowedHosts ?? [])];
    for (const candidate of candidates) {
      const parsed = parseHostHeaderValue(candidate);
      if (!parsed || isWildcardHost(parsed.hostname)) continue;
      if (parsed.port !== null) {
        this.allowedHostPorts.add(`${parsed.hostname}:${parsed.port}`);
      } else {
        this.allowedHostnames.add(parsed.hostname);
      }
    }
  }

  isAllowed(hostHeader: string | string[] | undefined): boolean {
    if (typeof hostHeader !== 'string') return false;
    const parsed = parseHostHeaderValue(hostHeader);
    if (!parsed || isWildcardHost(parsed.hostname)) return false;

    if (this.allowedHostnames.has(parsed.hostname)) {
      return true;
    }
    if (parsed.port !== null && this.allowedHostPorts.has(`${parsed.hostname}:${parsed.port}`)) {
      return true;
    }
    return false;
  }
}

export type HardeningResult =
  | { ok: true }
  | { ok: false; status: 403; message: string };

export function checkRequestHardening(
  req: IncomingMessage,
  hostAllowlist: HostAllowlist,
): HardeningResult {
  if (req.headers.origin !== undefined) {
    return { ok: false, status: 403, message: 'Origin header is not allowed' };
  }
  if (!hostAllowlist.isAllowed(req.headers.host)) {
    return { ok: false, status: 403, message: 'Host header is not allowed' };
  }
  return { ok: true };
}
