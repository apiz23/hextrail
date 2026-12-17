import { describe, expect, it } from 'vitest';
import {
  compareSpkiFingerprint,
  encodePairingUri,
  isValidSpkiFingerprint,
  parsePairingUri,
} from './pairing-uri.js';

const VALID_FP = `sha256:${'a'.repeat(42)}A`;
const OTHER_FP = `sha256:${'a'.repeat(42)}E`;
const TOKEN_A = 'abc123_DEF-456_0123456789abcdefghijkl';
const TOKEN_B = 'tok_9876543210-AZ_0123456789abcdefghijkl';

describe('pairing-uri', () => {
  it('parses a valid t3pair://v1 URI with ts and lan URLs', () => {
    const uri =
      `t3pair://v1?ts=${encodeURIComponent('https://100.88.12.4:8443')}` +
      `&lan=${encodeURIComponent('https://mbp.local:8443')}` +
      `&fp=${encodeURIComponent(VALID_FP)}&tok=${TOKEN_A}`;

    const parsed = parsePairingUri(uri);
    expect(parsed).toEqual({
      tsUrl: 'https://100.88.12.4:8443',
      lanUrl: 'https://mbp.local:8443',
      spkiFp: VALID_FP,
      pairToken: TOKEN_A,
    });
  });

  it('parses a valid URI without lan and round-trips via encodePairingUri', () => {
    const payload = {
      tsUrl: 'https://100.64.1.2:8443',
      spkiFp: VALID_FP,
      pairToken: TOKEN_B,
    };
    const encoded = encodePairingUri(payload);
    expect(encoded.startsWith('t3pair://v1?')).toBe(true);
    expect(parsePairingUri(encoded)).toEqual(payload);
  });

  it('rejects non-https ts or lan endpoints', () => {
    const httpTs = `t3pair://v1?ts=http://100.88.12.4:8443&fp=${VALID_FP}&tok=abc`;
    expect(() => parsePairingUri(httpTs)).toThrow(/https:/);

    const httpLan =
      `t3pair://v1?ts=https://100.88.12.4:8443&lan=http://192.168.1.5:8443&fp=${VALID_FP}&tok=abc`;
    expect(() => parsePairingUri(httpLan)).toThrow(/https:/);

    const emptyLan = `t3pair://v1?ts=https://100.88.12.4:8443&lan=&fp=${VALID_FP}&tok=abc`;
    expect(() => parsePairingUri(emptyLan)).toThrow(/lan/);
  });

  it('rejects invalid schemes, hosts, paths, fragments, fingerprints, and tokens', () => {
    const badCases = [
      '',
      'not a url',
      ` https://example.com `,
      `https://v1?ts=https://100.64.0.1:8443&fp=${VALID_FP}&tok=abc`,
      `t3pair://v2?ts=https://100.64.0.1:8443&fp=${VALID_FP}&tok=abc`,
      `t3pair://v1/extra?ts=https://100.64.0.1:8443&fp=${VALID_FP}&tok=abc`,
      `t3pair://v1?ts=https://100.64.0.1:8443&fp=${VALID_FP}&tok=abc#frag`,
      `t3pair://v1?fp=${VALID_FP}&tok=abc`,
      `t3pair://v1?ts=https://user:pass@100.64.0.1:8443&fp=${VALID_FP}&tok=abc`,
      `t3pair://v1?ts=https://100.64.0.1:8443&fp=sha256:short&tok=abc`,
      `t3pair://v1?ts=https://100.64.0.1:8443&fp=sha256:${'A'.repeat(64)}&tok=abc`,
      `t3pair://v1?ts=https://100.64.0.1:8443&fp=md5:${'a'.repeat(64)}&tok=abc`,
      `t3pair://v1?ts=https://100.64.0.1:8443&fp=${VALID_FP}`,
      `t3pair://v1?ts=https://100.64.0.1:8443&fp=${VALID_FP}&tok=`,
      `t3pair://v1?ts=https://100.64.0.1:8443&fp=${VALID_FP}&tok=has%20space`,
      ` t3pair://v1?ts=https://100.64.0.1:8443&fp=${VALID_FP}&tok=abc`,
    ];

    for (const uri of badCases) {
      expect(() => parsePairingUri(uri), `Expected rejection for: ${uri}`).toThrow();
    }
  });

  it('validates and compares SPKI fingerprints fail-closed', () => {
    expect(isValidSpkiFingerprint(VALID_FP)).toBe(true);
    expect(isValidSpkiFingerprint(`sha256:${'A'.repeat(64)}`)).toBe(false);
    expect(isValidSpkiFingerprint(`sha256:${'a'.repeat(42)}B`)).toBe(false);
    expect(isValidSpkiFingerprint('sha256:1234')).toBe(false);

    expect(compareSpkiFingerprint(VALID_FP, VALID_FP)).toBe(true);
    expect(compareSpkiFingerprint(VALID_FP, OTHER_FP)).toBe(false);
    expect(compareSpkiFingerprint('bad', VALID_FP)).toBe(false);
    expect(compareSpkiFingerprint(VALID_FP, 'bad')).toBe(false);
  });
});
