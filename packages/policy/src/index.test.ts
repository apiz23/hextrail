import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  actionHash,
  evaluatePolicy,
  isWithin,
  redactSecrets,
  type PolicyConfig,
  type PolicyRequest,
} from './index.js';

const IS_WIN32 = process.platform === 'win32';

describe('isWithin — workspace containment & path-escape suite', () => {
  let tmpBase = '';
  let workspaceDir = '';
  let insideSubDir = '';
  let outsideDir = '';
  let outsideDeepDir = '';
  let escapeJunction = '';
  let insideJunction = '';
  let escapeDeepJunction = '';
  let supportsFileSymlink = false;
  let danglingOutsideLink = '';
  let loopLinkA = '';

  beforeAll(() => {
    tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'hextrail-policy-test-'));
    workspaceDir = path.join(tmpBase, 'workspace');
    insideSubDir = path.join(workspaceDir, 'packages', 'app');
    outsideDir = path.join(tmpBase, 'outside');
    outsideDeepDir = path.join(outsideDir, 'deep');

    fs.mkdirSync(insideSubDir, { recursive: true });
    fs.mkdirSync(outsideDeepDir, { recursive: true });
    fs.writeFileSync(path.join(insideSubDir, 'index.ts'), 'export const ok = true;\n');
    fs.writeFileSync(path.join(outsideDir, 'secret.txt'), 'TOP_SECRET\n');

    // Directory link: NTFS junction on Windows (works without admin/Dev Mode), dir symlink on POSIX
    const dirLinkType = IS_WIN32 ? 'junction' : 'dir';
    escapeJunction = path.join(workspaceDir, 'link-outside');
    fs.symlinkSync(outsideDir, escapeJunction, dirLinkType);

    insideJunction = path.join(workspaceDir, 'link-inside');
    fs.symlinkSync(insideSubDir, insideJunction, dirLinkType);

    escapeDeepJunction = path.join(workspaceDir, 'link-outside-deep');
    fs.symlinkSync(outsideDeepDir, escapeDeepJunction, dirLinkType);

    // Optional file/dangling/loop symlinks (always works on POSIX; works on Windows with Dev Mode)
    try {
      danglingOutsideLink = path.join(workspaceDir, 'dangling-outside');
      fs.symlinkSync(path.join(outsideDir, 'does-not-exist.txt'), danglingOutsideLink, 'file');

      loopLinkA = path.join(workspaceDir, 'loop-a');
      const loopLinkB = path.join(workspaceDir, 'loop-b');
      fs.symlinkSync(loopLinkB, loopLinkA, 'file');
      fs.symlinkSync(loopLinkA, loopLinkB, 'file');
      supportsFileSymlink = true;
    } catch {
      supportsFileSymlink = false;
    }
  });

  afterAll(() => {
    fs.rmSync(tmpBase, { recursive: true, force: true });
  });

  it('allows root itself, existing descendants, and nonexistent trailing paths (graceful ENOENT)', () => {
    expect(isWithin(workspaceDir, workspaceDir)).toBe(true);
    expect(isWithin(workspaceDir, insideSubDir)).toBe(true);
    expect(isWithin(workspaceDir, path.join(insideSubDir, 'index.ts'))).toBe(true);
    expect(isWithin(workspaceDir, 'packages/app/index.ts')).toBe(true);
    expect(isWithin(workspaceDir, path.join(workspaceDir, 'new-dir', 'nested', 'new-file.ts'))).toBe(true);
    expect(isWithin(workspaceDir, path.join(workspaceDir, 'packages', 'app', '..', 'sibling.ts'))).toBe(true);
  });

  it('blocks ../ traversal, prefix collisions, and absolute outside paths', () => {
    expect(isWithin(workspaceDir, outsideDir)).toBe(false);
    expect(isWithin(workspaceDir, path.join(outsideDir, 'secret.txt'))).toBe(false);
    expect(isWithin(workspaceDir, '../outside/secret.txt')).toBe(false);
    expect(isWithin(workspaceDir, path.join(workspaceDir, '..', 'outside', 'secret.txt'))).toBe(false);
    expect(isWithin(workspaceDir, path.join(insideSubDir, '..', '..', '..', 'outside'))).toBe(false);
    // Prefix collision: workspace2 must NOT match workspace
    expect(isWithin(workspaceDir, `${workspaceDir}2`)).toBe(false);
    expect(isWithin(workspaceDir, `${workspaceDir}-extra/file.ts`)).toBe(false);
    expect(isWithin(workspaceDir, '/etc/passwd')).toBe(false);
  });

  it('rejects symlink/junction escape while allowing symlinks targeting inside the workspace', () => {
    expect(isWithin(workspaceDir, escapeJunction)).toBe(false);
    expect(isWithin(workspaceDir, path.join(escapeJunction, 'secret.txt'))).toBe(false);
    // Nonexistent file behind an escaping symlink must STILL be denied
    expect(isWithin(workspaceDir, path.join(escapeJunction, 'future-dir', 'new.txt'))).toBe(false);
    // Symlink followed by `..` must resolve symlink BEFORE applying `..`
    // (concatenate raw path without path.join, since path.join collapses `..` lexically)
    expect(isWithin(workspaceDir, `${escapeDeepJunction}${path.sep}..${path.sep}secret.txt`)).toBe(false);
    expect(isWithin(workspaceDir, 'link-outside-deep/../secret.txt')).toBe(false);

    // Symlink staying inside workspace is allowed
    expect(isWithin(workspaceDir, insideJunction)).toBe(true);
    expect(isWithin(workspaceDir, path.join(insideJunction, 'index.ts'))).toBe(true);
    expect(isWithin(workspaceDir, path.join(insideJunction, 'future.ts'))).toBe(true);

    if (supportsFileSymlink) {
      expect(isWithin(workspaceDir, danglingOutsideLink)).toBe(false);
      expect(isWithin(workspaceDir, loopLinkA)).toBe(false);
    }
  });

  it('fails closed on empty strings and null bytes', () => {
    expect(isWithin('', workspaceDir)).toBe(false);
    expect(isWithin(workspaceDir, '')).toBe(false);
    expect(isWithin(workspaceDir, `${workspaceDir}\0/index.ts`)).toBe(false);
    expect(isWithin(`${workspaceDir}\0`, workspaceDir)).toBe(false);
  });

  it.runIf(IS_WIN32)('handles Windows drive letters, case-insensitivity, mixed slashes, extended prefixes, and UNC paths', () => {
    const lowerRoot = workspaceDir.toLowerCase();
    const upperTarget = path.join(insideSubDir, 'INDEX.TS').toUpperCase();
    const forwardSlashes = path.join(insideSubDir, 'index.ts').replace(/\\/g, '/');

    expect(isWithin(lowerRoot, upperTarget)).toBe(true);
    expect(isWithin(workspaceDir.toUpperCase(), path.join(lowerRoot, 'packages', 'app'))).toBe(true);
    expect(isWithin(workspaceDir, forwardSlashes)).toBe(true);

    // Different drive letter must fail
    const otherDrive = workspaceDir.toLowerCase().startsWith('c:') ? 'D:' : 'C:';
    expect(isWithin(workspaceDir, `${otherDrive}${workspaceDir.slice(2)}`)).toBe(false);

    // Extended-length \\?\ prefix normalized safely
    expect(isWithin(workspaceDir, `\\\\?\\${path.join(insideSubDir, 'index.ts')}`)).toBe(true);
    expect(isWithin(workspaceDir, `\\\\?\\${path.join(outsideDir, 'secret.txt')}`)).toBe(false);

    // Raw NT device namespaces must fail closed
    expect(isWithin(workspaceDir, '\\\\.\\PhysicalDrive0')).toBe(false);
    expect(isWithin(workspaceDir, '\\\\?\\GLOBALROOT\\Device\\Harddisk0')).toBe(false);

    // UNC paths: same share case-insensitive allowed; traversal or different host/share denied
    expect(isWithin('\\\\filesrv\\repo\\project', '\\\\FILESRV\\REPO\\project\\src\\a.ts')).toBe(true);
    expect(isWithin('\\\\filesrv\\repo\\project', '\\\\filesrv\\repo\\project\\..\\secret')).toBe(false);
    expect(isWithin('\\\\filesrv\\repo\\project', '\\\\filesrv\\other\\project\\src\\a.ts')).toBe(false);
    expect(isWithin('\\\\filesrv\\repo\\project', '\\\\other\\repo\\project\\src\\a.ts')).toBe(false);
    expect(isWithin(workspaceDir, '\\\\filesrv\\repo\\project\\src\\a.ts')).toBe(false);
  });
});

