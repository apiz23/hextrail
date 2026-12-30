import {
  ProcessAgentAdapter,
  isRecord,
  parseJsonRecord,
  type AgentProcessSpec,
} from './process-adapter.js';
import type { ToolCallResolution, ToolCallResolutionDecision } from './types.js';

export interface OpenCodeAdapterOptions {
  command?: string;
  args?: string[];
  cwd: string;
  env?: NodeJS.ProcessEnv;
  sessionId?: string;
  extraArgs?: string[];
}

type RpcId = number | string;

interface PendingRpcRequest {
  method: string;
  resolve: (result: unknown) => void;
  reject: (err: Error) => void;
}

interface PermissionOption {
  optionId: string;
  name?: string;
  kind?: string;
}

interface PendingPermission {
  rpcId: RpcId;
  toolCallId: string;
  options: PermissionOption[];
}

interface ToolCallInfo {
  toolCallId: string;
  tool: string;
  toolName: string;
  title: string | null;
  kind: string | null;
  input: unknown;
}

type PermissionOutcome =
  | { outcome: 'selected'; optionId: string }
  | { outcome: 'cancelled' };

class JsonRpcError extends Error {
  readonly code: number;
  readonly rpcData?: unknown;

  constructor(code: number, message: string, data?: unknown) {
    super(message);
    this.name = 'JsonRpcError';
    this.code = code;
    this.rpcData = data;
  }
}

const JSON_RPC_METHOD_NOT_FOUND = -32601;

/**
 * Provider-native adapter for OpenCode speaking Agent Client Protocol (ACP)
 * JSON-RPC 2.0 over stdio (`opencode acp`).
 */
export class OpenCodeAdapter extends ProcessAgentAdapter {
  readonly kind = 'opencode';

  private readonly options: OpenCodeAdapterOptions;
  private nextRpcId = 1;
  private sessionId: string | null = null;
  private readonly queuedPrompts: string[] = [];
  private readonly pendingRequests = new Map<RpcId, PendingRpcRequest>();
  private readonly pendingPermissions = new Map<string, PendingPermission>();
  private readonly preResolutions = new Map<string, ToolCallResolution>();
  private readonly emittedToolCalls = new Set<string>();
  private readonly toolCalls = new Map<string, ToolCallInfo>();
  private lastToolCallId: string | null = null;

  constructor(options: OpenCodeAdapterOptions) {
    super();
    this.options = options;
  }

  protected spawnSpec(): AgentProcessSpec {
    return {
      command: this.options.command ?? 'opencode',
      args: this.options.args ?? ['acp', ...(this.options.extraArgs ?? [])],
      cwd: this.options.cwd,
      env: this.options.env,
    };
  }

  protected override onProcessStarted(): void {
    void this.initializeSession();
  }

  protected override onProcessExit(
    _code: number | null,
    _signal: NodeJS.Signals | null,
  ): void {
    const exitError = new Error('OpenCode ACP process exited');
    for (const pending of this.pendingRequests.values()) {
      pending.reject(exitError);
    }
    this.pendingRequests.clear();
    this.pendingPermissions.clear();
    this.preResolutions.clear();
    this.queuedPrompts.length = 0;
  }

  sendPrompt(text: string): void {
    const legacy = parseLegacyApprovalResolved(text);
    if (legacy) {
      this.resolveToolCall(legacy);
      return;
    }

    if (this.exited) return;
    if (!this.started) {
      this.start();
    }

    if (!this.sessionId) {
      this.queuedPrompts.push(text);
      return;
    }

    this.dispatchPrompt(text);
  }

  resolveToolCall(resolution: ToolCallResolution): void {
    const key = this.resolveTargetKey(resolution);
    if (!key) return;

    const pending = this.pendingPermissions.get(key);
    if (pending) {
      this.pendingPermissions.delete(key);
      this.preResolutions.delete(key);
      this.respondToPermission(pending, resolution);
      return;
    }

    this.preResolutions.set(key, resolution);
  }

