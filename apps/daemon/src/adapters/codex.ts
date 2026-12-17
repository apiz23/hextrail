import {
  ProcessAgentAdapter,
  isRecord,
  parseJsonRecord,
  type AgentProcessSpec,
} from './process-adapter.js';
import type { ToolCallResolution, ToolCallResolutionDecision } from './types.js';

export type CodexApprovalPolicy = 'untrusted' | 'on-request' | 'never';
export type CodexSandboxMode = 'read-only' | 'workspace-write' | 'danger-full-access';

export interface CodexAdapterOptions {
  command?: string;
  args?: string[];
  cwd: string;
  env?: NodeJS.ProcessEnv;
  model?: string | null;
  approvalPolicy?: CodexApprovalPolicy;
  sandbox?: CodexSandboxMode;
  extraArgs?: string[];
}

interface PendingRpcRequest {
  method: string;
  resolve?: (result: unknown) => void;
  reject?: (err: Error) => void;
}

interface PendingApproval {
  rpcId: string | number;
  itemId: string | null;
  method: string;
}

interface MappedToolItem {
  tool: string;
  input: unknown;
}

const CLIENT_INFO = {
  name: 'hextrail-agentd',
  title: 'Hextrail',
  version: '0.1.0',
} as const;

/**
 * Provider-native adapter for Codex (`codex app-server --stdio`) speaking
 * JSON-RPC 2.0 over newline-delimited stdio.
 */
export class CodexAdapter extends ProcessAgentAdapter {
  readonly kind = 'codex';

  private readonly options: CodexAdapterOptions;
  private nextRpcId = 1;
  private readonly pendingRequests = new Map<number, PendingRpcRequest>();
  private readonly pendingApprovals = new Map<string, PendingApproval>();
  private readonly seenDeltaItemIds = new Set<string>();
  private readonly gatedItemIds = new Set<string>();
  private readonly promptQueue: string[] = [];
  private readonly completedTurnIds = new Set<string>();

  private threadId: string | null = null;
  private currentTurnId: string | null = null;
  private turnInFlight = false;
  private latestTokenUsage: unknown = undefined;

  constructor(options: CodexAdapterOptions) {
    super();
    this.options = options;
  }

  protected spawnSpec(): AgentProcessSpec {
    return {
      command: this.options.command ?? 'codex',
      args: this.options.args ?? [
        'app-server',
        '--stdio',
        ...(this.options.extraArgs ?? []),
      ],
      cwd: this.options.cwd,
      env: this.options.env,
    };
  }

  protected override onProcessStarted(): void {
    void this.request('initialize', {
      clientInfo: CLIENT_INFO,
      capabilities: null,
    })
      .then(() => {
        if (this.exited) return;
        const params: Record<string, unknown> = {
          cwd: this.options.cwd,
          ...(this.options.model ? { model: this.options.model } : {}),
          approvalPolicy: this.options.approvalPolicy ?? 'untrusted',
          sandbox: this.options.sandbox ?? 'workspace-write',
        };
        return this.request('thread/start', params);
      })
      .then((result) => {
        if (this.exited || !isRecord(result)) return;
        const thread = isRecord(result.thread) ? result.thread : null;
        const threadId = thread && typeof thread.id === 'string' ? thread.id : null;
        if (!threadId) return;

        this.threadId = threadId;
        const model =
          typeof result.model === 'string' ? result.model : (this.options.model ?? null);

        this.emit({
          kind: 'status_change',
          data: {
            status: 'idle',
            providerSessionId: threadId,
            model,
          },
        });

        this.flushQueuedPrompts();
      })
      .catch(() => {
        // JSON-RPC error responses already emit an `error` event in handleRpcResponse.
      });
  }

  protected override onProcessExit(): void {
    for (const pending of this.pendingRequests.values()) {
      pending.reject?.(new Error(`Codex process exited before ${pending.method} completed`));
    }
    this.pendingRequests.clear();
    this.pendingApprovals.clear();
    this.gatedItemIds.clear();
    this.seenDeltaItemIds.clear();
    this.promptQueue.length = 0;
    this.currentTurnId = null;
    this.turnInFlight = false;
    this.latestTokenUsage = undefined;
  }

