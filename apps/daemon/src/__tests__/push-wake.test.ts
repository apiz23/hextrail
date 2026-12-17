import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { runCli } from '../cli.js';
import { PushWakeNotifier, isValidPushWakeUrl } from '../push-wake.js';
import { DaemonServer } from '../server.js';
import { DaemonStore } from '../store.js';
import { Supervisor } from '../supervisor.js';

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  delete process.env['HEXTRAIL_PUSH_WORKER_URL'];
  delete process.env['HEXTRAIL_PUSH_WORKER_TOKEN'];
  while (cleanups.length > 0) {
    const fn = cleanups.pop()!;
    await fn();
  }
});

describe('PushWakeNotifier', () => {
  const SECRET_TOKEN = 'super-secret-push-wake-token-9876543210';

  it('validates https and loopback http URLs, rejecting non-loopback http and invalid inputs', () => {
    expect(isValidPushWakeUrl('https://push.example.com/v1/wake')).toBe(true);
    expect(isValidPushWakeUrl('https://worker.example.workers.dev/v1/wake')).toBe(true);
    expect(isValidPushWakeUrl('http://127.0.0.1:8787/v1/wake')).toBe(true);
    expect(isValidPushWakeUrl('http://localhost:8787/v1/wake')).toBe(true);
    expect(isValidPushWakeUrl('http://[::1]:8787/v1/wake')).toBe(true);

    expect(isValidPushWakeUrl('http://push.example.com/v1/wake')).toBe(false);
    expect(isValidPushWakeUrl('http://192.168.1.5:8787/v1/wake')).toBe(false);
    expect(isValidPushWakeUrl('ftp://push.example.com/v1/wake')).toBe(false);
    expect(isValidPushWakeUrl('https://user:pass@push.example.com/v1/wake')).toBe(false);
    expect(isValidPushWakeUrl('not-a-url')).toBe(false);
    expect(isValidPushWakeUrl('')).toBe(false);
    expect(isValidPushWakeUrl(' https://push.example.com/v1/wake')).toBe(false);
  });

  it('validates constructor options without ever including the token in errors', () => {
    expect(() => new PushWakeNotifier({ url: 'http://example.com/v1/wake', token: SECRET_TOKEN })).toThrow(
      /Invalid push wake URL/i,
    );
    try {
      new PushWakeNotifier({ url: 'http://example.com/v1/wake', token: SECRET_TOKEN });
    } catch (err) {
      expect(err instanceof Error ? err.message : String(err)).not.toContain(SECRET_TOKEN);
    }

    expect(() => new PushWakeNotifier({ url: 'https://push.example.com/v1/wake', token: '' })).toThrow(
      /token/i,
    );
    expect(
      () => new PushWakeNotifier({ url: 'https://push.example.com/v1/wake', token: '   ' }),
    ).toThrow(/token/i);
    expect(
      () =>
        new PushWakeNotifier({
          url: 'https://push.example.com/v1/wake',
          token: 'bad\r\ntoken',
        }),
    ).toThrow(/token/i);
    expect(
      () =>
        new PushWakeNotifier({
          url: 'https://push.example.com/v1/wake',
          token: SECRET_TOKEN,
          timeoutMs: 0,
        }),
    ).toThrow(/timeoutMs/i);
  });

  it('sends exact {"wake":true} POST with Bearer auth, JSON content-type, redirect:error, and zero logs', async () => {
    const consoleSpies = [
      vi.spyOn(console, 'log').mockImplementation(() => {}),
      vi.spyOn(console, 'info').mockImplementation(() => {}),
      vi.spyOn(console, 'warn').mockImplementation(() => {}),
      vi.spyOn(console, 'error').mockImplementation(() => {}),
      vi.spyOn(console, 'debug').mockImplementation(() => {}),
    ];

    const fakeFetch = vi.fn<typeof fetch>(
      async () => new Response(JSON.stringify({ accepted: true }), { status: 202 }),
    );
    const notifier = new PushWakeNotifier({
      url: 'https://worker.example.com/v1/wake',
      token: SECRET_TOKEN,
      fetchImpl: fakeFetch,
    });

    const ok = await notifier.wake();
    expect(ok).toBe(true);
    expect(fakeFetch).toHaveBeenCalledTimes(1);

    const [url, init] = fakeFetch.mock.calls[0]!;
    expect(url).toBe('https://worker.example.com/v1/wake');
    expect(init?.method).toBe('POST');
    expect(init?.body).toBe('{"wake":true}');
    expect(init?.redirect).toBe('error');
    expect(init?.headers).toEqual({
      'content-type': 'application/json',
      authorization: `Bearer ${SECRET_TOKEN}`,
    });
    expect(init?.signal).toBeInstanceOf(AbortSignal);

    for (const spy of consoleSpies) {
      expect(spy).not.toHaveBeenCalled();
    }
  });

  it('coalesces concurrent wake() calls into a single in-flight request, then allows subsequent wakes', async () => {
    let resolveFirst!: (res: Response) => void;
    const fakeFetch = vi.fn<typeof fetch>(
      () =>
        new Promise<Response>((resolve) => {
          resolveFirst = resolve;
        }),
    );

    const notifier = new PushWakeNotifier({
      url: 'https://worker.example.com/v1/wake',
      token: SECRET_TOKEN,
      fetchImpl: fakeFetch,
    });

    const p1 = notifier.wake();
    const p2 = notifier.wake();
    const p3 = notifier.wake();
    expect(p1).toBe(p2);
    expect(p2).toBe(p3);
    expect(fakeFetch).toHaveBeenCalledTimes(1);

    resolveFirst(new Response(JSON.stringify({ accepted: true }), { status: 202 }));
    expect(await Promise.all([p1, p2, p3])).toEqual([true, true, true]);

    // After in-flight promise settles, next wake() triggers a new request
    fakeFetch.mockResolvedValueOnce(new Response(null, { status: 202 }));
    expect(await notifier.wake()).toBe(true);
    expect(fakeFetch).toHaveBeenCalledTimes(2);
  });

  it('returns false on non-2xx, network error, or timeout/abort without throwing or logging', async () => {
    const consoleSpies = [
      vi.spyOn(console, 'log').mockImplementation(() => {}),
      vi.spyOn(console, 'warn').mockImplementation(() => {}),
      vi.spyOn(console, 'error').mockImplementation(() => {}),
    ];

    // Non-2xx
    const fetch502 = vi.fn<typeof fetch>(
      async () => new Response(JSON.stringify({ error: 'upstream_failed' }), { status: 502 }),
    );
    const n1 = new PushWakeNotifier({
      url: 'https://worker.example.com/v1/wake',
      token: SECRET_TOKEN,
      fetchImpl: fetch502,
    });
    expect(await n1.wake()).toBe(false);

    // Network error
    const fetchErr = vi.fn<typeof fetch>(async () => {
      throw new TypeError(`fetch failed with ${SECRET_TOKEN}`);
    });
    const n2 = new PushWakeNotifier({
      url: 'https://worker.example.com/v1/wake',
      token: SECRET_TOKEN,
      fetchImpl: fetchErr,
    });
    expect(await n2.wake()).toBe(false);

    // Timeout / abort
    vi.useFakeTimers();
    let aborted = false;
    const fetchSlow = vi.fn<typeof fetch>((_input, init) => {
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          aborted = true;
          reject(new DOMException('Aborted', 'AbortError'));
        });
      });
    });
    const n3 = new PushWakeNotifier({
      url: 'https://worker.example.com/v1/wake',
      token: SECRET_TOKEN,
      fetchImpl: fetchSlow,
      timeoutMs: 250,
    });
    const slowPromise = n3.wake();
    await vi.advanceTimersByTimeAsync(250);
    expect(aborted).toBe(true);
    expect(await slowPromise).toBe(false);

    for (const spy of consoleSpies) {
      expect(spy).not.toHaveBeenCalled();
    }
  });
});