  override interrupt(): void {
    if (this.sessionId && !this.exited) {
      this.notify('session/cancel', { sessionId: this.sessionId });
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

    const method = typeof msg.method === 'string' ? msg.method : null;
    const hasId = isRpcId(msg.id);

    if (method !== null) {
      if (hasId) {
        this.handleServerRequest(msg.id as RpcId, method, msg.params);
      } else {
        this.handleServerNotification(method, msg.params);
      }
      return;
    }

    if (hasId && ('result' in msg || 'error' in msg)) {
      this.handleRpcResponse(msg.id as RpcId, msg);
      return;
    }

    if (msg.jsonrpc !== '2.0') {
      this.emit({ kind: 'pty_output', data: { stream: 'stdout', text: line } });
    }
  }

  private request(method: string, params?: Record<string, unknown>): Promise<unknown> {
    const id = this.nextRpcId++;
    return new Promise<unknown>((resolve, reject) => {
      if (this.exited) {
        reject(new Error(`Cannot send RPC "${method}": process has exited`));
        return;
      }
      this.pendingRequests.set(id, { method, resolve, reject });
      const payload: Record<string, unknown> = {
        jsonrpc: '2.0',
        id,
        method,
      };
      if (params !== undefined) {
        payload.params = params;
      }
      const written = this.writeJson(payload);
      if (!written) {
        this.pendingRequests.delete(id);
        reject(new Error(`Failed to write RPC "${method}" to stdin`));
      }
    });
  }

  private notify(method: string, params?: Record<string, unknown>): boolean {
    const payload: Record<string, unknown> = {
      jsonrpc: '2.0',
      method,
    };
    if (params !== undefined) {
      payload.params = params;
    }
    return this.writeJson(payload);
  }

  private respondResult(id: RpcId, result: unknown): boolean {
    return this.writeJson({
      jsonrpc: '2.0',
      id,
      result,
    });
  }

  private respondError(id: RpcId, code: number, message: string, data?: unknown): boolean {
    const errorObj: Record<string, unknown> = { code, message };
    if (data !== undefined) {
      errorObj.data = data;
    }
    return this.writeJson({
      jsonrpc: '2.0',
      id,
      error: errorObj,
    });
  }

  private handleRpcResponse(id: RpcId, msg: Record<string, unknown>): void {
    const pending = this.pendingRequests.get(id);
    if (!pending) return;
    this.pendingRequests.delete(id);

    if ('error' in msg && msg.error !== undefined && msg.error !== null) {
      if (isRecord(msg.error)) {
        const code = typeof msg.error.code === 'number' ? msg.error.code : -32000;
        const message =
          typeof msg.error.message === 'string'
            ? msg.error.message
            : `RPC error (${code}) for ${pending.method}`;
        pending.reject(new JsonRpcError(code, message, msg.error.data));
      } else {
        pending.reject(new JsonRpcError(-32000, String(msg.error)));
      }
      return;
    }

    pending.resolve(msg.result);
  }

  private async initializeSession(): Promise<void> {
    try {
      await this.request('initialize', {
        protocolVersion: 1,
        clientCapabilities: {
          fs: { readTextFile: false, writeTextFile: false },
          terminal: false,
        },
      });
    } catch (err) {
      if (!this.exited) {
        this.emitRpcError('initialize', err);
      }
      return;
    }

    if (this.exited) return;

    let sessionResult: unknown;
    let fallbackSessionId: string | null = null;

    if (this.options.sessionId) {
      try {
        sessionResult = await this.request('session/load', {
          sessionId: this.options.sessionId,
          cwd: this.options.cwd,
          mcpServers: [],
        });
        fallbackSessionId = this.options.sessionId;
      } catch {
        if (this.exited) return;
        try {
          sessionResult = await this.request('session/new', {
            cwd: this.options.cwd,
            mcpServers: [],
          });
        } catch (newErr) {
          if (!this.exited) {
            this.emitRpcError('session/new', newErr);
          }
          return;
        }
      }
    } else {
      try {
        sessionResult = await this.request('session/new', {
          cwd: this.options.cwd,
          mcpServers: [],
        });
      } catch (err) {
        if (!this.exited) {
          this.emitRpcError('session/new', err);
        }
        return;
      }
    }

    if (this.exited) return;

    const resultRecord = isRecord(sessionResult) ? sessionResult : {};
    const resolvedSessionId =
      nonEmptyString(resultRecord.sessionId) ?? fallbackSessionId;

    if (!resolvedSessionId) {
      this.emit({
        kind: 'error',
        data: { message: 'OpenCode ACP session initialization did not return a sessionId' },
      });
      return;
    }

    this.sessionId = resolvedSessionId;
    this.emit({
      kind: 'status_change',
      data: {
        status: 'idle',
        providerSessionId: resolvedSessionId,
        modes: resultRecord.modes !== undefined ? resultRecord.modes : null,
      },
    });

    this.flushQueuedPrompts();
  }

  private flushQueuedPrompts(): void {
    while (this.sessionId && !this.exited && this.queuedPrompts.length > 0) {
      const next = this.queuedPrompts.shift();
      if (next !== undefined) {
        this.dispatchPrompt(next);
      }
    }
  }

  private dispatchPrompt(text: string): void {
    const sessionId = this.sessionId;
    if (!sessionId || this.exited) return;

    this.emit({
      kind: 'status_change',
      data: {
        status: 'running',
        providerSessionId: sessionId,
      },
    });

    void this.request('session/prompt', {
      sessionId,
      prompt: [{ type: 'text', text }],
    }).then(
      (result) => {
        if (this.exited) return;
        const stopReason =
          isRecord(result) && typeof result.stopReason === 'string'
            ? result.stopReason
            : null;
        this.emit({
          kind: 'status_change',
          data: {
            status: 'idle',
            providerSessionId: sessionId,
            stopReason,
          },
        });
      },
      (err: unknown) => {
        if (this.exited) return;
        this.emitRpcError('session/prompt', err);
      },
    );
  }

  private handleServerNotification(method: string, params: unknown): void {
    if (method !== 'session/update') return;
    if (!isRecord(params) || !isRecord(params.update)) return;

    const sessionId = nonEmptyString(params.sessionId) ?? this.sessionId;
    const update = params.update;
    const updateType = typeof update.sessionUpdate === 'string' ? update.sessionUpdate : null;
    if (!updateType) return;

    switch (updateType) {
      case 'agent_message_chunk': {
        const text = extractTextContent(update.content);
        if (text !== null) {
          this.emit({
            kind: 'assistant_delta',
            data: {
              text,
              sessionId,
              messageId: typeof update.messageId === 'string' ? update.messageId : null,
            },
          });
        }
        return;
      }

      case 'agent_thought_chunk': {
        const text = extractTextContent(update.content);
        if (text !== null) {
          this.emit({
            kind: 'assistant_delta',
            data: {
              text,
              sessionId,
              channel: 'thought',
            },
          });
        }
        return;
      }

      case 'tool_call': {
        const toolCallId = nonEmptyString(update.toolCallId);
        const title = nonEmptyString(update.title);
        const kind = nonEmptyString(update.kind);
        const status = nonEmptyString(update.status);
        const input = update.rawInput ?? {};
        const toolName = kind ?? title ?? 'tool';

        if (toolCallId) {
          this.toolCalls.set(toolCallId, {
            toolCallId,
            tool: toolName,
            toolName,
            title,
            kind,
            input,
          });
          this.lastToolCallId = toolCallId;
          if (this.emittedToolCalls.has(toolCallId)) {
            return;
          }
          this.emittedToolCalls.add(toolCallId);
        }

        this.emit({
          kind: 'tool_call',
          data: {
            tool: toolName,
            toolName,
            input,
            toolCallId,
            title,
            kind,
            status,
          },
        });
        return;
      }

      case 'tool_call_update': {
        const toolCallId = nonEmptyString(update.toolCallId);
        const status = nonEmptyString(update.status);
        const title = nonEmptyString(update.title);
        const kind = nonEmptyString(update.kind);
        const existing = toolCallId ? this.toolCalls.get(toolCallId) : undefined;

        if (toolCallId && (title || kind || update.rawInput !== undefined)) {
          const toolName = kind ?? title ?? existing?.tool ?? 'tool';
          this.toolCalls.set(toolCallId, {
            toolCallId,
            tool: toolName,
            toolName,
            title: title ?? existing?.title ?? null,
            kind: kind ?? existing?.kind ?? null,
            input: update.rawInput ?? existing?.input ?? {},
          });
        }

        if (status === 'completed' || status === 'failed') {
          const info = toolCallId ? this.toolCalls.get(toolCallId) : undefined;
          const output = update.rawOutput ?? update.content ?? null;
          const data: Record<string, unknown> = {
            toolCallId,
            ok: status === 'completed',
            status,
            output,
          };
          if (info) {
            data.tool = info.tool;
            data.toolName = info.toolName;
          } else if (kind || title) {
            const toolName = kind ?? title ?? 'tool';
            data.tool = toolName;
            data.toolName = toolName;
          }
          if (toolCallId) {
            this.preResolutions.delete(toolCallId);
          }
          this.emit({ kind: 'tool_result', data });
        }
        return;
      }

      case 'plan':
      case 'available_commands_update':
      case 'current_mode_update':
      default:
        return;
    }
  }

  private handleServerRequest(id: RpcId, method: string, params: unknown): void {
    if (method !== 'session/request_permission') {
      this.respondError(id, JSON_RPC_METHOD_NOT_FOUND, `Method not found: ${method}`);
      return;
    }

    const paramsRecord = isRecord(params) ? params : {};
    const toolCall = isRecord(paramsRecord.toolCall) ? paramsRecord.toolCall : {};
    const options = parsePermissionOptions(paramsRecord.options);

    const toolCallId = nonEmptyString(toolCall.toolCallId) ?? String(id);
    const existing = this.toolCalls.get(toolCallId);
    const title = nonEmptyString(toolCall.title) ?? existing?.title ?? null;
    const kind = nonEmptyString(toolCall.kind) ?? existing?.kind ?? null;
    const input = toolCall.rawInput ?? existing?.input ?? {};
    const toolName = kind ?? title ?? existing?.tool ?? 'tool';

    this.toolCalls.set(toolCallId, {
      toolCallId,
      tool: toolName,
      toolName,
      title,
      kind,
      input,
    });
    this.lastToolCallId = toolCallId;

    const pending: PendingPermission = {
      rpcId: id,
      toolCallId,
      options,
    };
    this.pendingPermissions.set(toolCallId, pending);

    if (!this.emittedToolCalls.has(toolCallId)) {
      this.emittedToolCalls.add(toolCallId);
      this.emit({
        kind: 'tool_call',
        data: {
          tool: toolName,
          toolName,
          input,
          toolCallId,
          title,
          kind,
        },
      });
    }

    // Re-check pendingPermissions in case an event listener resolved it synchronously.
    const stillPending = this.pendingPermissions.get(toolCallId);
    if (!stillPending) return;

    const preResolution = this.preResolutions.get(toolCallId);
    if (preResolution) {
      this.preResolutions.delete(toolCallId);
      this.pendingPermissions.delete(toolCallId);
      this.respondToPermission(stillPending, preResolution);
    }
  }

  private respondToPermission(
    pending: PendingPermission,
    resolution: ToolCallResolution,
  ): void {
    const outcome = selectPermissionOutcome(resolution.decision, pending.options);
    this.respondResult(pending.rpcId, { outcome });
  }

  private resolveTargetKey(resolution: ToolCallResolution): string | null {
    const fromToolCallId = nonEmptyString(resolution.data?.toolCallId);
    if (fromToolCallId) return fromToolCallId;

    const fromItemId = nonEmptyString(resolution.data?.itemId);
    if (fromItemId) return fromItemId;

    let latestPendingKey: string | null = null;
    for (const key of this.pendingPermissions.keys()) {
      latestPendingKey = key;
    }
    if (latestPendingKey) return latestPendingKey;

    if (this.lastToolCallId) return this.lastToolCallId;

    return null;
  }

  private emitRpcError(method: string, err: unknown): void {
    const data: Record<string, unknown> = {
      method,
      message: err instanceof Error ? err.message : String(err),
    };
    if (err instanceof JsonRpcError) {
      data.code = err.code;
      if (err.rpcData !== undefined) {
        data.data = err.rpcData;
      }
    }
    this.emit({ kind: 'error', data });
  }
}

function isRpcId(value: unknown): value is RpcId {
  return typeof value === 'number' || typeof value === 'string';
}

function nonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function extractTextContent(content: unknown): string | null {
  if (isRecord(content)) {
    if (content.type === 'text' && typeof content.text === 'string') {
      return content.text;
    }
    return null;
  }

  if (Array.isArray(content)) {
    const parts: string[] = [];
    for (const item of content) {
      if (isRecord(item) && item.type === 'text' && typeof item.text === 'string') {
        parts.push(item.text);
      }
    }
    return parts.length > 0 ? parts.join('') : null;
  }

  return null;
}

function parsePermissionOptions(raw: unknown): PermissionOption[] {
  if (!Array.isArray(raw)) return [];
  const options: PermissionOption[] = [];
  for (const item of raw) {
    if (!isRecord(item)) continue;
    const optionId = nonEmptyString(item.optionId) ?? nonEmptyString(item.id);
    if (!optionId) continue;
    options.push({
      optionId,
      name: typeof item.name === 'string' ? item.name : undefined,
      kind: typeof item.kind === 'string' ? item.kind : undefined,
    });
  }
  return options;
}

function selectPermissionOutcome(
  decision: ToolCallResolutionDecision,
  options: PermissionOption[],
): PermissionOutcome {
  const normalized = decision as string;
  if (normalized === 'allow' || normalized === 'approved' || normalized === 'approve') {
    if (options.length === 0) {
      return { outcome: 'cancelled' };
    }
    const chosen =
      options.find((opt) => opt.kind === 'allow_once') ??
      options.find((opt) => opt.kind === 'allow_always') ??
      options.find(
        (opt) =>
          (opt.name?.toLowerCase().includes('allow') ?? false) ||
          opt.optionId.toLowerCase().includes('allow'),
      ) ??
      options[0];
    return chosen ? { outcome: 'selected', optionId: chosen.optionId } : { outcome: 'cancelled' };
  }

  // deny / rejected / expired -> prefer reject option, else cancelled (fail closed)
  const chosen =
    options.find((opt) => opt.kind === 'reject_once') ??
    options.find((opt) => opt.kind === 'reject_always') ??
    options.find((opt) => {
      const name = opt.name?.toLowerCase() ?? '';
      const id = opt.optionId.toLowerCase();
      return (
        name.includes('reject') ||
        name.includes('deny') ||
        id.includes('reject') ||
        id.includes('deny')
      );
    });

  if (chosen) {
    return { outcome: 'selected', optionId: chosen.optionId };
  }
  return { outcome: 'cancelled' };
}

function parseLegacyApprovalResolved(text: string): ToolCallResolution | null {
  const parsed = parseJsonRecord(text);
  if (!parsed || parsed.type !== 'approval_resolved') return null;

  const rawDecision = typeof parsed.decision === 'string' ? parsed.decision : '';
  let decision: ToolCallResolutionDecision;
  if (rawDecision === 'allow' || rawDecision === 'approved' || rawDecision === 'approve') {
    decision = 'approved';
  } else if (rawDecision === 'expired') {
    decision = 'expired';
  } else if (rawDecision === 'deny') {
    decision = 'deny';
  } else {
    decision = 'rejected';
  }

  let data: Record<string, unknown> | undefined;
  if (isRecord(parsed.data)) {
    data = parsed.data;
  } else {
    const extracted: Record<string, unknown> = {};
    if (typeof parsed.toolCallId === 'string') extracted.toolCallId = parsed.toolCallId;
    if (typeof parsed.itemId === 'string') extracted.itemId = parsed.itemId;
    if (typeof parsed.approvalId === 'string') extracted.approvalId = parsed.approvalId;
    if (Object.keys(extracted).length > 0) {
      data = extracted;
    }
  }

  return {
    decision,
    tool: typeof parsed.tool === 'string' ? parsed.tool : '',
    input: parsed.input,
    data,
    reason: typeof parsed.reason === 'string' ? parsed.reason : undefined,
  };
}
