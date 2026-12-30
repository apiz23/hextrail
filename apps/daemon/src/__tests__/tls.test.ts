import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { request as httpsRequest } from 'node:https';
import os from 'node:os';
import path from 'node:path';
import { checkServerIdentity, connect as tlsConnect } from 'node:tls';
import { computeSpkiFingerprint, verifySpkiFingerprint } from '@hextrail/crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { DaemonServer } from '../server.js';
import { DaemonStore } from '../store.js';
import { Supervisor } from '../supervisor.js';
import { loadOrCreateTlsIdentity } from '../tls.js';

const cleanups: Array<() => Promise<void> | void> = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

afterEach(async () => {
  while (cleanups.length > 0) {
    const fn = cleanups.pop()!;
    await fn();
  }
});

describe('TLS identity and TLS 1.3 server', () => {
  it('generates, persists, and reloads TLS identity with expected SANs and SPKI fingerprint', async () => {
    const tlsDir = makeTempDir('agentd-tls-id-');
    const first = await loadOrCreateTlsIdentity(tlsDir, { hosts: ['100.88.12.4', 'mybox.ts.net'] });

    expect(existsSync(path.join(tlsDir, 'cert.pem'))).toBe(true);
    expect(existsSync(path.join(tlsDir, 'key.pem'))).toBe(true);
    expect(first.spkiFingerprint).toMatch(/^sha256:[A-Za-z0-9_-]{43}$/);
    expect(first.spkiFingerprint).toBe(computeSpkiFingerprint(first.cert));

    const second = await loadOrCreateTlsIdentity(tlsDir);
    expect(second.cert).toBe(first.cert);
    expect(second.key).toBe(first.key);
    expect(second.spkiFingerprint).toBe(first.spkiFingerprint);
  });

  it('serves HTTPS and WSS over TLS 1.3 and enforces SPKI pinning on clients', async () => {
    const workspaceRoot = makeTempDir('agentd-tls-ws-');
    const tlsDir = makeTempDir('agentd-tls-srv-');
    const store = new DaemonStore(':memory:');
    const supervisor = new Supervisor({ store, workspaceRoots: [workspaceRoot] });
    const server = new DaemonServer({
      store,
      supervisor,
      host: '127.0.0.1',
      port: 0,
      tls: { dir: tlsDir },
    });

    cleanups.push(async () => {
      supervisor.stopAll();
      await server.stop();
      store.close();
    });

    const bound = await server.start();
    const cert = server.certPem();
    const fp = server.spkiFingerprint();
    expect(cert).toBeTruthy();
    expect(fp).toMatch(/^sha256:[A-Za-z0-9_-]{43}$/);
    expect(server.isTlsEnabled()).toBe(true);

    // Raw TLS handshake verifies TLSv1.3 protocol negotiation
    const protocol = await new Promise<string | null>((resolve, reject) => {
      const sock = tlsConnect(
        {
          host: bound.host,
          port: bound.port,
          ca: cert!,
          rejectUnauthorized: true,
          servername: 'localhost',
        },
        () => {
          const proto = sock.getProtocol();
          sock.end();
          resolve(proto);
        },
      );
      sock.on('error', reject);
    });
    expect(protocol).toBe('TLSv1.3');

    // Pinning accepts correct fingerprint and rejects mismatched fingerprint
    const { token } = store.addDevice({ name: 'Legacy Dev' });

    const okStatus = await new Promise<number>((resolve, reject) => {
      const req = httpsRequest(
        `https://${bound.host}:${bound.port}/api/summary`,
        {
          method: 'GET',
          ca: cert!,
          rejectUnauthorized: true,
          headers: { Authorization: `Bearer ${token}` },
          checkServerIdentity: (hostname, peerCert) => {
            const err = checkServerIdentity(hostname, peerCert);
            if (err) return err;
            if (!verifySpkiFingerprint(peerCert.raw, fp!)) {
              return new Error('SPKI mismatch');
            }
            return undefined;
          },
        },
        (res) => {
          res.resume();
          res.on('end', () => resolve(res.statusCode ?? 0));
        },
      );
      req.on('error', reject);
      req.end();
    });
    expect(okStatus).toBe(200);

    const wrongFp = `sha256:${'A'.repeat(43)}`;
    await expect(
      new Promise<void>((resolve, reject) => {
        const req = httpsRequest(
          `https://${bound.host}:${bound.port}/api/summary`,
          {
            method: 'GET',
            ca: cert!,
            rejectUnauthorized: true,
            headers: { Authorization: `Bearer ${token}` },
            checkServerIdentity: (hostname, peerCert) => {
              const err = checkServerIdentity(hostname, peerCert);
              if (err) return err;
              if (!verifySpkiFingerprint(peerCert.raw, wrongFp)) {
                return new Error('SPKI mismatch');
              }
              return undefined;
            },
          },
          () => resolve(),
        );
        req.on('error', reject);
        req.end();
      }),
    ).rejects.toThrow(/SPKI mismatch/);

    // WSS connection works with trusted cert
    const ws = new WebSocket(`wss://${bound.host}:${bound.port}/ws`, {
      ca: cert!,
      rejectUnauthorized: true,
      headers: { Authorization: `Bearer ${token}` },
    });
    await new Promise<void>((resolve, reject) => {
      ws.once('open', () => resolve());
      ws.once('error', reject);
    });
    ws.send(JSON.stringify({ type: 'hello', cursors: {}, globalCursor: 0 }));
    const frame = await new Promise<{ type: string }>((resolve, reject) => {
      ws.once('message', (data) => resolve(JSON.parse(data.toString()) as { type: string }));
      ws.once('error', reject);
    });
    expect(frame.type).toBe('replay_batch');
    ws.close();
  });
});
