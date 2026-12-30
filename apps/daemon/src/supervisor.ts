import { isWithin, type PolicyConfig, type PolicyRule } from '@hextrail/policy';
import type {
  ERROR_CODES,
  EventKind,
  Provider,
  ServerEventFrame,
  ThreadRow,
  ThreadStatus,
} from '@hextrail/protocol';
import { ClaudeCodeAdapter } from './adapters/claude-code.js';
import { CodexAdapter } from './adapters/codex.js';
import { DemoAdapter } from './adapters/demo.js';
import { OpenCodeAdapter } from './adapters/opencode-acp.js';
import { ProcessAgentAdapter } from './adapters/process-adapter.js';
import { ShellAdapter } from './adapters/shell.js';
import type { AgentAdapter, AgentEvent, ToolCallResolution } from './adapters/types.js';
import { handleToolCallPolicy } from './policy-gate.js';
import { redactValue } from './redact.js';
import type { DaemonStore } from './store.js';

export class WorkspaceContainmentError extends Error {
  readonly code = 'forbidden' as const;
  constructor(cwd: string) {
    super(`Workspace containment violation: "${cwd}" is outside configured workspace roots`);
    this.name = 'WorkspaceContainmentError';
  }
}

export class ThreadNotFoundError extends Error {
  readonly code = 'not_found' as const;
  constructor(threadId: string) {
    super(`Thread not found: ${threadId}`);
    this.name = 'ThreadNotFoundError';
  }
}

export interface CreateThreadOptions {
  id?: string;
  title: string;
  provider: Provider;
  cwd: string;
  model?: string | null;
  command?: string;
  args?: string[];
  adapter?: AgentAdapter;
  autoStart?: boolean;
}

export interface SupervisorOptions {
  store: DaemonStore;
  workspaceRoots: string[];
  policyRules?: PolicyRule[];
  approvalTimeoutMs?: number;
  adapterFactory?: (thread: ThreadRow, opts?: { command?: string; args?: string[] }) => AgentAdapter;
}

interface PendingApprovalTimer {
  approvalId: string;
  tool: string;
  timer: NodeJS.Timeout;
}

interface ManagedThread {
  threadId: string;
  adapter: AgentAdapter;
  paused: boolean;
  pendingPromptQueue: string[];
  pendingApprovals: Map<string, PendingApprovalTimer>;
  pendingToolEvents: Map<string, Record<string, unknown>>;
  unsubscribe: () => void;
  exited: boolean;
}

export type ResolveApprovalOutcome =
  | { ok: true }
  | { ok: false; error: (typeof ERROR_CODES)[keyof typeof ERROR_CODES]; message: string };

export type InterruptOutcome =
  | { ok: true }
  | { ok: false; error: (typeof ERROR_CODES)[keyof typeof ERROR_CODES]; message: string };

export class Supervisor {
  readonly store: DaemonStore;
  readonly workspaceRoots: string[];

  private readonly policyConfig: PolicyConfig;
  private readonly approvalTimeoutMs: number;
  private readonly adapterFactory?: SupervisorOptions['adapterFactory'];
  private readonly managed = new Map<string, ManagedThread>();
  private readonly eventListeners = new Set<(frame: ServerEventFrame) => void>();
  private stopped = false;

  constructor(options: SupervisorOptions) {
    this.store = options.store;
    this.workspaceRoots = options.workspaceRoots;
    this.policyConfig = {
      workspaceRoots: options.workspaceRoots,
      rules: options.policyRules,
    };
    this.approvalTimeoutMs = options.approvalTimeoutMs ?? 300_000;
    this.adapterFactory = options.adapterFactory;
  }

  onEvent(listener: (frame: ServerEventFrame) => void): () => void {
    this.eventListeners.add(listener);
    return () => {
      this.eventListeners.delete(listener);
    };
  }

  assertContainedCwd(cwd: string): void {
    if (this.workspaceRoots.length === 0) {
      throw new WorkspaceContainmentError(cwd);
    }
    const allowed = this.workspaceRoots.some((root) => isWithin(root, cwd));
    if (!allowed) {
      throw new WorkspaceContainmentError(cwd);
    }
  }

