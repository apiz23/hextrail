#!/usr/bin/env node
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  computeSpkiFingerprint,
  encodePairingPayload,
  generateTlsMaterial,
} from '@hextrail/crypto';
import { PushWakeNotifier } from './push-wake.js';
import { DaemonServer } from './server.js';
import { DaemonStore } from './store.js';
import { Supervisor } from './supervisor.js';

export function defaultDbPath(): string {
  return path.join(os.homedir(), '.hextrail', 'agentd.db');
}

export function defaultTlsDir(): string {
  return path.join(os.homedir(), '.hextrail', 'tls');
}

const BOOLEAN_FLAGS = new Set(['help', 'unsafe-bind', 'widget', 'tls']);
const SPKI_FP_RE = /^sha256:[0-9a-f]{64}$/;

interface ParsedArgs {
  positional: string[];
  flags: Map<string, string[]>;
}

function parseArgv(argv: string[]): ParsedArgs {
  const positional: string[] = [];
  const flags = new Map<string, string[]>();

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    if (arg.startsWith('--')) {
      const eqIdx = arg.indexOf('=');
      if (eqIdx !== -1) {
        const key = arg.slice(2, eqIdx);
        const val = arg.slice(eqIdx + 1);
        const arr = flags.get(key) ?? [];
        arr.push(val);
        flags.set(key, arr);
      } else {
        const key = arg.slice(2);
        const next = argv[i + 1];
        if (!BOOLEAN_FLAGS.has(key) && next !== undefined && !next.startsWith('--')) {
          const arr = flags.get(key) ?? [];
          arr.push(next);
          flags.set(key, arr);
          i += 1;
        } else {
          const arr = flags.get(key) ?? [];
          arr.push('true');
          flags.set(key, arr);
        }
      }
    } else {
      positional.push(arg);
    }
  }

  return { positional, flags };
}

function getFlag(flags: Map<string, string[]>, name: string): string | undefined {
  const vals = flags.get(name);
  return vals?.[vals.length - 1];
}

function getListFlag(flags: Map<string, string[]>, name: string): string[] {
  const vals = flags.get(name);
  if (!vals) return [];
  const out: string[] = [];
  for (const val of vals) {
    for (const part of val.split(',')) {
      const trimmed = part.trim();
      if (trimmed) out.push(trimmed);
    }
  }
  return out;
}

function isValidHttpsUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw);
    return parsed.protocol === 'https:' && parsed.hostname.length > 0;
  } catch {
    return false;
  }
}

function hasFlag(flags: Map<string, string[]>, name: string): boolean {
  return flags.has(name);
}