describe('DaemonServer pushWake wiring', () => {
  it('invokes pushWake.wake() once per approval_requested event and ignores other events', async () => {
    const workspaceRoot = mkdtempSync(path.join(os.tmpdir(), 'agentd-push-srv-'));
    const store = new DaemonStore(':memory:');
    const supervisor = new Supervisor({
      store,
      workspaceRoots: [workspaceRoot],
      approvalTimeoutMs: 60_000,
    });

    const wakeSpy = vi.fn<() => Promise<boolean>>(async () => true);
    const server = new DaemonServer({
      store,
      supervisor,
      host: '127.0.0.1',
      port: 0,
      hostName: 'push-test-host',
      pushWake: { wake: wakeSpy },
    });

    cleanups.push(async () => {
      supervisor.stopAll();
      await server.stop();
      store.close();
      rmSync(workspaceRoot, { recursive: true, force: true });
    });

    await server.start();

    const thread = supervisor.createThread({
      title: 'Push Test Thread',
      provider: 'demo',
      cwd: workspaceRoot,
    });

    // Non-approval prompt emits assistant_delta only — should not wake
    supervisor.sendPrompt(thread.id, 'hello world');
    await new Promise((r) => setTimeout(r, 20));
    expect(wakeSpy).not.toHaveBeenCalled();

    // Bash prompt triggers policy ask -> approval_requested -> wakes once
    supervisor.sendPrompt(thread.id, 'bash: echo trigger-wake');
    await vi.waitFor(() => {
      expect(wakeSpy).toHaveBeenCalledTimes(1);
    });
  });

  it('does not crash or block when pushWake.wake() rejects or throws', async () => {
    const workspaceRoot = mkdtempSync(path.join(os.tmpdir(), 'agentd-push-err-'));
    const store = new DaemonStore(':memory:');
    const supervisor = new Supervisor({
      store,
      workspaceRoots: [workspaceRoot],
      approvalTimeoutMs: 60_000,
    });

    const wakeSpy = vi
      .fn<() => Promise<boolean>>()
      .mockImplementationOnce(() => Promise.reject(new Error('boom async')))
      .mockImplementationOnce(() => {
        throw new Error('boom sync');
      });

    const server = new DaemonServer({
      store,
      supervisor,
      host: '127.0.0.1',
      port: 0,
      pushWake: { wake: wakeSpy },
    });

    cleanups.push(async () => {
      supervisor.stopAll();
      await server.stop();
      store.close();
      rmSync(workspaceRoot, { recursive: true, force: true });
    });

    await server.start();

    const thread1 = supervisor.createThread({
      title: 'Push Error Thread 1',
      provider: 'demo',
      cwd: workspaceRoot,
    });
    const thread2 = supervisor.createThread({
      title: 'Push Error Thread 2',
      provider: 'demo',
      cwd: workspaceRoot,
    });

    supervisor.sendPrompt(thread1.id, 'bash: echo one');
    supervisor.sendPrompt(thread2.id, 'bash: echo two');

    await vi.waitFor(() => {
      expect(wakeSpy).toHaveBeenCalledTimes(2);
    });
    expect(store.pendingApprovals(thread1.id).length).toBe(1);
    expect(store.pendingApprovals(thread2.id).length).toBe(1);
  });
});

