import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { ServerEventFrame } from '@hextrail/protocol';
import { DemoAdapter } from '../adapters/demo.js';
import type { ToolCallResolution } from '../adapters/types.js';
import { DaemonStore } from '../store.js';
import { Supervisor, WorkspaceContainmentError } from '../supervisor.js';

class ResolvingDemoAdapter extends DemoAdapter {
  readonly resolutions: ToolCallResolution[] = [];

  resolveToolCall(resolution: ToolCallResolution): void {
    this.resolutions.push(resolution);
  }
}

const tempDirs: string[] = [];

function makeWorkspace(): { root: string; outside: string } {
  const base = mkdtempSync(path.join(os.tmpdir(), 'agentd-sup-test-'));
  tempDirs.push(base);
  const root = path.join(base, 'workspace');
  const outside = path.join(base, 'outside');
  return { root, outside };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('Supervisor', () => {
  it('rejects cwd outside configured workspace roots (fail closed)', () => {
    const { root, outside } = makeWorkspace();
    const store = new DaemonStore(':memory:');
    const supervisor = new Supervisor({ store, workspaceRoots: [root] });

    expect(() =>
      supervisor.createThread({
        title: 'Escape attempt',
        provider: 'demo',
        cwd: outside,
      }),
    ).toThrow(WorkspaceContainmentError);

    expect(store.listThreads()).toHaveLength(0);
    store.close();
  });

  it('pauses stdin forwarding while approval is pending and resumes on approve', () => {
    const { root } = makeWorkspace();
    const store = new DaemonStore(':memory:');
    const adapter = new DemoAdapter();
    const supervisor = new Supervisor({ store, workspaceRoots: [root] });

    const frames: ServerEventFrame[] = [];
    supervisor.onEvent((f) => frames.push(f));

    const thread = supervisor.createThread({
      title: 'Pause/Resume Test',
      provider: 'demo',
      cwd: root,
      adapter,
    });

    // Read-only tool is allowed immediately without pausing
    supervisor.sendPrompt(thread.id, 'read: package.json');
    expect(store.pendingApprovals(thread.id)).toHaveLength(0);

    // Bash tool triggers 'ask' and pauses stdin forwarding
    supervisor.sendPrompt(thread.id, 'bash: npm test');
    const pending = store.pendingApprovals(thread.id);
    expect(pending).toHaveLength(1);
    expect(store.getThread(thread.id)?.status).toBe('waiting_approval');

    // Sending another prompt while paused must NOT reach adapter yet
    supervisor.sendPrompt(thread.id, 'queued follow-up');
    expect(adapter.receivedPrompts).not.toContain('queued follow-up');

    const res = supervisor.resolveApproval({
      approvalId: pending[0]!.id,
      actionHash: pending[0]!.action_hash,
      decision: 'approve',
    });
    expect(res).toEqual({ ok: true });
    expect(adapter.receivedPrompts).toContain('queued follow-up');
    expect(store.getThread(thread.id)?.status).toBe('running');

    supervisor.stopAll();
    store.close();
  });

  it('auto-denies and expires pending approval after configured timeout', async () => {
    const { root } = makeWorkspace();
    const store = new DaemonStore(':memory:');
    const supervisor = new Supervisor({
      store,
      workspaceRoots: [root],
      approvalTimeoutMs: 40,
    });

    const frames: ServerEventFrame[] = [];
    supervisor.onEvent((f) => frames.push(f));

    const thread = supervisor.createThread({
      title: 'Expiry Test',
      provider: 'demo',
      cwd: root,
    });

    supervisor.sendPrompt(thread.id, 'bash: sleep 1');
    const pending = store.pendingApprovals(thread.id);
    expect(pending).toHaveLength(1);

    await new Promise((r) => setTimeout(r, 120));

    expect(store.pendingApprovals(thread.id)).toHaveLength(0);
    expect(store.getApproval(pending[0]!.id)?.status).toBe('expired');
    expect(
      frames.some(
        (f) => f.kind === 'approval_resolved' && f.data.decision === 'expired',
      ),
    ).toBe(true);

    supervisor.stopAll();
    store.close();
  });

  it('delivers policy decisions to adapters with resolveToolCall', async () => {
    const { root } = makeWorkspace();
    const store = new DaemonStore(':memory:');
    const adapter = new ResolvingDemoAdapter();
    const supervisor = new Supervisor({
      store,
      workspaceRoots: [root],
      policyRules: [
        { id: 'deny-rm', tool: 'bash', decision: 'deny', risk: 'high', match: 'rm\\s+-rf' },
      ],
      approvalTimeoutMs: 40,
    });

    const thread = supervisor.createThread({
      title: 'Resolution Test',
      provider: 'demo',
      cwd: root,
      adapter,
    });

    // Allowed tool call resolves directly
    supervisor.sendPrompt(thread.id, 'read: package.json');
    expect(adapter.resolutions.at(-1)).toMatchObject({
      decision: 'allow',
      tool: 'read',
    });

    // Denied tool call resolves deny without pausing
    supervisor.sendPrompt(thread.id, 'bash: rm -rf /');
    expect(store.pendingApprovals(thread.id)).toHaveLength(0);
    expect(adapter.resolutions.at(-1)).toMatchObject({
      decision: 'deny',
      tool: 'bash',
    });

    // Ask -> approve resolves protocol-level and does not inject the legacy JSON prompt
    supervisor.sendPrompt(thread.id, 'bash: npm test');
    const pending = store.pendingApprovals(thread.id);
    expect(pending).toHaveLength(1);
    supervisor.resolveApproval({
      approvalId: pending[0]!.id,
      actionHash: pending[0]!.action_hash,
      decision: 'approve',
    });
    expect(adapter.resolutions.at(-1)).toMatchObject({
      decision: 'approved',
      tool: 'bash',
    });
    expect(adapter.receivedPrompts.some((p) => p.includes('"approval_resolved"'))).toBe(false);

    // Ask -> reject resolves rejected
    supervisor.sendPrompt(thread.id, 'bash: npm run build');
    const pendingReject = store.pendingApprovals(thread.id);
    expect(pendingReject).toHaveLength(1);
    supervisor.resolveApproval({
      approvalId: pendingReject[0]!.id,
      actionHash: pendingReject[0]!.action_hash,
      decision: 'reject',
    });
    expect(adapter.resolutions.at(-1)).toMatchObject({
      decision: 'rejected',
      tool: 'bash',
    });

    // Timeout resolves expired
    supervisor.sendPrompt(thread.id, 'bash: sleep 1');
    expect(store.pendingApprovals(thread.id)).toHaveLength(1);
    await new Promise((r) => setTimeout(r, 120));
    expect(adapter.resolutions.at(-1)).toMatchObject({
      decision: 'expired',
      tool: 'bash',
    });

    // Provider session id emitted by adapters is persisted
    adapter.emit({
      kind: 'status_change',
      data: { status: 'idle', providerSessionId: 'sess_test_123' },
    });
    expect(store.getThread(thread.id)?.provider_session_id).toBe('sess_test_123');

    supervisor.stopAll();
    store.close();
  });

  it('emits policy_denied on deny rules and supports interrupt', () => {
    const { root } = makeWorkspace();
    const store = new DaemonStore(':memory:');
    const supervisor = new Supervisor({
      store,
      workspaceRoots: [root],
      policyRules: [
        { id: 'deny-rm', tool: 'bash', decision: 'deny', risk: 'high', match: 'rm\\s+-rf' },
      ],
    });

    const frames: ServerEventFrame[] = [];
    supervisor.onEvent((f) => frames.push(f));

    const thread = supervisor.createThread({
      title: 'Deny & Interrupt',
      provider: 'demo',
      cwd: root,
    });

    supervisor.sendPrompt(thread.id, 'bash: rm -rf /');
    expect(store.pendingApprovals(thread.id)).toHaveLength(0);
    expect(
      frames.some(
        (f) =>
          f.kind === 'approval_resolved' &&
          f.data.decision === 'denied' &&
          f.data.reason === 'policy_denied',
      ),
    ).toBe(true);

    const interrupted = supervisor.interruptThread(thread.id);
    expect(interrupted).toEqual({ ok: true });
    expect(store.getThread(thread.id)?.status).toBe('interrupted');

    supervisor.stopAll();
    store.close();
  });
});
