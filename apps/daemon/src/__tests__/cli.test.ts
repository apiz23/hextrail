import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { runCli } from '../cli.js';
import { DaemonStore } from '../store.js';

const tempDirs: string[] = [];

afterEach(() => {
  vi.restoreAllMocks();
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('agentd CLI', () => {
  it('supports devices add|list|revoke and threads list', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'agentd-cli-test-'));
    tempDirs.push(dir);
    const dbPath = path.join(dir, 'agentd.db');

    const logs: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((...args) => {
      logs.push(args.join(' '));
    });

    expect(await runCli(['devices', 'add', 'MyPhone', '--db', dbPath])).toBe(0);
    const tokenLine = logs.find((l) => l.includes('token:'));
    expect(tokenLine).toMatch(/token:\s+[0-9a-f]{64}/);
    const idLine = logs.find((l) => l.includes('id:'))!;
    const deviceId = idLine.split(/\s+/).pop()!;

    logs.length = 0;
    expect(await runCli(['devices', 'list', '--db', dbPath])).toBe(0);
    expect(logs.some((l) => l.includes(deviceId) && l.includes('MyPhone'))).toBe(true);

    logs.length = 0;
    expect(await runCli(['devices', 'revoke', deviceId, '--db', dbPath])).toBe(0);
    expect(logs.some((l) => l.includes('Revoked'))).toBe(true);

    const store = new DaemonStore(dbPath);
    store.insertThread({ title: 'CLI Thread', provider: 'demo', cwd: dir });
    store.close();

    logs.length = 0;
    expect(await runCli(['threads', 'list', '--db', dbPath])).toBe(0);
    expect(logs.some((l) => l.includes('CLI Thread'))).toBe(true);
  });

  it('refuses non-loopback --host without --unsafe-bind', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'agentd-cli-bind-'));
    tempDirs.push(dir);
    const dbPath = path.join(dir, 'agentd.db');
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    const code = await runCli(['start', '--host', '0.0.0.0', '--port', '0', '--db', dbPath]);
    expect(code).toBe(1);
    expect(errSpy).toHaveBeenCalled();
  });
});
