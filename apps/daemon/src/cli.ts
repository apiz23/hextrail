#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { request as httpsRequest } from 'node:https';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline/promises';
import { checkServerIdentity } from 'node:tls';
import { pathToFileURL } from 'node:url';
import { computeSpkiFingerprint, verifySpkiFingerprint } from '@hextrail/crypto';
import qrcode from 'qrcode-terminal';
import { DashboardUsageSource, defaultDashboardDbPath } from './dashboard-usage.js';
import { parseAllowedHost } from './hardening.js';
import { PushWakeNotifier } from './push-wake.js';
import { DaemonServer, isLoopbackHost, type DaemonTlsOptions } from './server.js';
import { DaemonStore } from './store.js';
import { Supervisor } from './supervisor.js';
import { defaultTlsDir, loadTlsIdentityFromFiles } from './tls.js';

export function defaultDbPath(): string {
  return path.join(os.homedir(), '.hextrail', 'agentd.db');
}

const BOOLEAN_FLAGS = new Set(['help', 'unsafe-bind', 'widget', 'tls', 'no-tls', 'yes', 'no-dashboard']);

interface ParsedArgs {
  positional: string[];
  flags: Map<string, string[]>;
  tlsPreference: boolean | undefined;
}

function parseArgv(argv: string[]): ParsedArgs {
  const positional: string[] = [];
  const flags = new Map<string, string[]>();
  let tlsPreference: boolean | undefined;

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
        if (key === 'tls') tlsPreference = val !== 'false';
        if (key === 'no-tls') tlsPreference = val === 'false';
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
          if (key === 'tls') tlsPreference = true;
          if (key === 'no-tls') tlsPreference = false;
        }
      }
    } else {
      positional.push(arg);
    }
  }

  return { positional, flags, tlsPreference };
}

function getFlag(flags: Map<string, string[]>, name: string): string | undefined {
  const vals = flags.get(name);
  return vals?.[vals.length - 1];
}

function hasFlag(flags: Map<string, string[]>, name: string): boolean {
  return flags.has(name);
}

export async function runCli(argv: string[], signal?: AbortSignal): Promise<number> {
  const { positional, flags, tlsPreference } = parseArgv(argv);
  const cmd = positional[0];
  const dbPath = getFlag(flags, 'db') ?? defaultDbPath();

  if (!cmd || cmd === 'help' || hasFlag(flags, 'help')) {
    printHelp();
    return 0;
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
    const useTls = tlsPreference ?? true;
    const tlsDir = getFlag(flags, 'tls-dir') ?? defaultTlsDir(dbPath);
    const tlsCert = getFlag(flags, 'tls-cert');
    const tlsKey = getFlag(flags, 'tls-key');
    const allowedHosts = flags.get('allowed-host') ?? [];
    const workspaces = flags.get('workspace') ?? [process.cwd()];

    const allowedHostnames: string[] = [];
    for (const raw of allowedHosts) {
      // A flag with no value parses as 'true', which is never a real host.
      const hostname = raw === 'true' ? null : parseAllowedHost(raw);
      if (hostname === null) {
        console.error(`Invalid --allowed-host: ${raw} (expected <host> or <host>:<port>)`);
        return 1;
      }
      allowedHostnames.push(hostname);
    }

    let tls: DaemonTlsOptions | undefined;
    if (tlsCert !== undefined || tlsKey !== undefined) {
      if (tlsCert === undefined || tlsKey === undefined) {
        console.error('--tls-cert and --tls-key must be provided together');
        return 1;
      }
      if (!useTls) {
        console.error('--tls-cert / --tls-key cannot be combined with --no-tls');
        return 1;
      }
      if (hasFlag(flags, 'tls-dir')) {
        console.error('--tls-cert / --tls-key cannot be combined with --tls-dir');
        return 1;
      }
      try {
        tls = loadTlsIdentityFromFiles(tlsCert, tlsKey);
      } catch (err) {
        console.error(err instanceof Error ? err.message : 'Invalid TLS certificate or key');
        return 1;
      }
    } else if (useTls) {
      tls = {
        dir: tlsDir,
        hosts: [...(isLoopbackHost(host) ? [] : [host]), ...allowedHostnames],
      };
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

    const dashboardDb = hasFlag(flags, 'no-dashboard')
      ? null
      : (getFlag(flags, 'dashboard-db') ?? defaultDashboardDbPath());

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
        tls,
        allowedHosts,
        ...(pushWake ? { pushWake } : {}),
        ...(dashboardDb ? { dashboardUsage: new DashboardUsageSource(dashboardDb) } : {}),
      });
    } catch (err) {
      console.error(err instanceof Error ? err.message : String(err));
      store.close();
      return 1;
    }

    const bound = await server.start();
    const scheme = server.isTlsEnabled() ? 'https' : 'http';
    const fp = server.spkiFingerprint();
    console.log(
      `agentd listening on ${scheme}://${bound.host}:${bound.port} (tls: ${server.isTlsEnabled() ? 'TLSv1.3' : 'off'}, db: ${dbPath}, workspaces: ${workspaces.join(', ')})`,
    );
    console.log(`Dashboard usage: ${dashboardDb ?? 'off'}`);
    if (fp) {
      console.log(`TLS SPKI fingerprint: ${fp}`);
    }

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
    const baseUrl = getFlag(flags, 'url') ?? 'https://127.0.0.1:8443';
    const tlsDir = getFlag(flags, 'tls-dir') ?? defaultTlsDir(dbPath);
    const tlsCert = getFlag(flags, 'tls-cert');
    const autoApprove = hasFlag(flags, 'yes');
    return runPairCommand({
      baseUrl,
      tlsDir,
      tlsCert,
      autoApprove,
      lanUrl: getFlag(flags, 'lan-url'),
      tailscaleUrl: getFlag(flags, 'tailscale-url'),
    });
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

