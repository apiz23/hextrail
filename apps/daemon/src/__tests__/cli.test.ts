import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { request as httpsRequest } from 'node:https';
import os from 'node:os';
import path from 'node:path';
import { computeSpkiFingerprint, generateDeviceKeyPair, parsePairingQrUrl } from '@hextrail/crypto';
import { generate } from 'selfsigned';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { runCli } from '../cli.js';
import { DaemonServer } from '../server.js';
import { DaemonStore } from '../store.js';
import { Supervisor } from '../supervisor.js';

const tempDirs: string[] = [];

/** Writes a CA-issued leaf (public hostname only, no loopback SAN), like `tailscale cert`. */
async function writeCaIssuedCert(dir: string, hostname: string) {
  const ec = { keyType: 'ec', curve: 'P-256', algorithm: 'sha256' } as const;
  const ca = await generate([{ name: 'commonName', value: 'Test CA' }], {
    ...ec,
    extensions: [
      { name: 'basicConstraints', cA: true, critical: true },
      { name: 'keyUsage', keyCertSign: true, critical: true },
    ],
  });
  const leaf = await generate([{ name: 'commonName', value: hostname }], {
    ...ec,
    ca: { key: ca.private, cert: ca.cert },
    extensions: [
      { name: 'basicConstraints', cA: false, critical: true },
      { name: 'subjectAltName', altNames: [{ type: 2, value: hostname }] },
    ],
  });
  const certPath = path.join(dir, 'custom.crt');
  const keyPath = path.join(dir, 'custom.key');
  writeFileSync(certPath, leaf.cert);
  writeFileSync(keyPath, leaf.private, { mode: 0o600 });
  return { certPath, keyPath, cert: leaf.cert };
}

function getWithHost(port: number, host: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const req = httpsRequest(
      {
        host: '127.0.0.1',
        port,
        path: '/api/summary',
        headers: { Host: host },
        // Only the Host allowlist is under test here, not certificate trust.
        rejectUnauthorized: false,
      },
      (res) => {
        res.resume();
        resolve(res.statusCode ?? 0);
      },
    );
    req.on('error', reject);
    req.end();
  });
}