describe('agentd CLI push wake configuration', () => {
  const SECRET_TOKEN = 'cli-secret-push-token-0123456789abcdef';

  it('fails closed when --push-url or HEXTRAIL_PUSH_WORKER_URL is set without a token', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'agentd-cli-push-'));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    const dbPath = path.join(dir, 'agentd.db');

    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    const codeFlag = await runCli([
      'start',
      '--port',
      '0',
      '--db',
      dbPath,
      '--push-url',
      'https://worker.example.com/v1/wake',
    ]);
    expect(codeFlag).toBe(1);
    expect(errSpy).toHaveBeenCalled();

    errSpy.mockClear();
    process.env['HEXTRAIL_PUSH_WORKER_URL'] = 'https://worker.example.com/v1/wake';
    const codeEnv = await runCli(['start', '--port', '0', '--db', dbPath]);
    expect(codeEnv).toBe(1);
    expect(errSpy).toHaveBeenCalled();
  });

  it('fails closed on invalid push URL without leaking token', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'agentd-cli-push-bad-'));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    const dbPath = path.join(dir, 'agentd.db');

    const errLogs: string[] = [];
    vi.spyOn(console, 'error').mockImplementation((...args) => {
      errLogs.push(args.join(' '));
    });

    const code = await runCli([
      'start',
      '--port',
      '0',
      '--db',
      dbPath,
      '--push-url',
      'http://insecure.example.com/v1/wake',
      '--push-token',
      SECRET_TOKEN,
    ]);
    expect(code).toBe(1);
    expect(errLogs.length).toBeGreaterThan(0);
    expect(errLogs.join('\n')).not.toContain(SECRET_TOKEN);
  });

  it('starts cleanly with env vars and never prints the push token', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'agentd-cli-push-ok-'));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    const dbPath = path.join(dir, 'agentd.db');

    const logs: string[] = [];
    const errLogs: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((...args) => {
      logs.push(args.join(' '));
    });
    vi.spyOn(console, 'error').mockImplementation((...args) => {
      errLogs.push(args.join(' '));
    });

    process.env['HEXTRAIL_PUSH_WORKER_URL'] = 'https://worker.example.com/v1/wake';
    process.env['HEXTRAIL_PUSH_WORKER_TOKEN'] = SECRET_TOKEN;

    const ac = new AbortController();
    const startPromise = runCli(['start', '--port', '0', '--db', dbPath, '--no-tls'], ac.signal);

    await vi.waitFor(() => {
      expect(logs.some((l) => l.includes('agentd listening on http://127.0.0.1:'))).toBe(true);
    });
    ac.abort();
    expect(await startPromise).toBe(0);

    const allOutput = [...logs, ...errLogs].join('\n');
    expect(allOutput).not.toContain(SECRET_TOKEN);
  });
});
