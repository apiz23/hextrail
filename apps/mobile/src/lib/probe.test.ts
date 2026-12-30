import { describe, expect, it } from 'vitest';
import { probeDaemonEndpoints, ProbeError, type ProbeFetchFn } from './probe.js';

const EXPECTED_FP = `sha256:${'a'.repeat(42)}A`;
const WRONG_FP = `sha256:${'b'.repeat(42)}E`;

describe('dual-probe', () => {
  it('prefers verified SPKI endpoint over faster unverified endpoint', async () => {
    let tick = 1000;
    const probeFn: ProbeFetchFn = async (_url, { kind }) => {
      if (kind === 'lan') {
        tick += 5;
        return { ok: true, status: 401 }; // unverified
      }
      tick += 40;
      return { ok: true, status: 401, spkiFp: EXPECTED_FP }; // verified
    };

    const result = await probeDaemonEndpoints({
      tsUrl: 'https://100.88.12.4:8443',
      lanUrl: 'https://192.168.1.20:8443',
      expectedSpkiFp: EXPECTED_FP,
      probeFn,
      now: () => tick,
    });

    expect(result.kind).toBe('tailscale');
    expect(result.verifiedSpki).toBe(true);
    expect(result.attempts).toHaveLength(2);
  });

  it('fails closed on SPKI fingerprint mismatch and falls back to verified peer', async () => {
    const probeFn: ProbeFetchFn = async (_url, { kind }) => {
      if (kind === 'lan') {
        return { ok: true, status: 200, spkiFp: WRONG_FP };
      }
      return { ok: true, status: 401, spkiFp: EXPECTED_FP };
    };

    const result = await probeDaemonEndpoints({
      tsUrl: 'https://100.88.12.4:8443',
      lanUrl: 'https://mbp.local:8443',
      expectedSpkiFp: EXPECTED_FP,
      probeFn,
    });

    expect(result.kind).toBe('tailscale');
    const lanAttempt = result.attempts.find((a) => a.kind === 'lan');
    expect(lanAttempt?.ok).toBe(false);
    expect(lanAttempt?.error).toMatch(/mismatch/i);
  });

  it('aborts hung LAN probe on timeout and selects reachable Tailscale endpoint', async () => {
    const probeFn: ProbeFetchFn = async (_url, { kind, signal }) => {
      if (kind === 'lan') {
        return new Promise((_resolve, reject) => {
          signal.addEventListener('abort', () => {
            reject(new Error('Aborted'));
          });
        });
      }
      return { ok: true, status: 401, spkiFp: EXPECTED_FP };
    };

    const result = await probeDaemonEndpoints({
      tsUrl: 'https://100.88.12.4:8443',
      lanUrl: 'https://192.168.1.50:8443',
      expectedSpkiFp: EXPECTED_FP,
      timeoutMs: 40,
      probeFn,
    });

    expect(result.kind).toBe('tailscale');
    expect(result.verifiedSpki).toBe(true);
    const lanAttempt = result.attempts.find((a) => a.kind === 'lan');
    expect(lanAttempt?.ok).toBe(false);
    expect(lanAttempt?.error).toContain('Timed out');
  });

  it('prefers LAN when both endpoints are verified with equal latency', async () => {
    const probeFn: ProbeFetchFn = async () => ({
      ok: true,
      status: 401,
      spkiFp: EXPECTED_FP,
    });

    const result = await probeDaemonEndpoints({
      tsUrl: 'https://100.88.12.4:8443',
      lanUrl: 'https://mbp.local:8443',
      expectedSpkiFp: EXPECTED_FP,
      probeFn,
      now: () => 5000,
    });

    expect(result.kind).toBe('lan');
    expect(result.url).toBe('https://mbp.local:8443');
  });

  it('probes once and reports LAN when both URLs are the same address', async () => {
    const result = await probeDaemonEndpoints({
      tsUrl: 'https://192.168.1.20:8443/',
      lanUrl: 'https://192.168.1.20:8443',
      expectedSpkiFp: EXPECTED_FP,
      probeFn: async () => ({ ok: true, status: 401, spkiFp: EXPECTED_FP }),
    });

    expect(result.kind).toBe('lan');
    expect(result.attempts).toHaveLength(1);
  });

  it('throws ProbeError when all endpoints fail or SPKI mismatches', async () => {
    const probeFn: ProbeFetchFn = async () => ({
      ok: true,
      status: 200,
      spkiFp: WRONG_FP,
    });

    await expect(
      probeDaemonEndpoints({
        tsUrl: 'https://100.88.12.4:8443',
        lanUrl: 'https://mbp.local:8443',
        expectedSpkiFp: EXPECTED_FP,
        probeFn,
      }),
    ).rejects.toThrow(ProbeError);
  });

  it('rejects non-https URLs and malformed expectedSpkiFp', async () => {
    await expect(
      probeDaemonEndpoints({
        tsUrl: 'http://100.88.12.4:8443',
        expectedSpkiFp: EXPECTED_FP,
      }),
    ).rejects.toThrow(ProbeError);

    await expect(
      probeDaemonEndpoints({
        tsUrl: 'https://100.88.12.4:8443',
        expectedSpkiFp: 'sha256:bad',
      }),
    ).rejects.toThrow(ProbeError);
  });
});