  sendPrompt(text: string): void {
    const parsed = parseJsonRecord(text);
    if (parsed && parsed.type === 'approval_resolved') {
      const rawDecision = typeof parsed.decision === 'string' ? parsed.decision : 'deny';
      const data: Record<string, unknown> = isRecord(parsed.data) ? { ...parsed.data } : {};
      if (parsed.approvalRequestId !== undefined && data.approvalRequestId === undefined) {
        data.approvalRequestId = parsed.approvalRequestId;
      }
      if (parsed.itemId !== undefined && data.itemId === undefined) {
        data.itemId = parsed.itemId;
      }
      this.resolveToolCall({
        decision: normalizeResolutionDecision(rawDecision),
        tool: typeof parsed.tool === 'string' ? parsed.tool : '',
        input: parsed.input,
        data,
      });
      return;
    }

    if (!this.started && !this.exited) {
      this.start();
    }
    if (this.exited) return;

    if (!this.threadId || this.currentTurnId !== null || this.turnInFlight) {
      this.promptQueue.push(text);
      return;
    }

    this.dispatchTurnStart(text);
  }

  resolveToolCall(resolution: ToolCallResolution): void {
    const found = this.findPendingApproval(resolution.data);
    if (!found) return;

    const [key, pending] = found;
    this.pendingApprovals.delete(key);

    const accepted =
      resolution.decision === 'allow' || resolution.decision === 'approved';
    this.writeJson({
      jsonrpc: '2.0',
      id: pending.rpcId,
      result: {
        decision: accepted ? 'accept' : 'decline',
      },
    });
  }

  override interrupt(): void {
    if (this.exited) return;
    if (this.threadId && this.currentTurnId) {
      void this.request('turn/interrupt', {
        threadId: this.threadId,
        turnId: this.currentTurnId,
      }).catch(() => {
        // JSON-RPC error responses already emit an `error` event in handleRpcResponse.
      });
      return;
    }
    super.interrupt();
  }

  protected handleStdoutLine(line: string): void {
    const msg = parseJsonRecord(line);
    if (!msg) {
      this.emit({ kind: 'pty_output', data: { stream: 'stdout', text: line } });
      return;
    }

    const hasMethod = typeof msg.method === 'string';
    const rawId = msg.id;
    const hasId = typeof rawId === 'number' || typeof rawId === 'string';

    if (hasMethod && hasId) {
      this.handleServerRequest(rawId, msg.method as string, msg.params);
      return;
    }
    if (hasMethod) {
      this.handleNotification(msg.method as string, msg.params);
      return;
    }
    if (hasId) {
      this.handleRpcResponse(msg);
      return;
    }

    this.emit({ kind: 'pty_output', data: { stream: 'stdout', text: line } });
  }

  private request(method: string, params?: unknown): Promise<unknown> {
    const id = this.nextRpcId++;
    return new Promise((resolve, reject) => {
      this.pendingRequests.set(id, { method, resolve, reject });
      const payload =
        params === undefined
          ? { jsonrpc: '2.0', id, method }
          : { jsonrpc: '2.0', id, method, params };
      if (!this.writeJson(payload)) {
        this.pendingRequests.delete(id);
        reject(new Error(`Failed to send JSON-RPC request: ${method}`));
      }
    });
  }

  private dispatchTurnStart(text: string): void {
    if (!this.threadId || this.exited) return;
    this.turnInFlight = true;

    void this.request('turn/start', {
      threadId: this.threadId,
      input: [{ type: 'text', text, text_elements: [] }],
    })
      .then((result) => {
        if (this.exited) return;
        const turn = isRecord(result) && isRecord(result.turn) ? result.turn : null;
        const turnId = turn && typeof turn.id === 'string' ? turn.id : null;
        if (turnId && !this.completedTurnIds.has(turnId)) {
          this.currentTurnId = turnId;
          this.emit({
            kind: 'status_change',
            data: {
              status: 'running',
              turnId,
            },
          });
        }
      })
      .catch(() => {
        this.turnInFlight = false;
      });
  }

