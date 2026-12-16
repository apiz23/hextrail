import { X509Certificate } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  computeSpkiFingerprint,
  generateDeviceKeyPair,
  parsePairingPayload,
} from '@hextrail/crypto';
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

  it('supports tls init, pair, pair pending/approve/reject, and start --tls', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'agentd-cli-p2-'));
    tempDirs.push(dir);
    const tlsDir = path.join(dir, 'tls');
    const dbPath = path.join(dir, 'agentd.db');

    const logs: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((...args) => {
      logs.push(args.join(' '));
    });
    const errLogs: string[] = [];
    vi.spyOn(console, 'error').mockImplementation((...args) => {
      errLogs.push(args.join(' '));
    });

    // 1. agentd tls init
    expect(
      await runCli([
        'tls',
        'init',
        '--dir',
        tlsDir,
        '--san-dns',
        'mbp.local,localhost',
        '--san-ip',
        '127.0.0.1,100.88.12.4',
      ]),
    ).toBe(0);

    const certPath = path.join(tlsDir, 'cert.pem');
    const keyPath = path.join(tlsDir, 'key.pem');
    expect(existsSync(certPath)).toBe(true);
    expect(existsSync(keyPath)).toBe(true);
    if (process.platform !== 'win32') {
      expect(statSync(keyPath).mode & 0o777).toBe(0o600);
    }

    const certPem = readFileSync(certPath, 'utf8');
    const expectedFp = computeSpkiFingerprint(certPem);
    const x509 = new X509Certificate(certPem);
    expect(x509.subjectAltName).toContain('DNS:mbp.local');
    expect(x509.subjectAltName).toContain('IP Address:100.88.12.4');
    expect(logs.some((l) => l.includes(expectedFp))).toBe(true);

    // 2. agentd pair (with --cert and with --fp)
    logs.length = 0;
    expect(
      await runCli([
        'pair',
        '--db',
        dbPath,
        '--cert',
        certPath,
        '--url',
        'https://100.88.12.4:8443',
        '--lan',
        'https://mbp.local:8443',
        '--ttl',
        '90',
      ]),
    ).toBe(0);
    const qrLine = logs.find((l) => l.includes('t3pair://v1'))!;
    expect(qrLine).toBeTruthy();
    const uri = qrLine.slice(qrLine.indexOf('t3pair://v1'));
    const parsedQr = parsePairingPayload(uri);
    expect(parsedQr.tsUrl).toBe('https://100.88.12.4:8443');
    expect(parsedQr.lanUrl).toBe('https://mbp.local:8443');
    expect(parsedQr.spkiFp).toBe(expectedFp);
    expect(parsedQr.pairToken.length).toBeGreaterThan(10);

    // Invalid --fp fails
    expect(await runCli(['pair', '--db', dbPath, '--fp', 'sha256:bad'])).toBe(1);
    // Non-https --url fails
    expect(
      await runCli(['pair', '--db', dbPath, '--fp', expectedFp, '--url', 'http://127.0.0.1:8443']),
    ).toBe(1);

    // 3. agentd pair pending | approve | reject
    const kp = generateDeviceKeyPair();
    const store = new DaemonStore(dbPath);
    const ex1 = store.consumePairingTokenAndCreateSession({
      pairToken: parsedQr.pairToken,
      deviceName: 'iPhone 16',
      devicePubKey: kp.publicKey,
    });
    expect(ex1.ok).toBe(true);
    if (!ex1.ok) throw new Error('expected ok');

    const t2 = store.createPairingToken({ ttlMs: 60_000 });
    const ex2 = store.consumePairingTokenAndCreateSession({
      pairToken: t2.pairToken,
      deviceName: 'Rogue Tablet',
      devicePubKey: kp.publicKey,
    });
    if (!ex2.ok) throw new Error('expected ok');
    store.close();

    logs.length = 0;
    expect(await runCli(['pair', 'pending', '--db', dbPath])).toBe(0);
    expect(logs.some((l) => l.includes(ex1.session.id) && l.includes(ex1.session.sas_code))).toBe(
      true,
    );
    expect(logs.some((l) => l.includes(ex2.session.id) && l.includes('Rogue Tablet'))).toBe(true);

    logs.length = 0;
    expect(await runCli(['pair', 'approve', ex1.session.id, '--db', dbPath])).toBe(0);
    expect(logs.some((l) => l.includes('Approved') && l.includes(ex1.session.id))).toBe(true);

    logs.length = 0;
    expect(await runCli(['pair', 'reject', ex2.session.id, '--db', dbPath])).toBe(0);
    expect(logs.some((l) => l.includes('Rejected') && l.includes(ex2.session.id))).toBe(true);

    const storeCheck = new DaemonStore(dbPath);
    expect(storeCheck.getPairingSession(ex1.session.id)?.status).toBe('approved');
    expect(storeCheck.getPairingSession(ex2.session.id)?.status).toBe('rejected');
    storeCheck.close();

    // 4. agentd start --tls prints https:// + fingerprint and shuts down cleanly
    logs.length = 0;
    const ac = new AbortController();
    const startPromise = runCli(
      ['start', '--tls', '--tls-cert', certPath, '--tls-key', keyPath, '--port', '0', '--db', dbPath],
      ac.signal,
    );
    await vi.waitFor(() => {
      expect(logs.some((l) => l.includes('https://127.0.0.1:') && l.includes(expectedFp))).toBe(
        true,
      );
    });
    ac.abort();
    expect(await startPromise).toBe(0);

    // Missing TLS cert fails cleanly
    expect(
      await runCli([
        'start',
        '--tls',
        '--tls-cert',
        path.join(dir, 'missing.pem'),
        '--tls-key',
        keyPath,
        '--port',
        '0',
        '--db',
        dbPath,
      ]),
    ).toBe(1);
    expect(errLogs.length).toBeGreaterThan(0);
  });
});