describe('evaluatePolicy — containment, rule precedence, and builtin defaults', () => {
  let tmpBase = '';
  let workspaceDir = '';
  let subDir = '';
  let outsideDir = '';
  let escapeLink = '';

  beforeAll(() => {
    tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'hextrail-policy-eval-'));
    workspaceDir = path.join(tmpBase, 'repo');
    subDir = path.join(workspaceDir, 'src');
    outsideDir = path.join(tmpBase, 'outside');
    fs.mkdirSync(subDir, { recursive: true });
    fs.mkdirSync(outsideDir, { recursive: true });
    fs.writeFileSync(path.join(subDir, 'app.ts'), 'console.log("hi");\n');
    fs.writeFileSync(path.join(outsideDir, 'secrets.env'), 'SECRET=1\n');

    escapeLink = path.join(workspaceDir, 'escape');
    fs.symlinkSync(outsideDir, escapeLink, IS_WIN32 ? 'junction' : 'dir');
  });

  afterAll(() => {
    fs.rmSync(tmpBase, { recursive: true, force: true });
  });

  it('implements pinned Agent B builtin defaults (read-only allow, bash/shell ask, unknown ask)', () => {
    const cfg: PolicyConfig = { workspaceRoots: [workspaceDir] };

    for (const tool of ['read', 'glob', 'grep', 'ls', 'view']) {
      const outcome = evaluatePolicy(
        { tool, inputJson: JSON.stringify({ path: 'src/app.ts' }), cwd: workspaceDir },
        cfg,
      );
      expect(outcome.decision).toBe('allow');
      expect(outcome.risk).toBe('low');
      expect(outcome.ruleId).toBe('read-only');
    }

    for (const tool of ['bash', 'shell']) {
      const safeCmd = evaluatePolicy(
        { tool, inputJson: JSON.stringify({ cmd: 'pnpm test' }), cwd: workspaceDir },
        cfg,
      );
      expect(safeCmd.decision).toBe('ask');
      expect(safeCmd.risk).toBe('medium');
      expect(safeCmd.ruleId).toBe('exec-ask');

      const destructiveCmd = evaluatePolicy(
        { tool, inputJson: JSON.stringify({ cmd: 'rm -rf dist' }), cwd: workspaceDir },
        cfg,
      );
      expect(destructiveCmd.decision).toBe('ask');
      expect(destructiveCmd.risk).toBe('high');
      expect(destructiveCmd.ruleId).toBe('exec-ask');
    }

    const unknownTool = evaluatePolicy(
      { tool: 'deploy_prod', inputJson: JSON.stringify({ env: 'staging' }), cwd: workspaceDir },
      cfg,
    );
    expect(unknownTool.decision).toBe('ask');
    expect(unknownTool.ruleId).toBe('default-ask');
  });

  it('enforces explicit cfg.rules precedence (first match wins) before builtin defaults', () => {
    const cfg: PolicyConfig = {
      workspaceRoots: [workspaceDir],
      rules: [
        { id: 'deny-env-read', tool: 'read', match: '\\.env', decision: 'deny', risk: 'high' },
        { id: 'allow-git-status', tool: 'bash', match: '"git status"', decision: 'allow', risk: 'low' },
        { id: 'deny-force-push', tool: 'bash', match: '--force', decision: 'deny', risk: 'high' },
        { id: 'allow-all-bash', tool: 'bash', decision: 'allow', risk: 'low' },
        { id: 'catch-all-deny', tool: '*', decision: 'deny', risk: 'high' },
      ],
    };

    expect(
      evaluatePolicy({ tool: 'read', inputJson: '{"path":".env"}', cwd: workspaceDir }, cfg),
    ).toMatchObject({ decision: 'deny', risk: 'high', ruleId: 'deny-env-read' });

    expect(
      evaluatePolicy({ tool: 'bash', inputJson: '{"cmd":"git status"}', cwd: workspaceDir }, cfg),
    ).toMatchObject({ decision: 'allow', risk: 'low', ruleId: 'allow-git-status' });

    // First match wins: deny-force-push beats allow-all-bash
    expect(
      evaluatePolicy({ tool: 'bash', inputJson: '{"cmd":"git push --force"}', cwd: workspaceDir }, cfg),
    ).toMatchObject({ decision: 'deny', risk: 'high', ruleId: 'deny-force-push' });

    // Non-matching bash hits allow-all-bash before catch-all-deny
    expect(
      evaluatePolicy({ tool: 'bash', inputJson: '{"cmd":"echo ok"}', cwd: workspaceDir }, cfg),
    ).toMatchObject({ decision: 'allow', ruleId: 'allow-all-bash' });

    // Unknown tool hits wildcard catch-all-deny
    expect(
      evaluatePolicy({ tool: 'custom', inputJson: '{}', cwd: workspaceDir }, cfg),
    ).toMatchObject({ decision: 'deny', ruleId: 'catch-all-deny' });
  });

  it('fails closed on invalid rule regex instead of throwing', () => {
    const cfg: PolicyConfig = {
      workspaceRoots: [workspaceDir],
      rules: [{ id: 'broken-rule', tool: 'read', match: '[unclosed', decision: 'allow', risk: 'low' }],
    };
    const outcome = evaluatePolicy(
      { tool: 'read', inputJson: '{"path":"src/app.ts"}', cwd: workspaceDir },
      cfg,
    );
    expect(outcome.decision).toBe('deny');
    expect(outcome.risk).toBe('high');
    expect(outcome.ruleId).toBe('broken-rule');
  });

  it('denies path escapes even when an explicit wildcard allow rule is configured', () => {
    const permissiveCfg: PolicyConfig = {
      workspaceRoots: [workspaceDir],
      rules: [{ id: 'allow-everything', tool: '*', decision: 'allow', risk: 'low' }],
    };

    // Relative cwd
    expect(
      evaluatePolicy({ tool: 'read', inputJson: '{"path":"app.ts"}', cwd: 'relative/path' }, permissiveCfg),
    ).toMatchObject({ decision: 'deny', ruleId: 'cwd-not-absolute' });

    // Empty workspaceRoots fails closed
    expect(
      evaluatePolicy({ tool: 'read', inputJson: '{"path":"src/app.ts"}', cwd: workspaceDir }, { workspaceRoots: [] }),
    ).toMatchObject({ decision: 'deny', ruleId: 'path-escape' });

    // cwd outside workspace
    expect(
      evaluatePolicy({ tool: 'read', inputJson: '{"path":"secrets.env"}', cwd: outsideDir }, permissiveCfg),
    ).toMatchObject({ decision: 'deny', ruleId: 'path-escape' });

    // Explicit path escape via ../, absolute path, home tilde, symlink/junction, symlink/..
    const escapeInputs = [
      JSON.stringify({ path: '../outside/secrets.env' }),
      JSON.stringify({ file_path: path.join(outsideDir, 'secrets.env') }),
      JSON.stringify({ paths: ['src/app.ts', '../../outside/secrets.env'] }),
      JSON.stringify({ path: '~/secrets.txt' }),
      JSON.stringify({ path: 'escape/secrets.env' }),
      JSON.stringify({ path: 'escape/../outside/secrets.env' }),
      JSON.stringify({ cmd: 'cat ../outside/secrets.env' }),
      JSON.stringify({ cmd: 'cat ./escape/secrets.env' }),
      JSON.stringify({ cmd: `cat "${path.join(outsideDir, 'secrets.env')}"` }),
      JSON.stringify({ cmd: 'cat /etc/passwd' }),
      '{"path":"src/app.ts\0"}',
    ];

    for (const inputJson of escapeInputs) {
      const outcome = evaluatePolicy({ tool: 'read', inputJson, cwd: workspaceDir }, permissiveCfg);
      expect(outcome.decision, `expected deny for ${inputJson}`).toBe('deny');
      expect(outcome.ruleId).toBe('path-escape');
    }
  });

  it('does not false-positive on safe relative ../ inside workspace, git refs, or URLs', () => {
    const cfg: PolicyConfig = { workspaceRoots: [workspaceDir] };

    // ../app.ts from repo/src stays inside repo
    expect(
      evaluatePolicy({ tool: 'read', inputJson: '{"path":"../src/app.ts"}', cwd: subDir }, cfg).decision,
    ).toBe('allow');

    // git diff main..HEAD and HEAD~1 are not filesystem escapes
    expect(
      evaluatePolicy({ tool: 'bash', inputJson: '{"cmd":"git diff main..HEAD && git log HEAD~1"}', cwd: workspaceDir }, cfg).decision,
    ).toBe('ask');

    // URLs in commands are not filesystem escapes
    expect(
      evaluatePolicy({ tool: 'bash', inputJson: '{"cmd":"curl https://example.com/api/v1/status"}', cwd: workspaceDir }, cfg).decision,
    ).toBe('ask');
  });
});

