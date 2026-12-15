#!/usr/bin/env node
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { DaemonServer } from './server.js';
import { DaemonStore } from './store.js';
import { Supervisor } from './supervisor.js';

export function defaultDbPath(): string {
  return path.join(os.homedir(), '.hextrail', 'agentd.db');
}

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
        if (next !== undefined && !next.startsWith('--')) {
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

function hasFlag(flags: Map<string, string[]>, name: string): boolean {
  return flags.has(name);
}

export async function runCli(argv: string[]): Promise<number> {
  const { positional, flags } = parseArgv(argv);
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
    const workspaces = flags.get('workspace') ?? [process.cwd()];

    const store = new DaemonStore(dbPath);
    const supervisor = new Supervisor({
      store,
      workspaceRoots: workspaces.map((w) => path.resolve(w)),
    });

    let server: DaemonServer;
    try {
      server = new DaemonServer({ store, supervisor, host, port, unsafeBind });
    } catch (err) {
      console.error(err instanceof Error ? err.message : String(err));
      store.close();
      return 1;
    }

    const bound = await server.start();
    console.log(
      `agentd listening on http://${bound.host}:${bound.port} (db: ${dbPath}, workspaces: ${workspaces.join(', ')})`,
    );

    await new Promise<void>((resolve) => {
      const shutdown = async () => {
        supervisor.stopAll();
        await server.stop();
        store.close();
        resolve();
      };
      process.once('SIGINT', () => void shutdown());
      process.once('SIGTERM', () => void shutdown());
    });
    return 0;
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
  agentd start [--db <path>] [--host <ip>] [--port <n>] [--workspace <dir>] [--unsafe-bind]
  agentd devices add <name> [--widget] [--db <path>]
  agentd devices list [--db <path>]
  agentd devices revoke <id> [--db <path>]
  agentd threads list [--db <path>]`);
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
