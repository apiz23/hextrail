import { createPrivateKey, X509Certificate } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { isIP } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { computeSpkiFingerprint } from '@hextrail/crypto';
import { generate } from 'selfsigned';

export interface TlsIdentity {
  cert: string;
  key: string;
  spkiFingerprint: string;
}

export interface TlsIdentityOptions {
  hosts?: string[];
}

const DEFAULT_CERT_VALIDITY_MS = 365 * 24 * 60 * 60 * 1000;

export function defaultTlsDir(dbPath?: string): string {
  if (dbPath && dbPath !== ':memory:') {
    return path.join(path.dirname(path.resolve(dbPath)), 'tls');
  }
  return path.join(os.homedir(), '.hextrail', 'tls');
}

/**
 * Loads an existing TLS certificate + private key from `dir`, or generates and
 * persists a new self-signed ECDSA P-256 identity with localhost/loopback/hostname
 * SANs and computes its SHA-256 SPKI pin.
 */
export async function loadOrCreateTlsIdentity(
  dir: string,
  opts?: TlsIdentityOptions,
): Promise<TlsIdentity> {
  const resolvedDir = path.resolve(dir);
  const certPath = path.join(resolvedDir, 'cert.pem');
  const keyPath = path.join(resolvedDir, 'key.pem');

  if (existsSync(certPath) && existsSync(keyPath)) {
    const cert = readFileSync(certPath, 'utf8');
    const key = readFileSync(keyPath, 'utf8');
    // Validate both cert and key parse cleanly before trusting persisted files.
    const spkiFingerprint = computeSpkiFingerprint(cert);
    createPrivateKey(key);
    return { cert, key, spkiFingerprint };
  }

  mkdirSync(resolvedDir, { recursive: true });

  const altNames = buildSubjectAltNames(opts?.hosts);
  const notBeforeDate = new Date();
  const notAfterDate = new Date(notBeforeDate.getTime() + DEFAULT_CERT_VALIDITY_MS);

  const pems = await generate([{ name: 'commonName', value: 'localhost' }], {
    keyType: 'ec',
    curve: 'P-256',
    algorithm: 'sha256',
    notBeforeDate,
    notAfterDate,
    extensions: [
      { name: 'basicConstraints', cA: false, critical: true },
      { name: 'keyUsage', digitalSignature: true, keyEncipherment: true, critical: true },
      { name: 'extKeyUsage', serverAuth: true },
      { name: 'subjectAltName', altNames },
    ],
  });

  writeFileSync(keyPath, pems.private, { encoding: 'utf8', mode: 0o600 });
  writeFileSync(certPath, pems.cert, { encoding: 'utf8', mode: 0o644 });

  return {
    cert: pems.cert,
    key: pems.private,
    spkiFingerprint: computeSpkiFingerprint(pems.cert),
  };
}

/**
 * Loads an operator-supplied PEM certificate + private key (for example from
 * `tailscale cert`). Unlike `loadOrCreateTlsIdentity`, never generates or writes.
 */
export function loadTlsIdentityFromFiles(certPath: string, keyPath: string): TlsIdentity {
  const cert = readPem(certPath, 'certificate');
  const key = readPem(keyPath, 'private key');
  const spkiFingerprint = computeSpkiFingerprint(cert);

  let matches: boolean;
  try {
    matches = new X509Certificate(cert).checkPrivateKey(createPrivateKey(key));
  } catch {
    throw new Error(`Invalid TLS private key at ${keyPath}`);
  }
  if (!matches) {
    throw new Error(`TLS private key ${keyPath} does not match certificate ${certPath}`);
  }
  return { cert, key, spkiFingerprint };
}

function readPem(filePath: string, label: string): string {
  try {
    return readFileSync(path.resolve(filePath), 'utf8');
  } catch {
    throw new Error(`Unable to read TLS ${label} at ${filePath}`);
  }
}

function buildSubjectAltNames(extraHosts?: string[]) {
  const rawHosts = ['localhost', '127.0.0.1', '::1', os.hostname(), ...(extraHosts ?? [])];
  const seen = new Set<string>();
  const altNames: Array<{ type: 2; value: string } | { type: 7; ip: string }> = [];

  for (const raw of rawHosts) {
    const normalized = raw.trim().replace(/^\[|\]$/g, '');
    if (!normalized || normalized === '0.0.0.0' || normalized === '::') continue;
    const dedupKey = normalized.toLowerCase();
    if (seen.has(dedupKey)) continue;
    seen.add(dedupKey);

    if (isIP(normalized) !== 0) {
      altNames.push({ type: 7, ip: normalized });
    } else {
      altNames.push({ type: 2, value: normalized });
    }
  }

  return altNames;
}
