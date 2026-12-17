import { mkdtempSync, rmSync } from 'node:fs';
import { request as httpsRequest } from 'node:https';
import os from 'node:os';
import path from 'node:path';
import { generateDeviceKeyPair, parsePairingQrUrl } from '@hextrail/crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { runCli } from '../cli.js';
import { DaemonServer } from '../server.js';
import { DaemonStore } from '../store.js';
import { Supervisor } from '../supervisor.js';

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

  it('lists pair and TLS options in --help', async () => {
    const logs: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((...args) => {
      logs.push(args.join(' '));
    });

    expect(await runCli(['--help'])).toBe(0);
    const help = logs.join('\n');
    expect(help).toContain('agentd pair');
    expect(help).toContain('--tls');
    expect(help).toContain('--no-tls');
    expect(help).toContain('--tls-dir');
  });

  it('runs agentd pair --yes end-to-end against an in-process TLS daemon', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'agentd-cli-pair-'));
    tempDirs.push(dir);
    const tlsDir = path.join(dir, 'tls');

    const store = new DaemonStore(':memory:');
    const supervisor = new Supervisor({ store, workspaceRoots: [dir] });
    const server = new DaemonServer({
      store,
      supervisor,
      host: '127.0.0.1',
      port: 0,
      tls: { dir: tlsDir },
    });

    try {
      const bound = await server.start();
      const cert = server.certPem()!;
      const baseUrl = `https://${bound.host}:${bound.port}`;

      let resolveQrUrl!: (qr: string) => void;
      const qrPromise = new Promise<string>((resolve) => {
        resolveQrUrl = resolve;
      });

      const logs: string[] = [];
      vi.spyOn(console, 'log').mockImplementation((...args) => {
        const line = args.join(' ');
        logs.push(line);
        if (line.startsWith('QR URL: ')) {
          resolveQrUrl(line.slice('QR URL: '.length).trim());
        }
      });

      const cliPromise = runCli([
        'pair',
        '--url',
        baseUrl,
        '--tls-dir',
        tlsDir,
        '--yes',
      ]);

      const qrUrl = await qrPromise;
      const parsedQr = parsePairingQrUrl(qrUrl);
      const keys = generateDeviceKeyPair();

      const exchangeRes = await new Promise<{ status: number; body: { requestId: string; sasCode: string } }>(
        (resolve, reject) => {
          const payload = JSON.stringify({
            pairToken: parsedQr.tok,
            deviceName: 'CLI Test Phone',
            devicePubKey: keys.publicJwk,
          });
          const req = httpsRequest(
            `${baseUrl}/api/pair/exchange`,
            {
              method: 'POST',
              ca: cert,
              rejectUnauthorized: true,
              servername: 'localhost',
              headers: {
                'Content-Type': 'application/json',
                'Content-Length': String(Buffer.byteLength(payload, 'utf8')),
              },
            },
            (res) => {
              const chunks: Buffer[] = [];
              res.on('data', (c: Buffer) => chunks.push(c));
              res.on('end', () => {
                resolve({
                  status: res.statusCode ?? 0,
                  body: JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
                    requestId: string;
                    sasCode: string;
                  },
                });
              });
            },
          );
          req.on('error', reject);
          req.write(payload);
          req.end();
        },
      );
      expect(exchangeRes.status).toBe(202);

      const exitCode = await cliPromise;
      expect(exitCode).toBe(0);
      expect(logs.some((l) => l.includes(`Pair CLI Test Phone? Code: ${exchangeRes.body.sasCode}`))).toBe(true);
      expect(logs.some((l) => l.includes('Approved pairing for CLI Test Phone'))).toBe(true);

      const pollRes = await new Promise<{ status: number; body: { status: string; bearerToken: string } }>(
        (resolve, reject) => {
          const req = httpsRequest(
            `${baseUrl}/api/pair/requests/${exchangeRes.body.requestId}`,
            {
              method: 'GET',
              ca: cert,
              rejectUnauthorized: true,
              servername: 'localhost',
              headers: { 'X-Pair-Token': parsedQr.tok },
            },
            (res) => {
              const chunks: Buffer[] = [];
              res.on('data', (c: Buffer) => chunks.push(c));
              res.on('end', () => {
                resolve({
                  status: res.statusCode ?? 0,
                  body: JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
                    status: string;
                    bearerToken: string;
                  },
                });
              });
            },
          );
          req.on('error', reject);
          req.end();
        },
      );
      expect(pollRes.status).toBe(200);
      expect(pollRes.body.status).toBe('approved');
      expect(pollRes.body.bearerToken).toBeTruthy();
    } finally {
      supervisor.stopAll();
      await server.stop();
      store.close();
    }
  });
});