export async function runCli(argv: string[], signal?: AbortSignal): Promise<number> {
  const { positional, flags } = parseArgv(argv);
  const cmd = positional[0];
  const dbPath = getFlag(flags, 'db') ?? defaultDbPath();

  if (!cmd || cmd === 'help' || hasFlag(flags, 'help')) {
    printHelp();
    return 0;
  }

  if (cmd === 'tls') {
    const sub = positional[1];
    if (sub !== 'init') {
      console.error('Usage: agentd tls init [--dir <path>] [--san-dns <list>] [--san-ip <list>]');
      return 1;
    }

    const tlsDir = getFlag(flags, 'dir') ?? defaultTlsDir();
    const hostname = os.hostname() || 'hextrail-agentd';
    const sanDnsFlag = getListFlag(flags, 'san-dns');
    const sanIpFlag = getListFlag(flags, 'san-ip');
    const dnsNames =
      sanDnsFlag.length > 0
        ? sanDnsFlag
        : Array.from(new Set([hostname, `${hostname}.local`, 'localhost']));
    const ipAddresses = sanIpFlag.length > 0 ? sanIpFlag : ['127.0.0.1', '::1'];

    try {
      const material = generateTlsMaterial({
        commonName: hostname,
        dnsNames,
        ipAddresses,
      });

      mkdirSync(tlsDir, { recursive: true });
      const certPath = path.join(tlsDir, 'cert.pem');
      const keyPath = path.join(tlsDir, 'key.pem');
      writeFileSync(certPath, material.certPem, { encoding: 'utf8', mode: 0o644 });
      writeFileSync(keyPath, material.keyPem, { encoding: 'utf8', mode: 0o600 });
      chmodSync(keyPath, 0o600);

      console.log('Generated TLS material:');
      console.log(`  cert:   ${certPath}`);
      console.log(`  key:    ${keyPath}`);
      console.log(`  spkiFp: ${material.spkiFp}`);
      return 0;
    } catch (err) {
      console.error(err instanceof Error ? err.message : String(err));
      return 1;
    }
  }

  if (cmd === 'start') {
    const host = getFlag(flags, 'host') ?? '127.0.0.1';
    const portRaw = getFlag(flags, 'port') ?? '8443';
    const port = Number(portRaw);
    if (!Number.isInteger(port) || port < 0 || port > 65535) {
      console.error(`Invalid --port: ${portRaw}`);
      return 1;
    }
    const unsafeBind = hasFlag(flags, 'unsafe-bind');
    const workspaces = flags.get('workspace') ?? [process.cwd()];
    const allowedHosts = getListFlag(flags, 'allowed-host');
    const tlsEnabled =
      hasFlag(flags, 'tls') || hasFlag(flags, 'tls-cert') || hasFlag(flags, 'tls-key');

    let tlsConfig: { certPem: string; keyPem: string } | undefined;
    let spkiFp: string | undefined;
    if (tlsEnabled) {
      const certPath = getFlag(flags, 'tls-cert') ?? path.join(defaultTlsDir(), 'cert.pem');
      const keyPath = getFlag(flags, 'tls-key') ?? path.join(defaultTlsDir(), 'key.pem');
      if (!existsSync(certPath) || !existsSync(keyPath)) {
        console.error(
          `TLS cert/key not found (${certPath}, ${keyPath}). Run "agentd tls init" first.`,
        );
        return 1;
      }
      try {
        const certPem = readFileSync(certPath, 'utf8');
        const keyPem = readFileSync(keyPath, 'utf8');
        spkiFp = computeSpkiFingerprint(certPem);
        tlsConfig = { certPem, keyPem };
      } catch (err) {
        console.error(
          `Failed to load TLS material: ${err instanceof Error ? err.message : String(err)}`,
        );
        return 1;
      }
    }

    const rawPushUrlFlag = getFlag(flags, 'push-url');
    const rawPushTokenFlag = getFlag(flags, 'push-token');
    const pushUrl =
      rawPushUrlFlag ?? (process.env['HEXTRAIL_PUSH_WORKER_URL']?.trim() || undefined);
    const pushToken =
      rawPushTokenFlag ?? (process.env['HEXTRAIL_PUSH_WORKER_TOKEN']?.trim() || undefined);

    let pushWake: PushWakeNotifier | undefined;
    if (pushUrl !== undefined) {
      if (!pushToken) {
        console.error(
          'Push wake requires --push-token or HEXTRAIL_PUSH_WORKER_TOKEN when --push-url / HEXTRAIL_PUSH_WORKER_URL is set.',
        );
        return 1;
      }
      try {
        pushWake = new PushWakeNotifier({ url: pushUrl, token: pushToken });
      } catch (err) {
        console.error(err instanceof Error ? err.message : 'Invalid push wake configuration');
        return 1;
      }
    }

    const store = new DaemonStore(dbPath);
    const supervisor = new Supervisor({
      store,
      workspaceRoots: workspaces.map((w) => path.resolve(w)),
    });

    let server: DaemonServer;
    try {
      server = new DaemonServer({
        store,
        supervisor,
        host,
        port,
        unsafeBind,
        ...(tlsConfig ? { tls: tlsConfig } : {}),
        ...(allowedHosts.length > 0 ? { allowedHosts } : {}),
        ...(pushWake ? { pushWake } : {}),
      });
    } catch (err) {
      console.error(err instanceof Error ? err.message : String(err));
      store.close();
      return 1;
    }

    const bound = await server.start();
    const scheme = bound.tls ? 'https' : 'http';
    const fpInfo = spkiFp ? `, spkiFp: ${spkiFp}` : '';
    console.log(
      `agentd listening on ${scheme}://${bound.host}:${bound.port} (db: ${dbPath}, workspaces: ${workspaces.join(', ')}${fpInfo})`,
    );

    await new Promise<void>((resolve) => {
      let stopped = false;
      const shutdown = async () => {
        if (stopped) return;
        stopped = true;
        process.off('SIGINT', onSignal);
        process.off('SIGTERM', onSignal);
        signal?.removeEventListener('abort', onAbort);
        supervisor.stopAll();
        await server.stop();
        store.close();
        resolve();
      };
      const onSignal = () => {
        void shutdown();
      };
      const onAbort = () => {
        void shutdown();
      };
      process.once('SIGINT', onSignal);
      process.once('SIGTERM', onSignal);
      if (signal) {
        if (signal.aborted) {
          void shutdown();
        } else {
          signal.addEventListener('abort', onAbort, { once: true });
        }
      }
    });
    return 0;
  }

  if (cmd === 'pair') {
    const sub = positional[1];
    const store = new DaemonStore(dbPath);
    try {
      if (sub === 'pending') {
        const sessions = store.listPendingPairingSessions();
        if (sessions.length === 0) {
          console.log('No pending pairing sessions.');
          return 0;
        }
        for (const s of sessions) {
          console.log(
            `${s.id}\tSAS=${s.sas_code}\t${s.device_name}\texpires=${new Date(s.expires_at).toISOString()}`,
          );
        }
        return 0;
      }

      if (sub === 'approve') {
        const pairingId = positional[2];
        if (!pairingId) {
          console.error('Usage: agentd pair approve <pairingId> [--db <path>]');
          return 1;
        }
        const res = store.approvePairingSession(pairingId);
        if (!res.ok) {
          console.error(res.message);
          return 1;
        }
        console.log(
          `Approved pairing session ${res.session.id} (${res.session.device_name}, SAS=${res.session.sas_code})`,
        );
        return 0;
      }

      if (sub === 'reject') {
        const pairingId = positional[2];
        if (!pairingId) {
          console.error('Usage: agentd pair reject <pairingId> [--db <path>]');
          return 1;
        }
        const res = store.rejectPairingSession(pairingId);
        if (!res.ok) {
          console.error(res.message);
          return 1;
        }
        console.log(`Rejected pairing session ${res.session.id} (${res.session.device_name})`);
        return 0;
      }

      if (sub !== undefined) {
        console.error(
          'Usage: agentd pair [pending | approve <pairingId> | reject <pairingId>] [--db <path>]',
        );
        return 1;
      }

      const certFlag = getFlag(flags, 'cert');
      const fpFlag = getFlag(flags, 'fp');
      if (certFlag && fpFlag) {
        console.error('Specify either --cert or --fp, not both.');
        return 1;
      }

      let spkiFp: string;
      if (fpFlag) {
        if (!SPKI_FP_RE.test(fpFlag)) {
          console.error(`Invalid --fp fingerprint (expected sha256:<64 hex>): ${fpFlag}`);
          return 1;
        }
        spkiFp = fpFlag;
      } else {
        const certPath = certFlag ?? path.join(defaultTlsDir(), 'cert.pem');
        if (!existsSync(certPath)) {
          console.error(
            `TLS certificate not found at ${certPath}. Run "agentd tls init" or pass --cert / --fp.`,
          );
          return 1;
        }
        try {
          spkiFp = computeSpkiFingerprint(readFileSync(certPath, 'utf8'));
        } catch (err) {
          console.error(
            `Failed to read certificate ${certPath}: ${err instanceof Error ? err.message : String(err)}`,
          );
          return 1;
        }
      }

      const ttlRaw = getFlag(flags, 'ttl') ?? '60';
      const ttlSec = Number(ttlRaw);
      if (!Number.isFinite(ttlSec) || ttlSec <= 0) {
        console.error(`Invalid --ttl (seconds): ${ttlRaw}`);
        return 1;
      }

      const tsUrl = getFlag(flags, 'url') ?? 'https://127.0.0.1:8443';
      if (!isValidHttpsUrl(tsUrl)) {
        console.error(`Invalid --url (must be https://): ${tsUrl}`);
        return 1;
      }

      const lanUrl = getFlag(flags, 'lan');
      if (lanUrl !== undefined && !isValidHttpsUrl(lanUrl)) {
        console.error(`Invalid --lan (must be https://): ${lanUrl}`);
        return 1;
      }

      const { pairToken, expiresAt } = store.createPairingToken({
        ttlMs: Math.round(ttlSec * 1000),
      });
      const qrPayload = encodePairingPayload({
        tsUrl,
        ...(lanUrl !== undefined ? { lanUrl } : {}),
        spkiFp,
        pairToken,
      });

      console.log(`QR Payload: ${qrPayload}`);
      console.log(`spkiFp:     ${spkiFp}`);
      console.log(`expiresAt:  ${new Date(expiresAt).toISOString()}`);
      return 0;
    } finally {
      store.close();
    }
  }

  if (cmd === 'devices') {
    const sub = positional[1];
    const store = new DaemonStore(dbPath);
    try {
      if (sub === 'add') {
        const name = positional[2];
        if (!name) {
          console.error('Usage: agentd devices add <name> [--widget] [--db <path>]');
          return 1;
        }
        const widgetOnly = hasFlag(flags, 'widget');
        const { device, token, tokenType } = store.addDevice({ name, widgetOnly });
        console.log(`Device created:`);
        console.log(`  id:    ${device.id}`);
        console.log(`  name:  ${device.name}`);
        console.log(`  scope: ${tokenType === 'widget' ? 'status:read (widget)' : 'full'}`);
        console.log(`  token: ${token}`);
        console.log('Save this token now — it will not be shown again.');
        return 0;
      }

      if (sub === 'list') {
        const devices = store.listDevices();
        if (devices.length === 0) {
          console.log('No devices paired.');
          return 0;
        }
        for (const d of devices) {
          const seen = d.last_seen_at ? new Date(d.last_seen_at).toISOString() : 'never';
          console.log(`${d.id}\t${d.status}\t${d.name}\tlast_seen=${seen}`);
        }
        return 0;
      }

      if (sub === 'revoke') {
        const id = positional[2];
        if (!id) {
          console.error('Usage: agentd devices revoke <id> [--db <path>]');
          return 1;
        }
        const revoked = store.revokeDevice(id);
        if (!revoked) {
          console.error(`Device not found: ${id}`);
          return 1;
        }
        console.log(`Revoked device ${revoked.id} (${revoked.name})`);
        return 0;
      }

      console.error('Usage: agentd devices <add|list|revoke> ...');
      return 1;
    } finally {
      store.close();
    }
  }

  if (cmd === 'threads') {
    const sub = positional[1];
    if (sub !== 'list') {
      console.error('Usage: agentd threads list [--db <path>]');
      return 1;
    }
    const store = new DaemonStore(dbPath);
    try {
      const threads = store.listThreads();
      if (threads.length === 0) {
        console.log('No threads.');
        return 0;
      }
      for (const t of threads) {
        console.log(`${t.id}\t${t.status}\t${t.provider}\tseq=${t.last_seq}\t${t.title}`);
      }
      return 0;
    } finally {
      store.close();
    }
  }

  console.error(`Unknown command: ${cmd}`);
  printHelp();
  return 1;
}