// Assembled at runtime so secret scanners never see a contiguous token literal.
const SLACK_BOT_TOKEN = ['xoxb', '123456789012', '1234567890123', 'abcdefghijklmnopqrstuvwx'].join('-');
const SLACK_ROTATING_TOKEN = ['xoxe', ['xoxp', '1', 'Mi0yLTEyMzQ1Njc4OTAxMi1hYmNkZWZnaGlqa2xtbm9w'].join('-')].join('.');

describe('redactSecrets — corpus, safety, and linear-time cap', () => {
  it('redacts every secret family in the corpus', () => {
    const rsaKey = [
      '-----BEGIN RSA PRIVATE KEY-----',
      'MIIEowIBAAKCAQEA0Z3VS5JJcds3xfn/ygWyF8PbnGy0AHB7M',
      '1234567890abcdefghijklmnopqrstuvwxyzABCDEF==',
      '-----END RSA PRIVATE KEY-----',
    ].join('\n');

    const opensshKey = [
      '-----BEGIN OPENSSH PRIVATE KEY-----',
      'b3BlbnNzaC1rZXktdjEAAAAABG5vbmUAAAAEbm9uZQAAAAAAAAAB',
      '-----END OPENSSH PRIVATE KEY-----',
    ].join('\n');

    const truncatedKey = [
      '-----BEGIN PRIVATE KEY-----',
      'MIIEvgIBADANBgkqhkiG9w0BAQEFAASCBKgwggSkAgEAAoIBAQC',
      'next line after blank line:',
      '',
      'safe trailing text',
    ].join('\n');

    const corpus: Array<{ name: string; input: string; secret: string; marker: string }> = [
      {
        name: 'Anthropic API key',
        input: 'ANTHROPIC_API_KEY=sk-ant-api03-abcdefghijklmnopqrstuvwxyz123456',
        secret: 'sk-ant-api03-abcdefghijklmnopqrstuvwxyz123456',
        marker: '[REDACTED:anthropic-key]',
      },
      {
        name: 'OpenAI project key',
        input: 'OPENAI_API_KEY=sk-proj-abcdefghijklmnopqrstuvwxyz1234567890',
        secret: 'sk-proj-abcdefghijklmnopqrstuvwxyz1234567890',
        marker: '[REDACTED:openai-key]',
      },
      {
        name: 'GitHub classic token',
        input: 'token=ghp_1234567890abcdef1234567890abcdef1234',
        secret: 'ghp_1234567890abcdef1234567890abcdef1234',
        marker: '[REDACTED:github-token]',
      },
      {
        name: 'GitHub fine-grained PAT',
        input: 'GH_TOKEN=github_pat_11ABCDEFG0123456789_abcdefghijklmnopqrstuvwxyz1234567890',
        secret: 'github_pat_11ABCDEFG0123456789_abcdefghijklmnopqrstuvwxyz1234567890',
        marker: '[REDACTED:github-token]',
      },
      {
        name: 'Slack bot token',
        // Built at runtime: literal would trip GitHub push protection (fake, but scanner-realistic).
        input: `SLACK=${SLACK_BOT_TOKEN}`,
        secret: SLACK_BOT_TOKEN,
        marker: '[REDACTED:slack-token]',
      },
      {
        name: 'Slack rotating token',
        input: `SLACK=${SLACK_ROTATING_TOKEN}`,
        secret: SLACK_ROTATING_TOKEN,
        marker: '[REDACTED:slack-token]',
      },
      {
        name: 'AWS access key',
        input: 'AWS_ACCESS_KEY_ID=AKIAIOSFODNN7EXAMPLE',
        secret: 'AKIAIOSFODNN7EXAMPLE',
        marker: '[REDACTED:aws-key]',
      },
      {
        name: 'Google AIza API key',
        input: 'GOOGLE_API_KEY=AIzaSyDaGmWKa4JsXZ-HjGw7ISLn_3namBGewQe',
        secret: 'AIzaSyDaGmWKa4JsXZ-HjGw7ISLn_3namBGewQe',
        marker: '[REDACTED:google-key]',
      },
      {
        name: 'JWT',
        input: 'jwt=eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U',
        secret: 'dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U',
        marker: '[REDACTED:jwt]',
      },
      {
        name: 'RSA private key',
        input: `before\n${rsaKey}\nafter`,
        secret: 'MIIEowIBAAKCAQEA0Z3VS5JJcds3xfn',
        marker: '[REDACTED:private-key]',
      },
      {
        name: 'OpenSSH private key',
        input: `key:\n${opensshKey}\ndone`,
        secret: 'b3BlbnNzaC1rZXktdjEAAAAABG5vbmUAAAAEbm9uZQAAAAAAAAAB',
        marker: '[REDACTED:private-key]',
      },
      {
        name: 'Unclosed private key block',
        input: truncatedKey,
        secret: 'MIIEvgIBADANBgkqhkiG9w0BAQEFAASCBKgwggSkAgEAAoIBAQC',
        marker: '[REDACTED:private-key]',
      },
      {
        name: 'Postgres connection string',
        input: 'DATABASE_URL=postgres://appuser:Sup3rS3cretP@ss@db.internal:5432/prod',
        secret: 'Sup3rS3cret',
        marker: 'postgres://appuser:[REDACTED:password]@',
      },
      {
        name: 'Redis password-only connection string',
        input: 'REDIS_URL=rediss://:my-redis-secret-999@cache.internal:6379/0',
        secret: 'my-redis-secret-999',
        marker: 'rediss://:[REDACTED:password]@',
      },
      {
        name: 'MongoDB SRV connection string',
        input: 'MONGO=mongodb+srv://admin:hunt3r2Secret@cluster0.example.net/app',
        secret: 'hunt3r2Secret',
        marker: 'mongodb+srv://admin:[REDACTED:password]@',
      },
      {
        name: 'Authorization Bearer header',
        input: 'Authorization: Bearer tok_opaque_0123456789abcdef0123456789',
        secret: 'tok_opaque_0123456789abcdef0123456789',
        marker: '[REDACTED:bearer-token]',
      },
      {
        name: 'JSON Authorization header',
        input: '{"authorization": "Bearer abcdefghijklmnopqrstuvwxyz012345"}',
        secret: 'abcdefghijklmnopqrstuvwxyz012345',
        marker: '[REDACTED:bearer-token]',
      },
      {
        name: 'Authorization Basic header',
        input: 'Proxy-Authorization: Basic dXNlcjpzdXBlcnNlY3JldHBhc3N3b3Jk',
        secret: 'dXNlcjpzdXBlcnNlY3JldHBhc3N3b3Jk',
        marker: '[REDACTED:bearer-token]',
      },
    ];

    for (const tc of corpus) {
      const redacted = redactSecrets(tc.input);
      expect(redacted, tc.name).toContain(tc.marker);
      expect(redacted, tc.name).not.toContain(tc.secret);
    }
  });

  it('preserves benign text and public PEM blocks', () => {
    const publicKey = '-----BEGIN PUBLIC KEY-----\nMFwwDQYJKoZIhvcNAQEBBQAD\n-----END PUBLIC KEY-----';
    const benign = `Running vitest on https://example.com/docs/guide.html\n${publicKey}`;
    expect(redactSecrets(benign)).toBe(benign);
  });

  it('never throws on odd, binary, null-byte, unpaired-surrogate, or non-string runtime inputs', () => {
    const oddInputs = [
      '',
      '\0\x01\x02\x03\xff\xfe',
      'unpaired \uD800 surrogate \uDC00 test sk-ant-1234567890abcdef',
      undefined as unknown as string,
      null as unknown as string,
      12345 as unknown as string,
    ];
    for (const input of oddInputs) {
      expect(() => redactSecrets(input)).not.toThrow();
    }
    expect(redactSecrets('bad \uD800 sk-ant-1234567890abcdef')).toContain('[REDACTED:anthropic-key]');
  });

  it('stays strictly linear-time on adversarial PEM markers and caps oversized inputs fail-closed', () => {
    // Adversarial unclosed BEGIN markers (would go quadratic with naive [\s\S]*?)
    const adversarialPem = '-----BEGIN PRIVATE KEY-----\n'.repeat(20_000);
    const t0 = performance.now();
    const pemOut = redactSecrets(adversarialPem);
    const pemMs = performance.now() - t0;
    expect(pemOut).toContain('[REDACTED:private-key]');
    expect(pemMs).toBeLessThan(1500);

    // Large (1 MB) input under cap redacts secret at the very end quickly
    const largeText = `${'x'.repeat(1_000_000)} Authorization: Bearer supersecret_token_9876543210abcdef`;
    const t1 = performance.now();
    const largeOut = redactSecrets(largeText);
    const largeMs = performance.now() - t1;
    expect(largeOut).toContain('[REDACTED:bearer-token]');
    expect(largeOut).not.toContain('supersecret_token_9876543210abcdef');
    expect(largeMs).toBeLessThan(1500);

    // Oversized (> 2 MiB) input caps work and fails closed without leaking tail secret
    const hugeText = `${'a'.repeat(3_000_000)} sk-ant-tailsecret1234567890`;
    const t2 = performance.now();
    const hugeOut = redactSecrets(hugeText);
    const hugeMs = performance.now() - t2;
    expect(hugeOut).not.toContain('sk-ant-tailsecret1234567890');
    expect(hugeOut).toContain('[REDACTED:truncated-oversized-input]');
    expect(hugeMs).toBeLessThan(1500);
  });
});