export interface RunPairOptions {
  baseUrl: string;
  tlsDir: string;
  /** Operator-supplied certificate the daemon was started with (`--tls-cert`). */
  tlsCert?: string;
  autoApprove?: boolean;
  /** HTTPS address of this host on the local network, put in the QR code. */
  lanUrl?: string;
  /** HTTPS address of this host on the tailnet, put in the QR code. */
  tailscaleUrl?: string;
  pollIntervalMs?: number;
}

interface PairStartResponse {
  pairingId: string;
  qrUrl: string;
  sasCode: string;
  expiresAt: number;
  fingerprint: string;
}

interface PendingListResponse {
  pending: Array<{
    requestId: string;
    deviceName: string;
    sasCode: string;
    createdAt: number;
    expiresAt: number;
  }>;
}

interface ConfirmResponse {
  resolved: boolean;
  status: 'approved' | 'rejected';
}

export async function runPairCommand(opts: RunPairOptions): Promise<number> {
  let parsedBase: URL;
  try {
    parsedBase = new URL(opts.baseUrl);
  } catch {
    console.error(`Invalid --url: ${opts.baseUrl}`);
    return 1;
  }
  if (parsedBase.protocol !== 'https:') {
    console.error(`Pairing admin URL must use https:// (got ${opts.baseUrl})`);
    return 1;
  }
  if (!isLoopbackHost(parsedBase.hostname)) {
    console.error(`Pairing admin URL must target loopback (got ${parsedBase.hostname})`);
    return 1;
  }

  const certPath =
    opts.tlsCert !== undefined
      ? path.resolve(opts.tlsCert)
      : path.join(path.resolve(opts.tlsDir), 'cert.pem');
  let certPem: string;
  try {
    certPem = readFileSync(certPath, 'utf8');
  } catch {
    console.error(`Unable to read TLS certificate at ${certPath}`);
    return 1;
  }

  let expectedFp: string;
  try {
    expectedFp = computeSpkiFingerprint(certPem);
  } catch {
    console.error(`Invalid TLS certificate at ${certPath}`);
    return 1;
  }
  const pinOnly = opts.tlsCert !== undefined;
  const pollMs = opts.pollIntervalMs ?? 500;

  const startRes = await pinnedHttpsJson<PairStartResponse>({
    url: new URL('/api/admin/pair/start', parsedBase).toString(),
    method: 'POST',
    certPem,
    expectedFp,
    pinOnly,
    body: {
      // The pairing payload always needs a primary URL, so a LAN-only host uses its LAN one.
      tailscaleUrl: opts.tailscaleUrl ?? opts.lanUrl,
      lanUrl: opts.lanUrl,
    },
  });

  if (startRes.status !== 201) {
    console.error(`Failed to start pairing (${startRes.status}): ${JSON.stringify(startRes.body)}`);
    return 1;
  }

  const startData = startRes.body;
  if (startData.fingerprint !== expectedFp) {
    console.error('Daemon SPKI fingerprint mismatch');
    return 1;
  }

  qrcode.generate(startData.qrUrl, { small: true }, (ascii) => {
    console.log(ascii);
  });
  console.log(`QR URL: ${startData.qrUrl}`);
  console.log(`Expires: ${new Date(startData.expiresAt).toISOString()}`);
  console.log(`Waiting for device to scan QR (SAS code: ${startData.sasCode})...`);

  while (Date.now() < startData.expiresAt) {
    const pendingRes = await pinnedHttpsJson<PendingListResponse>({
      url: new URL('/api/admin/pair/pending', parsedBase).toString(),
      method: 'GET',
      certPem,
      expectedFp,
      pinOnly,
    });

    if (pendingRes.status !== 200) {
      console.error(
        `Failed to poll pending requests (${pendingRes.status}): ${JSON.stringify(pendingRes.body)}`,
      );
      return 1;
    }

    const pendingReq = pendingRes.body.pending[0];
    if (pendingReq) {
      console.log('Only one phone can be paired. Approving replaces any phone paired before.');
      const promptText = `Pair ${pendingReq.deviceName}? Code: ${pendingReq.sasCode} [y/N] `;
      const approve = opts.autoApprove ? true : await promptForApproval(promptText);
      if (opts.autoApprove) {
        console.log(`${promptText}y (auto-approved with --yes)`);
      }

      const confirmRes = await pinnedHttpsJson<ConfirmResponse>({
        url: new URL('/api/admin/pair/confirm', parsedBase).toString(),
        method: 'POST',
        certPem,
        expectedFp,
        pinOnly,
        body: { requestId: pendingReq.requestId, approve },
      });

      if (confirmRes.status !== 200) {
        console.error(
          `Pairing confirmation failed (${confirmRes.status}): ${JSON.stringify(confirmRes.body)}`,
        );
        return 1;
      }

      if (confirmRes.body.status === 'approved') {
        console.log(`Approved pairing for ${pendingReq.deviceName} (${pendingReq.requestId}).`);
        return 0;
      }
      console.log(`Rejected pairing for ${pendingReq.deviceName} (${pendingReq.requestId}).`);
      return 1;
    }

    const remaining = startData.expiresAt - Date.now();
    if (remaining <= 0) break;
    await sleep(Math.min(pollMs, remaining));
  }

  console.error('Pairing timed out before a device connected.');
  return 1;
}