/** Runs `agentd start` until `fn` resolves, passing the bound port and captured log lines. */
async function withStartedCli(
  args: string[],
  fn: (port: number, logs: string[]) => Promise<void>,
): Promise<void> {
  const logs: string[] = [];
  const ac = new AbortController();
  const listening = new Promise<number>((resolve) => {
    vi.spyOn(console, 'log').mockImplementation((...parts) => {
      const line = parts.join(' ');
      logs.push(line);
      const match = /listening on https?:\/\/[^ ]+:(\d+) /.exec(line);
      if (match) resolve(Number(match[1]));
    });
  });
  const cli = runCli(['start', '--port', '0', ...args], ac.signal);
  try {
    const port = await Promise.race([
      listening,
      cli.then((code) => Promise.reject(new Error(`agentd start exited early with ${code}`))),
    ]);
    await fn(port, logs);
  } finally {
    ac.abort();
    await cli.catch(() => undefined);
  }
}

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
    expect(help).toContain('--tls-cert');
    expect(help).toContain('--tls-key');
    expect(help).toContain('--allowed-host');
  });

  it('accepts only loopback and --allowed-host values in the Host header', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'agentd-cli-hosts-'));
    tempDirs.push(dir);

    await withStartedCli(
      [
        '--db',
        path.join(dir, 'agentd.db'),
        '--allowed-host',
        'mybox.ts.net',
        '--allowed-host=other.lan:9000',
      ],
      async (port) => {
        // 401 = past the Host allowlist, stopped at auth. 403 = rejected Host.
        expect(await getWithHost(port, `mybox.ts.net:${port}`)).toBe(401);
        expect(await getWithHost(port, 'other.lan:9000')).toBe(401);
        expect(await getWithHost(port, 'other.lan:9001')).toBe(403);
        expect(await getWithHost(port, 'evil.example')).toBe(403);
      },
    );
  });

  it.each([
    ['wildcard host', ['--allowed-host', '0.0.0.0'], '--allowed-host'],
    ['URL instead of host', ['--allowed-host', 'https://mybox.ts.net'], '--allowed-host'],
    ['missing host value', ['--allowed-host'], '--allowed-host'],
    ['cert without key', ['--tls-cert', 'a.pem'], '--tls-key'],
    ['key without cert', ['--tls-key', 'a.pem'], '--tls-cert'],
    ['cert with --no-tls', ['--tls-cert', 'a', '--tls-key', 'b', '--no-tls'], '--no-tls'],
    ['cert with --tls-dir', ['--tls-cert', 'a', '--tls-key', 'b', '--tls-dir', 'c'], '--tls-dir'],
    ['unreadable cert', ['--tls-cert', '/nope/a', '--tls-key', '/nope/b'], 'Unable to read'],
  ])('rejects invalid start flags before opening the store: %s', async (_name, args, message) => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'agentd-cli-flags-'));
    tempDirs.push(dir);
    const dbPath = path.join(dir, 'agentd.db');
    const errors: string[] = [];
    vi.spyOn(console, 'error').mockImplementation((...parts) => {
      errors.push(parts.join(' '));
    });

    expect(await runCli(['start', '--port', '0', '--db', dbPath, ...args])).toBe(1);
    expect(errors.join('\n')).toContain(message);
    expect(existsSync(dbPath)).toBe(false);
  });

  it('rejects a --tls-key that does not match --tls-cert', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'agentd-cli-mismatch-'));
    const otherDir = mkdtempSync(path.join(os.tmpdir(), 'agentd-cli-mismatch-'));
    tempDirs.push(dir, otherDir);
    const { certPath } = await writeCaIssuedCert(dir, 'mybox.ts.net');
    const { keyPath } = await writeCaIssuedCert(otherDir, 'mybox.ts.net');
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    const code = await runCli([
      'start', '--port', '0', '--db', path.join(dir, 'agentd.db'),
      '--tls-cert', certPath, '--tls-key', keyPath,
    ]);
    expect(code).toBe(1);
    expect(String(errSpy.mock.calls[0]?.[0])).toContain('does not match');
  });

  it('serves --tls-cert/--tls-key and pairs only against that certificate', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'agentd-cli-cert-'));
    const otherDir = mkdtempSync(path.join(os.tmpdir(), 'agentd-cli-cert-'));
    tempDirs.push(dir, otherDir);
    const { certPath, keyPath, cert } = await writeCaIssuedCert(dir, 'mybox.ts.net');
    const other = await writeCaIssuedCert(otherDir, 'mybox.ts.net');

    await withStartedCli(
      ['--db', path.join(dir, 'agentd.db'), '--tls-cert', certPath, '--tls-key', keyPath],
      async (port, logs) => {
        expect(logs).toContain(`TLS SPKI fingerprint: ${computeSpkiFingerprint(cert)}`);
        expect(existsSync(path.join(dir, 'tls'))).toBe(false);

        const url = `https://127.0.0.1:${port}`;
        await expect(runCli(['pair', '--url', url, '--tls-cert', other.certPath])).rejects.toThrow();
        expect(logs.some((l) => l.startsWith('QR URL: '))).toBe(false);

        // Reaching the QR prints proves the pinned admin request succeeded; the
        // approval flow itself is covered by the end-to-end pair test below.
        const lanUrl = `https://192.168.1.20:${port}`;
        const pairing = runCli(
          ['pair', '--url', url, '--tls-cert', certPath, '--yes', '--lan-url', lanUrl],
        );
        pairing.catch(() => undefined);
        await vi.waitFor(() => expect(logs.some((l) => l.startsWith('QR URL: '))).toBe(true));
        const qr = logs.find((l) => l.startsWith('QR URL: '))!.slice('QR URL: '.length);
        expect(parsePairingQrUrl(qr)).toMatchObject({ ts: lanUrl, lan: lanUrl });
      },
    );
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