  createThread(options: CreateThreadOptions): ThreadRow {
    this.assertContainedCwd(options.cwd);

    const thread = this.store.insertThread({
      id: options.id,
      title: options.title,
      provider: options.provider,
      cwd: options.cwd,
      model: options.model ?? null,
      status: 'idle',
    });

    if (options.autoStart !== false) {
      return this.startAdapterForThread(thread, {
        adapter: options.adapter,
        command: options.command,
        args: options.args,
      });
    }

    return thread;
  }

  startAdapterForThread(
    thread: ThreadRow,
    opts?: { adapter?: AgentAdapter; command?: string; args?: string[] },
  ): ThreadRow {
    this.assertContainedCwd(thread.cwd);

    const existing = this.managed.get(thread.id);
    if (existing && !existing.exited) {
      return this.store.getThread(thread.id) ?? thread;
    }

    const adapter =
      opts?.adapter ??
      this.adapterFactory?.(thread, { command: opts?.command, args: opts?.args }) ??
      this.defaultCreateAdapter(thread, { command: opts?.command, args: opts?.args });

    const managed: ManagedThread = {
      threadId: thread.id,
      adapter,
      paused: false,
      pendingPromptQueue: [],
      pendingApprovals: new Map(),
      pendingToolEvents: new Map(),
      unsubscribe: () => {},
      exited: false,
    };

    managed.unsubscribe = adapter.onEvent((event) => {
      this.handleAdapterEvent(managed, thread.cwd, event);
    });

    this.managed.set(thread.id, managed);

    adapter.start();
    const pid =
      adapter instanceof ShellAdapter || adapter instanceof ProcessAgentAdapter
        ? adapter.pid
        : null;
    const updated =
      this.store.updateThreadStatus(thread.id, 'running', { activePid: pid }) ?? thread;
    this.emitEvent(thread.id, 'status_change', { status: 'running' satisfies ThreadStatus });

    void adapter.exit.then(({ code, signal }) => {
      managed.exited = true;
      managed.unsubscribe();
      this.clearThreadTimers(managed);

      if (this.stopped || !this.store.isOpen) return;

      const current = this.store.getThread(thread.id);
      if (!current) return;
      if (current.status === 'interrupted') {
        this.store.updateThreadPid(thread.id, null);
        return;
      }

      const nextStatus: ThreadStatus = code === 0 || (code === null && signal === null) ? 'idle' : 'error';
      this.store.updateThreadStatus(thread.id, nextStatus, { activePid: null });
      this.emitEvent(thread.id, 'status_change', {
        status: nextStatus,
        code,
        signal,
      });
    });

    return updated;
  }

  sendPrompt(threadId: string, text: string): void {
    const thread = this.store.getThread(threadId);
    if (!thread) {
      throw new ThreadNotFoundError(threadId);
    }

    let managed = this.managed.get(threadId);
    if (!managed || managed.exited) {
      this.startAdapterForThread(thread);
      managed = this.managed.get(threadId)!;
    }

    this.emitEvent(threadId, 'user_prompt', { text });

    if (managed.paused || this.store.pendingApprovals(threadId).length > 0) {
      managed.paused = true;
      managed.pendingPromptQueue.push(text);
      return;
    }

    managed.adapter.sendPrompt(text);
  }

  resolveApproval(input: {
    approvalId: string;
    decision: 'approve' | 'reject';
    actionHash: string;
    deviceId?: string | null;
  }): ResolveApprovalOutcome {
    const res = this.store.resolveApproval({
      approvalId: input.approvalId,
      decision: input.decision,
      actionHash: input.actionHash,
      deviceId: input.deviceId ?? null,
    });

    if (!res.ok) {
      return { ok: false, error: res.code, message: res.message };
    }

    const approval = res.approval;
    const managed = this.managed.get(approval.thread_id);
    let toolData: Record<string, unknown> | undefined;
    if (managed) {
      const timerEntry = managed.pendingApprovals.get(approval.id);
      if (timerEntry) {
        clearTimeout(timerEntry.timer);
        managed.pendingApprovals.delete(approval.id);
      }
      toolData = managed.pendingToolEvents.get(approval.id);
      managed.pendingToolEvents.delete(approval.id);
    }

    this.emitEvent(approval.thread_id, 'approval_resolved', {
      approvalId: approval.id,
      decision: approval.status,
      tool: approval.tool_name,
      actionHash: approval.action_hash,
      resolvedByDeviceId: approval.resolved_by_device_id,
    });

    if (managed && !managed.exited && managed.pendingApprovals.size === 0) {
      managed.paused = false;
      this.store.updateThreadStatus(approval.thread_id, 'running');
      this.emitEvent(approval.thread_id, 'status_change', { status: 'running' });

      this.resolveAdapterToolCall(
        managed,
        {
          decision: approval.status === 'approved' ? 'approved' : 'rejected',
          tool: approval.tool_name,
          input: safeJsonParse(approval.input_json),
          ...(toolData ? { data: toolData } : {}),
          ...(input.decision === 'reject' ? { reason: 'Rejected by device' } : {}),
        },
        {
          type: 'approval_resolved',
          approvalId: approval.id,
          decision: input.decision,
          tool: approval.tool_name,
          input: safeJsonParse(approval.input_json),
        },
      );

      this.flushQueuedPrompts(managed);
    }

    return { ok: true };
  }