  private flushQueuedPrompts(): void {
    if (
      this.exited ||
      !this.threadId ||
      this.currentTurnId !== null ||
      this.turnInFlight ||
      this.promptQueue.length === 0
    ) {
      return;
    }
    const next = this.promptQueue.shift();
    if (next !== undefined) {
      this.dispatchTurnStart(next);
    }
  }

  private handleRpcResponse(msg: Record<string, unknown>): void {
    const rawId = msg.id;
    const id =
      typeof rawId === 'number'
        ? rawId
        : typeof rawId === 'string' && /^\d+$/.test(rawId)
          ? Number(rawId)
          : NaN;
    if (!Number.isFinite(id)) return;

    const pending = this.pendingRequests.get(id);
    if (!pending) return;
    this.pendingRequests.delete(id);

    if ('error' in msg && msg.error !== undefined && msg.error !== null) {
      const errObj = msg.error;
      const errMessage =
        isRecord(errObj) && typeof errObj.message === 'string'
          ? errObj.message
          : JSON.stringify(errObj);
      this.emit({
        kind: 'error',
        data: {
          method: pending.method,
          message: `${pending.method}: ${errMessage}`,
          ...(isRecord(errObj) && typeof errObj.code === 'number'
            ? { code: errObj.code }
            : {}),
        },
      });
      pending.reject?.(new Error(`${pending.method}: ${errMessage}`));
      return;
    }

    pending.resolve?.(msg.result);
  }