async function promptForApproval(promptText: string): Promise<boolean> {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  let aborted = false;
  const onSigint = () => {
    aborted = true;
    rl.close();
  };
  process.once('SIGINT', onSigint);
  try {
    const answer = await rl.question(promptText);
    if (aborted) return false;
    const trimmed = answer.trim().toLowerCase();
    return trimmed === 'y' || trimmed === 'yes';
  } catch {
    return false;
  } finally {
    process.off('SIGINT', onSigint);
    rl.close();
  }
}

async function pinnedHttpsJson<T>(opts: {
  url: string;
  method: 'GET' | 'POST';
  certPem: string;
  expectedFp: string;
  /**
   * Skip the hostname check and rely on the SPKI pin alone. An operator-supplied
   * certificate names its public host (e.g. `box.ts.net`), never the loopback
   * address this admin client connects to.
   */
  pinOnly: boolean;
  body?: unknown;
}): Promise<{ status: number; body: T }> {
  const payload = opts.body !== undefined ? JSON.stringify(opts.body) : undefined;
  return new Promise((resolve, reject) => {
    const req = httpsRequest(
      opts.url,
      {
        method: opts.method,
        ca: opts.certPem,
        rejectUnauthorized: true,
        // Lets a CA-issued leaf act as its own trust anchor when its root is absent.
        allowPartialTrustChain: opts.pinOnly,
        checkServerIdentity: (hostname, cert) => {
          const baseErr = opts.pinOnly ? undefined : checkServerIdentity(hostname, cert);
          if (baseErr) return baseErr;
          if (!verifySpkiFingerprint(cert.raw, opts.expectedFp)) {
            return new Error('Server certificate SPKI fingerprint mismatch');
          }
          return undefined;
        },
        headers: payload
          ? {
              'Content-Type': 'application/json',
              'Content-Length': Buffer.byteLength(payload, 'utf8'),
            }
          : undefined,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => {
          const raw = Buffer.concat(chunks).toString('utf8');
          try {
            const parsed = (raw ? JSON.parse(raw) : {}) as T;
            resolve({ status: res.statusCode ?? 0, body: parsed });
          } catch (err) {
            reject(err);
          }
        });
      },
    );
    req.on('error', reject);
    if (payload !== undefined) {
      req.write(payload);
    }
    req.end();
  });
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function printHelp(): void {
  console.log(`agentd — Hextrail local coding agent monitor daemon

Usage:
  agentd start [--db <path>] [--host <ip>] [--port <n>] [--workspace <dir>] [--unsafe-bind] [--allowed-host <host[:port]>]... [--tls | --no-tls] [--tls-dir <dir> | --tls-cert <pem> --tls-key <pem>] [--push-url <url>] [--push-token <token>] [--dashboard-db <path> | --no-dashboard]
  agentd pair [--url https://127.0.0.1:8443] [--lan-url <https-url>] [--tailscale-url <https-url>] [--tls-dir <dir> | --tls-cert <pem>] [--db <path>] [--yes]
  agentd devices add <name> [--widget] [--db <path>]
  agentd devices list [--db <path>]
  agentd devices revoke <id> [--db <path>]
  agentd threads list [--db <path>]

Environment variables:
  HEXTRAIL_DB_PATH            Web dashboard database added to stats, read-only
                              (default ~/.hextrail/hextrail.db)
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