describe('actionHash — byte-compatibility, stability, and property tests', () => {
  it('matches the exact Phase 1 contract SHA-256 algorithm byte-for-byte', () => {
    const req: PolicyRequest = {
      tool: 'bash',
      inputJson: '{"b":2,"a":1}',
      cwd: '/workspace/hextrail',
    };
    const expected = createHash('sha256')
      .update('bash\n{"a":1,"b":2}\n/workspace/hextrail')
      .digest('hex');
    expect(actionHash(req)).toBe(expected);

    // Non-JSON input falls back to JSON.stringify(rawString)
    const rawReq: PolicyRequest = {
      tool: 'bash',
      inputJson: 'not valid json',
      cwd: '/workspace/hextrail',
    };
    const expectedRaw = createHash('sha256')
      .update('bash\n"not valid json"\n/workspace/hextrail')
      .digest('hex');
    expect(actionHash(rawReq)).toBe(expectedRaw);
  });

  it('produces identical hashes across key reorderings and distinct hashes when inputs differ', () => {
    const h1 = actionHash({
      tool: 'edit',
      inputJson: '{"z":true,"a":{"y":2,"x":[1,{"d":4,"c":3}]}}',
      cwd: 'C:\\repo',
    });
    const h2 = actionHash({
      tool: 'edit',
      inputJson: '{\n  "a": { "x": [1, { "c": 3, "d": 4 }], "y": 2 },\n  "z": true\n}',
      cwd: 'C:\\repo',
    });
    expect(h1).toBe(h2);

    // Array order IS significant
    const hArr = actionHash({
      tool: 'edit',
      inputJson: '{"a":{"x":[{"c":3,"d":4},1],"y":2},"z":true}',
      cwd: 'C:\\repo',
    });
    expect(hArr).not.toBe(h1);

    // Tool and cwd changes alter the hash
    expect(actionHash({ tool: 'read', inputJson: '{"a":1}', cwd: 'C:\\repo' })).not.toBe(
      actionHash({ tool: 'bash', inputJson: '{"a":1}', cwd: 'C:\\repo' }),
    );
    expect(actionHash({ tool: 'read', inputJson: '{"a":1}', cwd: 'C:\\repo' })).not.toBe(
      actionHash({ tool: 'read', inputJson: '{"a":1}', cwd: 'C:\\other' }),
    );
  });

  it('handles __proto__ keys without prototype pollution', () => {
    const h1 = actionHash({
      tool: 'read',
      inputJson: '{"__proto__":{"polluted":true},"a":1}',
      cwd: '/ws',
    });
    const h2 = actionHash({
      tool: 'read',
      inputJson: '{"a":1,"__proto__":{"polluted":true}}',
      cwd: '/ws',
    });
    expect(h1).toBe(h2);
    expect(({} as Record<string, unknown>)['polluted']).toBeUndefined();
  });

  it('property test: 200 random nested JSON structures canonicalize identically under key shuffling', () => {
    // Deterministic Mulberry32 PRNG for reproducible fuzzing
    let seed = 0x5eed1234;
    const nextRand = (): number => {
      seed |= 0;
      seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };

    const randInt = (max: number): number => Math.floor(nextRand() * max);

    const genJson = (depth: number): unknown => {
      const kind = depth <= 0 ? randInt(4) : randInt(6);
      if (kind === 0) return null;
      if (kind === 1) return nextRand() < 0.5;
      if (kind === 2) return Math.floor((nextRand() - 0.5) * 10_000);
      if (kind === 3) return `str_${randInt(1000)}`;
      if (kind === 4) {
        const len = randInt(5);
        return Array.from({ length: len }, () => genJson(depth - 1));
      }
      const keyCount = randInt(6);
      const obj: Record<string, unknown> = {};
      for (let i = 0; i < keyCount; i++) {
        obj[`k_${randInt(20)}`] = genJson(depth - 1);
      }
      return obj;
    };

    const shuffleKeys = (value: unknown): unknown => {
      if (Array.isArray(value)) return value.map(shuffleKeys);
      if (value && typeof value === 'object') {
        const keys = Object.keys(value);
        for (let i = keys.length - 1; i > 0; i--) {
          const j = randInt(i + 1);
          const tmp = keys[i]!;
          keys[i] = keys[j]!;
          keys[j] = tmp;
        }
        const out: Record<string, unknown> = {};
        for (const k of keys) {
          out[k] = shuffleKeys((value as Record<string, unknown>)[k]);
        }
        return out;
      }
      return value;
    };

    for (let i = 0; i < 200; i++) {
      const original = genJson(4);
      const shuffled = shuffleKeys(original);
      const h1 = actionHash({ tool: 'bash', inputJson: JSON.stringify(original), cwd: '/ws/repo' });
      const h2 = actionHash({
        tool: 'bash',
        inputJson: JSON.stringify(shuffled, null, 2),
        cwd: '/ws/repo',
      });
      expect(h1).toBe(h2);
      expect(h1).toMatch(/^[0-9a-f]{64}$/);
    }
  });
});