  private handleNotification(method: string, rawParams: unknown): void {
    const params = isRecord(rawParams) ? rawParams : {};

    switch (method) {
      case 'thread/started':
        return;

      case 'turn/started': {
        const turn = isRecord(params.turn) ? params.turn : null;
        const turnId =
          (turn && typeof turn.id === 'string' ? turn.id : null) ??
          (typeof params.turnId === 'string' ? params.turnId : null);
        if (turnId) {
          this.currentTurnId = turnId;
          this.turnInFlight = true;
        }
        this.emit({
          kind: 'status_change',
          data: {
            status: 'running',
            turnId,
            providerSessionId: this.threadId,
          },
        });
        return;
      }

      case 'item/agentMessage/delta': {
        const delta = typeof params.delta === 'string' ? params.delta : '';
        const itemId = typeof params.itemId === 'string' ? params.itemId : null;
        const turnId =
          typeof params.turnId === 'string' ? params.turnId : this.currentTurnId;
        if (itemId && delta.length > 0) {
          this.seenDeltaItemIds.add(itemId);
        }
        this.emit({
          kind: 'assistant_delta',
          data: {
            text: delta,
            itemId,
            turnId,
            partial: true,
          },
        });
        return;
      }

      case 'item/started': {
        const item = isRecord(params.item) ? params.item : null;
        if (!item) return;
        const itemId = typeof item.id === 'string' ? item.id : null;
        if (itemId && this.gatedItemIds.has(itemId)) {
          return;
        }
        const mapped = mapToolItem(item);
        if (!mapped) return;
        this.emit({
          kind: 'tool_call',
          data: {
            tool: mapped.tool,
            toolName: mapped.tool,
            input: mapped.input,
            itemId,
          },
        });
        return;
      }

      case 'item/completed': {
        const item = isRecord(params.item) ? params.item : null;
        if (!item) return;
        const itemId = typeof item.id === 'string' ? item.id : null;

        if (itemId) {
          this.gatedItemIds.delete(itemId);
        }

        const mapped = mapToolItem(item);
        if (mapped) {
          const status = typeof item.status === 'string' ? item.status : undefined;
          const ok =
            status !== 'failed' &&
            status !== 'declined' &&
            status !== 'error' &&
            item.success !== false;
          const output =
            item.aggregatedOutput ??
            item.content ??
            item.rawOutput ??
            item.error ??
            item.result ??
            item.contentItems ??
            item.results ??
            null;
          const exitCode = typeof item.exitCode === 'number' ? item.exitCode : null;
          this.emit({
            kind: 'tool_result',
            data: {
              tool: mapped.tool,
              itemId,
              ok,
              output,
              exitCode,
            },
          });
          return;
        }

        if (item.type === 'agentMessage') {
          const text = typeof item.text === 'string' ? item.text : '';
          const sawDeltas = itemId !== null && this.seenDeltaItemIds.has(itemId);
          if (itemId) {
            this.seenDeltaItemIds.delete(itemId);
          }
          if (text.length > 0 && !sawDeltas) {
            this.emit({
              kind: 'assistant_delta',
              data: {
                text,
                itemId,
                final: true,
              },
            });
          }
        }
        return;
      }

      case 'turn/completed': {
        const turn = isRecord(params.turn) ? params.turn : null;
        const rawStatus =
          turn && typeof turn.status === 'string' ? turn.status : 'completed';
        const mappedStatus = mapTurnStatus(rawStatus);
        const turnId =
          (turn && typeof turn.id === 'string' ? turn.id : null) ?? this.currentTurnId;
        const durationMs =
          turn && typeof turn.durationMs === 'number' ? turn.durationMs : null;

        const statusData: Record<string, unknown> = {
          status: mappedStatus,
          turnId,
          providerSessionId: this.threadId,
          statusDetail: rawStatus,
          durationMs,
        };
        if (this.latestTokenUsage !== undefined) {
          statusData.tokenUsage = this.latestTokenUsage;
        }

        this.emit({
          kind: 'status_change',
          data: statusData,
        });

        if (rawStatus === 'failed' && turn && turn.error != null) {
          const errVal = turn.error;
          const message =
            isRecord(errVal) && typeof errVal.message === 'string'
              ? errVal.message
              : JSON.stringify(errVal);
          this.emit({
            kind: 'error',
            data: {
              message,
              turnId,
            },
          });
        }

        if (turnId) {
          this.completedTurnIds.add(turnId);
          if (this.completedTurnIds.size > 256) {
            const oldest = this.completedTurnIds.values().next().value;
            if (oldest !== undefined) this.completedTurnIds.delete(oldest);
          }
        }
        this.currentTurnId = null;
        this.turnInFlight = false;
        this.latestTokenUsage = undefined;
        this.flushQueuedPrompts();
        return;
      }

      case 'thread/tokenUsage/updated': {
        if ('tokenUsage' in params && params.tokenUsage !== undefined) {
          this.latestTokenUsage = params.tokenUsage;
        }
        return;
      }

      case 'error': {
        const message =
          typeof params.message === 'string'
            ? params.message
            : isRecord(params.error) && typeof params.error.message === 'string'
              ? params.error.message
              : JSON.stringify(params);
        this.emit({
          kind: 'error',
          data: {
            message,
            ...(typeof params.turnId === 'string' ? { turnId: params.turnId } : {}),
          },
        });
        return;
      }

      default:
        return;
    }
  }