function printHelp(): void {
  console.log(`agentd — Hextrail local coding agent monitor daemon

Usage:
  agentd tls init [--dir <path>] [--san-dns <list>] [--san-ip <list>]
  agentd start [--db <path>] [--host <ip>] [--port <n>] [--workspace <dir>] [--unsafe-bind] [--tls] [--tls-cert <path>] [--tls-key <path>] [--allowed-host <list>] [--push-url <url>] [--push-token <token>]
  agentd pair [--db <path>] [--url <https://...>] [--lan <https://...>] [--ttl <seconds>] [--cert <path> | --fp <sha256:...>]
  agentd pair pending [--db <path>]
  agentd pair approve <pairingId> [--db <path>]
  agentd pair reject <pairingId> [--db <path>]
  agentd devices add <name> [--widget] [--db <path>]
  agentd devices list [--db <path>]
  agentd devices revoke <id> [--db <path>]
  agentd threads list [--db <path>]

Environment variables:
  HEXTRAIL_PUSH_WORKER_URL    Optional content-free push wake worker URL (https://)
  HEXTRAIL_PUSH_WORKER_TOKEN  Bearer token for push wake worker (recommended over --push-token)`);
}

const isMain =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isMain) {
  runCli(process.argv.slice(2))
    .then((code) => {
      process.exitCode = code;
    })
    .catch((err) => {
      console.error(err);
      process.exitCode = 1;
    });
}