  interruptThread(threadId: string): InterruptOutcome {
    const thread = this.store.getThread(threadId);
    if (!thread) {
      return { ok: false, error: 'not_found', message: `Thread not found: ${threadId}` };
    }

    const managed = this.managed.get(threadId);
    if (managed) {
      this.clearThreadTimers(managed);
      managed.pendingPromptQueue.length = 0;
      managed.paused = false;
    }

    for (const pending of this.store.pendingApprovals(threadId)) {
      const expired = this.store.expireApproval(pending.id);
      if (expired) {
        this.emitEvent(threadId, 'approval_resolved', {
          approvalId: expired.id,
          decision: 'expired',
          reason: 'interrupted',
          tool: expired.tool_name,
        });
        if (managed && !managed.exited) {
          const toolData = managed.pendingToolEvents.get(expired.id);
          if (typeof managed.adapter.resolveToolCall === 'function') {
            this.resolveAdapterToolCall(managed, {
              decision: 'expired',
              tool: expired.tool_name,
              input: safeJsonParse(expired.input_json),
              ...(toolData ? { data: toolData } : {}),
              reason: 'interrupted',
            });
          }
        }
      }
    }
    managed?.pendingToolEvents.clear();

    this.store.updateThreadStatus(threadId, 'interrupted', { activePid: null });
    this.emitEvent(threadId, 'status_change', { status: 'interrupted' });

    if (managed && !managed.exited) {
      managed.adapter.interrupt();
    }

    return { ok: true };
  }

  stopAll(): void {
    this.stopped = true;
    for (const managed of this.managed.values()) {
      this.clearThreadTimers(managed);
      managed.unsubscribe();
      if (!managed.exited) {
        managed.exited = true;
        managed.adapter.stop();
      }
    }
    this.managed.clear();
  }

  private handleAdapterEvent(managed: ManagedThread, cwd: string, event: AgentEvent): void {
    if (event.kind === 'status_change' && typeof event.data.providerSessionId === 'string') {
      const providerSessionId = event.data.providerSessionId;
      if (providerSessionId.length > 0) {
        this.store.updateThreadProviderSessionId(managed.threadId, providerSessionId);
      }
    }

    if (event.kind === 'tool_call') {
      this.emitEvent(managed.threadId, 'tool_call', event.data);

      const data = event.data;
      const result = handleToolCallPolicy({
        threadId: managed.threadId,
        cwd,
        data,
        store: this.store,
        policyConfig: this.policyConfig,
        emitEvent: (tid, kind, payload) => this.emitEvent(tid, kind, payload),
        onAskPending: (pending) => {
          managed.paused = true;
          managed.pendingToolEvents.set(pending.approvalId, data);
          this.store.updateThreadStatus(managed.threadId, 'waiting_approval');
          this.emitEvent(managed.threadId, 'status_change', {
            status: 'waiting_approval' satisfies ThreadStatus,
          });

          const timer = setTimeout(() => {
            this.handleApprovalTimeout(managed, pending.approvalId, pending.tool);
          }, this.approvalTimeoutMs);
          timer.unref();

          managed.pendingApprovals.set(pending.approvalId, {
            approvalId: pending.approvalId,
            tool: pending.tool,
            timer,
          });
        },
      });

      if (result.decision === 'allow') {
        managed.adapter.resolveToolCall?.({
          decision: 'allow',
          tool: result.tool,
          input: extractToolInput(data),
          data,
        });
      } else if (result.decision === 'deny') {
        managed.adapter.resolveToolCall?.({
          decision: 'deny',
          tool: result.tool,
          input: extractToolInput(data),
          data,
          reason: result.outcome.reason,
        });
      }
      return;
    }

    this.emitEvent(managed.threadId, event.kind, event.data);
  }