  private handleServerRequest(
    rpcId: string | number,
    method: string,
    rawParams: unknown,
  ): void {
    const params = isRecord(rawParams) ? rawParams : {};
    const approvalRequestId = String(rpcId);

    switch (method) {
      case 'item/commandExecution/requestApproval': {
        const itemId = typeof params.itemId === 'string' ? params.itemId : null;
        this.recordPendingApproval(approvalRequestId, rpcId, itemId, method);
        this.emit({
          kind: 'tool_call',
          data: {
            tool: 'bash',
            toolName: 'bash',
            input: {
              command: params.command,
              cwd: params.cwd,
              reason: params.reason,
            },
            itemId,
            approvalRequestId,
            requestKind: method,
          },
        });
        return;
      }

      case 'item/fileChange/requestApproval': {
        const itemId = typeof params.itemId === 'string' ? params.itemId : null;
        this.recordPendingApproval(approvalRequestId, rpcId, itemId, method);
        this.emit({
          kind: 'tool_call',
          data: {
            tool: 'apply_patch',
            toolName: 'apply_patch',
            input: {
              changes: params.changes,
              reason: params.reason,
            },
            itemId,
            approvalRequestId,
            requestKind: method,
          },
        });
        return;
      }

      case 'execCommandApproval': {
        const itemId =
          typeof params.itemId === 'string'
            ? params.itemId
            : typeof params.callId === 'string'
              ? params.callId
              : null;
        const command = Array.isArray(params.command)
          ? params.command.join(' ')
          : params.command;
        this.recordPendingApproval(approvalRequestId, rpcId, itemId, method);
        this.emit({
          kind: 'tool_call',
          data: {
            tool: 'bash',
            toolName: 'bash',
            input: {
              command,
              cwd: params.cwd,
              reason: params.reason,
            },
            itemId,
            approvalRequestId,
            requestKind: method,
          },
        });
        return;
      }

      case 'applyPatchApproval': {
        const itemId =
          typeof params.itemId === 'string'
            ? params.itemId
            : typeof params.callId === 'string'
              ? params.callId
              : null;
        this.recordPendingApproval(approvalRequestId, rpcId, itemId, method);
        this.emit({
          kind: 'tool_call',
          data: {
            tool: 'apply_patch',
            toolName: 'apply_patch',
            input: {
              changes: params.changes ?? params.fileChanges,
              reason: params.reason,
            },
            itemId,
            approvalRequestId,
            requestKind: method,
          },
        });
        return;
      }

      default: {
        this.writeJson({
          jsonrpc: '2.0',
          id: rpcId,
          error: {
            code: -32601,
            message: 'Method not found',
          },
        });
        return;
      }
    }
  }

  private recordPendingApproval(
    approvalRequestId: string,
    rpcId: string | number,
    itemId: string | null,
    method: string,
  ): void {
    if (itemId) {
      this.gatedItemIds.add(itemId);
    }
    this.pendingApprovals.set(approvalRequestId, {
      rpcId,
      itemId,
      method,
    });
  }

  private findPendingApproval(
    data?: Record<string, unknown>,
  ): [string, PendingApproval] | undefined {
    if (data && data.approvalRequestId !== undefined && data.approvalRequestId !== null) {
      const key = String(data.approvalRequestId);
      const entry = this.pendingApprovals.get(key);
      return entry ? [key, entry] : undefined;
    }

    if (data && typeof data.itemId === 'string') {
      for (const [key, entry] of this.pendingApprovals.entries()) {
        if (entry.itemId === data.itemId) {
          return [key, entry];
        }
      }
      return undefined;
    }

    let last: [string, PendingApproval] | undefined;
    for (const entry of this.pendingApprovals.entries()) {
      last = entry;
    }
    return last;
  }
}

function mapToolItem(item: Record<string, unknown>): MappedToolItem | null {
  switch (item.type) {
    case 'commandExecution':
      return {
        tool: 'bash',
        input: { command: item.command, cwd: item.cwd },
      };
    case 'fileChange':
      return {
        tool: 'apply_patch',
        input: { changes: item.changes },
      };
    case 'mcpToolCall':
    case 'dynamicToolCall': {
      const tool = typeof item.tool === 'string' ? item.tool : 'tool';
      return {
        tool,
        input: item.arguments,
      };
    }
    case 'webSearch':
      return {
        tool: 'web_search',
        input: item.query ?? item.action ?? {},
      };
    default:
      return null;
  }
}

function mapTurnStatus(status: string): 'idle' | 'error' | 'interrupted' {
  switch (status) {
    case 'completed':
      return 'idle';
    case 'failed':
      return 'error';
    case 'interrupted':
      return 'interrupted';
    default:
      return 'idle';
  }
}

function normalizeResolutionDecision(decision: string): ToolCallResolutionDecision {
  switch (decision) {
    case 'allow':
      return 'allow';
    case 'approved':
    case 'approve':
      return 'approved';
    case 'rejected':
    case 'reject':
      return 'rejected';
    case 'expired':
      return 'expired';
    default:
      return 'deny';
  }
}