  private handleApprovalTimeout(managed: ManagedThread, approvalId: string, tool: string): void {
    managed.pendingApprovals.delete(approvalId);
    const toolData = managed.pendingToolEvents.get(approvalId);
    managed.pendingToolEvents.delete(approvalId);
    const expired = this.store.expireApproval(approvalId);
    if (!expired) return;

    this.emitEvent(managed.threadId, 'approval_resolved', {
      approvalId: expired.id,
      decision: 'expired',
      reason: 'timeout',
      tool,
    });

    if (!managed.exited && managed.pendingApprovals.size === 0) {
      managed.paused = false;
      this.store.updateThreadStatus(managed.threadId, 'running');
      this.emitEvent(managed.threadId, 'status_change', { status: 'running' });

      this.resolveAdapterToolCall(
        managed,
        {
          decision: 'expired',
          tool,
          input: safeJsonParse(expired.input_json),
          ...(toolData ? { data: toolData } : {}),
          reason: 'timeout',
        },
        {
          type: 'approval_resolved',
          approvalId: expired.id,
          decision: 'expired',
          tool,
        },
      );
      this.flushQueuedPrompts(managed);
    }
  }

  private resolveAdapterToolCall(
    managed: ManagedThread,
    resolution: ToolCallResolution,
    legacyPayload?: Record<string, unknown>,
  ): void {
    if (typeof managed.adapter.resolveToolCall === 'function') {
      try {
        managed.adapter.resolveToolCall(resolution);
      } catch (err) {
        this.emitEvent(managed.threadId, 'error', {
          message: err instanceof Error ? err.message : 'Failed to resolve tool call',
        });
      }
      return;
    }
    if (legacyPayload) {
      managed.adapter.sendPrompt(JSON.stringify(legacyPayload));
    }
  }

  private flushQueuedPrompts(managed: ManagedThread): void {
    while (!managed.paused && !managed.exited && managed.pendingPromptQueue.length > 0) {
      const next = managed.pendingPromptQueue.shift();
      if (next !== undefined) {
        managed.adapter.sendPrompt(next);
      }
    }
  }

  private clearThreadTimers(managed: ManagedThread): void {
    for (const entry of managed.pendingApprovals.values()) {
      clearTimeout(entry.timer);
    }
    managed.pendingApprovals.clear();
  }

  private emitEvent(threadId: string, kind: EventKind, data: Record<string, unknown>): void {
    const redacted = redactValue(data);
    const { event } = this.store.appendEvent(threadId, kind, redacted);
    const frame: ServerEventFrame = {
      type: 'event',
      globalId: event.id,
      threadId: event.thread_id,
      seq: event.seq,
      kind: event.kind,
      ts: event.created_at,
      data: redacted,
    };
    for (const listener of this.eventListeners) {
      listener(frame);
    }
  }

  private defaultCreateAdapter(
    thread: ThreadRow,
    opts?: { command?: string; args?: string[] },
  ): AgentAdapter {
    if (thread.provider === 'demo') {
      return new DemoAdapter();
    }
    if (thread.provider === 'shell' || thread.provider === 'pty') {
      const command =
        opts?.command ?? (process.platform === 'win32' ? 'cmd.exe' : '/bin/sh');
      return new ShellAdapter({
        kind: thread.provider,
        command,
        args: opts?.args,
        cwd: thread.cwd,
      });
    }
    if (thread.provider === 'claude_code') {
      return new ClaudeCodeAdapter({
        command: opts?.command,
        ...(opts?.args ? { args: opts.args } : {}),
        cwd: thread.cwd,
        model: thread.model,
      });
    }
    if (thread.provider === 'codex') {
      return new CodexAdapter({
        command: opts?.command,
        ...(opts?.args ? { args: opts.args } : {}),
        cwd: thread.cwd,
        model: thread.model,
      });
    }
    if (thread.provider === 'opencode') {
      return new OpenCodeAdapter({
        command: opts?.command,
        ...(opts?.args ? { args: opts.args } : {}),
        cwd: thread.cwd,
      });
    }
    return new DemoAdapter();
  }
}

function extractToolInput(data: Record<string, unknown>): unknown {
  if ('input' in data) return data.input;
  if ('args' in data) return data.args;
  return data;
}

function safeJsonParse(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
}
