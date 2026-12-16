import { randomUUID } from 'node:crypto';
import {
  isRecord,
  parseJsonRecord,
  ProcessAgentAdapter,
  type AgentProcessSpec,
} from './process-adapter.js';
import type { ToolCallResolution, ToolCallResolutionDecision } from './types.js';

export interface ClaudeCodeAdapterOptions {
  command?: string;
  /** Full CLI argument override. When set, default Claude flags are not prepended. */
  args?: string[];
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  model?: string | null;
  resumeSessionId?: string | null;
  permissionMode?: string;
  extraArgs?: string[];
}

interface PendingControlRequest {
  requestId: string;
  toolName: string;
  input: unknown;
  toolUseId: string | null;
}

const INTERRUPT_FALLBACK_MS = 500;

export function buildClaudeCodeArgs(options: ClaudeCodeAdapterOptions): string[] {
  const extra = options.extraArgs ?? [];
  if (options.args !== undefined) {
    return [...options.args, ...extra];
  }

  const permissionMode = options.permissionMode ?? 'manual';
  const args = [
    '--print',
    '--input-format',
    'stream-json',
    '--output-format',
    'stream-json',
    '--verbose',
    '--include-partial-messages',
    '--permission-mode',
    permissionMode,
    '--permission-prompts',
    'host',
  ];

  if (options.model) {
    args.push('--model', options.model);
  }
  if (options.resumeSessionId) {
    args.push('--resume', options.resumeSessionId);
  }
  if (extra.length > 0) {
    args.push(...extra);
  }

  return args;
}

/**
 * Provider-native adapter for Claude Code CLI running in bidirectional
 * `--print --input-format stream-json --output-format stream-json` mode.
 */
export class ClaudeCodeAdapter extends ProcessAgentAdapter {
  readonly kind = 'claude_code' as const;

  private readonly options: ClaudeCodeAdapterOptions;
  private readonly pendingControlRequests = new Map<string, PendingControlRequest>();
  private sawPartialThisTurn = false;
  private sawPartialThinkingThisTurn = false;
  private sawTextThisTurn = false;
  private interruptTimer: NodeJS.Timeout | null = null;

  constructor(options: ClaudeCodeAdapterOptions = {}) {
    super();
    this.options = options;
  }

  protected spawnSpec(): AgentProcessSpec {
    return {
      command: this.options.command ?? 'claude',
      args: buildClaudeCodeArgs(this.options),
      cwd: this.options.cwd ?? process.cwd(),
      env: this.options.env,
    };
  }

  sendPrompt(text: string): void {
    if (!this.started && !this.exited) {
      this.start();
    }
    if (this.exited) return;

    const legacyResolution = parseLegacyApprovalResolution(text);
    if (legacyResolution) {
      this.resolveToolCall(legacyResolution);
      return;
    }

    this.sawPartialThisTurn = false;
    this.sawPartialThinkingThisTurn = false;
    this.sawTextThisTurn = false;

    this.writeJson({
      type: 'user',
      message: {
        role: 'user',
        content: [{ type: 'text', text }],
      },
    });
  }

  resolveToolCall(resolution: ToolCallResolution): void {
    const pending = this.takePendingControlRequest(resolution);
    if (!pending) return;

    const allowed =
      resolution.decision === 'allow' || resolution.decision === 'approved';

    const responseBody = allowed
      ? {
          behavior: 'allow' as const,
          updatedInput: pending.input ?? {},
        }
      : {
          behavior: 'deny' as const,
          message: resolution.reason ?? 'Denied by Hextrail policy',
        };

    this.writeJson({
      type: 'control_response',
      response: {
        subtype: 'success',
        request_id: pending.requestId,
        response: responseBody,
      },
    });
  }

  override interrupt(): void {
    if (this.exited || !this.child?.pid) {
      this.finish(null, 'SIGINT');
      return;
    }

    this.writeJson({
      type: 'control_request',
      request_id: `intr_${randomUUID()}`,
      request: { subtype: 'interrupt' },
    });

    if (this.interruptTimer) {
      clearTimeout(this.interruptTimer);
    }
    this.interruptTimer = setTimeout(() => {
      this.interruptTimer = null;
      if (!this.exited) {
        this.killTree('SIGINT');
      }
    }, INTERRUPT_FALLBACK_MS);
    this.interruptTimer.unref();
  }

  protected override onProcessExit(
    _code: number | null,
    _signal: NodeJS.Signals | null,
  ): void {
    if (this.interruptTimer) {
      clearTimeout(this.interruptTimer);
      this.interruptTimer = null;
    }
    this.pendingControlRequests.clear();
  }

  protected handleStdoutLine(line: string): void {
    const msg = parseJsonRecord(line);
    if (!msg) {
      this.emit({ kind: 'pty_output', data: { stream: 'stdout', text: line } });
      return;
    }

    const type = typeof msg.type === 'string' ? msg.type : '';
    switch (type) {
      case 'system':
        this.handleSystemMessage(msg);
        break;
      case 'stream_event':
        this.handleStreamEvent(msg);
        break;
      case 'assistant':
        this.handleAssistantMessage(msg);
        break;
      case 'user':
        this.handleUserMessage(msg);
        break;
      case 'control_request':
        this.handleControlRequest(msg);
        break;
      case 'result':
        this.handleResultMessage(msg);
        break;
      default:
        break;
    }
  }

  private handleSystemMessage(msg: Record<string, unknown>): void {
    if (msg.subtype !== 'init') return;

    const data: Record<string, unknown> = { status: 'running' };
    const sessionId = readString(msg, 'session_id', 'sessionId');
    if (sessionId !== undefined) data.providerSessionId = sessionId;
    const model = readString(msg, 'model');
    if (model !== undefined) data.model = model;
    const permissionMode = readString(msg, 'permissionMode', 'permission_mode');
    if (permissionMode !== undefined) data.permissionMode = permissionMode;
    const cwd = readString(msg, 'cwd');
    if (cwd !== undefined) data.cwd = cwd;

    this.emit({ kind: 'status_change', data });
  }

  private handleStreamEvent(msg: Record<string, unknown>): void {
    const event = isRecord(msg.event) ? msg.event : msg;
    if (event.type !== 'content_block_delta') return;

    const delta = isRecord(event.delta) ? event.delta : null;
    if (!delta) return;

    if (delta.type === 'text_delta' && typeof delta.text === 'string') {
      this.sawPartialThisTurn = true;
      this.sawTextThisTurn = true;
      this.emit({
        kind: 'assistant_delta',
        data: { text: delta.text, partial: true },
      });
      return;
    }

    if (delta.type === 'thinking_delta' && typeof delta.thinking === 'string') {
      this.sawPartialThinkingThisTurn = true;
      this.emit({
        kind: 'assistant_delta',
        data: { text: delta.thinking, channel: 'thought', partial: true },
      });
    }
  }

  private handleAssistantMessage(msg: Record<string, unknown>): void {
    const message = isRecord(msg.message) ? msg.message : msg;
    const content = Array.isArray(message.content) ? message.content : [];

    let hadTextBlock = false;
    let hadThinkingBlock = false;

    for (const block of content) {
      if (!isRecord(block)) continue;

      if (block.type === 'text' && typeof block.text === 'string') {
        hadTextBlock = true;
        if (!this.sawPartialThisTurn && block.text.length > 0) {
          this.sawTextThisTurn = true;
          this.emit({
            kind: 'assistant_delta',
            data: { text: block.text },
          });
        }
      } else if (block.type === 'thinking' && typeof block.thinking === 'string') {
        hadThinkingBlock = true;
        if (!this.sawPartialThinkingThisTurn && block.thinking.length > 0) {
          this.emit({
            kind: 'assistant_delta',
            data: { text: block.thinking, channel: 'thought' },
          });
        }
      }
      // tool_use blocks are intentionally ignored here; can_use_tool control_request
      // is the authoritative policy gate.
    }

    if (hadTextBlock) {
      this.sawPartialThisTurn = false;
    }
    if (hadThinkingBlock) {
      this.sawPartialThinkingThisTurn = false;
    }
  }

  private handleUserMessage(msg: Record<string, unknown>): void {
    const message = isRecord(msg.message) ? msg.message : msg;
    const content = Array.isArray(message.content) ? message.content : [];

    for (const block of content) {
      if (!isRecord(block) || block.type !== 'tool_result') continue;

      this.sawPartialThisTurn = false;
      this.sawPartialThinkingThisTurn = false;

      const toolUseId = readString(block, 'tool_use_id', 'toolUseId') ?? null;
      const isError = block.is_error === true || block.isError === true;
      const output = extractToolResultOutput(block.content);

      this.emit({
        kind: 'tool_result',
        data: {
          toolUseId,
          ok: !isError,
          output,
        },
      });
    }
  }

  private handleControlRequest(msg: Record<string, unknown>): void {
    const requestId = readString(msg, 'request_id', 'requestId');
    const request = isRecord(msg.request) ? msg.request : null;
    if (!requestId || !request || request.subtype !== 'can_use_tool') return;

    const toolName = readString(request, 'tool_name', 'toolName') ?? 'unknown';
    const input = 'input' in request ? request.input : {};
    const toolUseId = readString(request, 'tool_use_id', 'toolUseId') ?? null;

    this.pendingControlRequests.set(requestId, {
      requestId,
      toolName,
      input,
      toolUseId,
    });

    this.emit({
      kind: 'tool_call',
      data: {
        tool: toolName,
        toolName,
        input,
        requestId,
        toolUseId,
      },
    });
  }

  private handleResultMessage(msg: Record<string, unknown>): void {
    const isError = msg.is_error === true || msg.isError === true;
    const resultText = typeof msg.result === 'string' ? msg.result : undefined;
    const subtype = readString(msg, 'subtype');

    if (!isError && resultText && resultText.length > 0 && !this.sawTextThisTurn) {
      this.emit({
        kind: 'assistant_delta',
        data: { text: resultText },
      });
    }

    if (isError) {
      const errorMessage =
        (resultText && resultText.length > 0 ? resultText : undefined) ??
        subtype ??
        'Claude result error';
      this.emit({
        kind: 'error',
        data: { message: errorMessage },
      });
    }

    const statusData: Record<string, unknown> = {
      status: isError ? 'error' : 'idle',
    };
    if (subtype !== undefined) statusData.subtype = subtype;
    const sessionId = readString(msg, 'session_id', 'sessionId');
    if (sessionId !== undefined) statusData.providerSessionId = sessionId;
    const durationMs = readNumber(msg, 'duration_ms', 'durationMs');
    if (durationMs !== undefined) statusData.durationMs = durationMs;
    const durationApiMs = readNumber(msg, 'duration_api_ms', 'durationApiMs');
    if (durationApiMs !== undefined) statusData.durationApiMs = durationApiMs;
    const numTurns = readNumber(msg, 'num_turns', 'numTurns');
    if (numTurns !== undefined) statusData.numTurns = numTurns;
    const totalCostUsd = readNumber(msg, 'total_cost_usd', 'totalCostUsd');
    if (totalCostUsd !== undefined) statusData.totalCostUsd = totalCostUsd;
    if (isRecord(msg.usage)) statusData.usage = msg.usage;

    this.emit({ kind: 'status_change', data: statusData });

    this.sawPartialThisTurn = false;
    this.sawPartialThinkingThisTurn = false;
    this.sawTextThisTurn = false;
  }

  private takePendingControlRequest(
    resolution: ToolCallResolution,
  ): PendingControlRequest | null {
    const data = isRecord(resolution.data) ? resolution.data : null;

    const requestId = data ? readString(data, 'requestId', 'request_id') : undefined;
    if (requestId !== undefined) {
      const match = this.pendingControlRequests.get(requestId);
      if (!match) return null;
      this.pendingControlRequests.delete(requestId);
      return match;
    }

    const toolUseId = data ? readString(data, 'toolUseId', 'tool_use_id') : undefined;
    if (toolUseId !== undefined) {
      for (const [key, entry] of this.pendingControlRequests) {
        if (entry.toolUseId === toolUseId) {
          this.pendingControlRequests.delete(key);
          return entry;
        }
      }
      return null;
    }

    let latestKey: string | undefined;
    for (const key of this.pendingControlRequests.keys()) {
      latestKey = key;
    }
    if (latestKey === undefined) return null;
    const latest = this.pendingControlRequests.get(latestKey) ?? null;
    this.pendingControlRequests.delete(latestKey);
    return latest;
  }
}

function readString(
  obj: Record<string, unknown>,
  ...keys: string[]
): string | undefined {
  for (const key of keys) {
    const value = obj[key];
    if (typeof value === 'string') return value;
  }
  return undefined;
}

function readNumber(
  obj: Record<string, unknown>,
  ...keys: string[]
): number | undefined {
  for (const key of keys) {
    const value = obj[key];
    if (typeof value === 'number' && Number.isFinite(value)) return value;
  }
  return undefined;
}

function extractToolResultOutput(content: unknown): unknown {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    const texts: string[] = [];
    for (const block of content) {
      if (typeof block === 'string') {
        texts.push(block);
      } else if (isRecord(block) && block.type === 'text' && typeof block.text === 'string') {
        texts.push(block.text);
      } else {
        return content;
      }
    }
    return texts.join('\n');
  }
  return content ?? '';
}

function parseLegacyApprovalResolution(text: string): ToolCallResolution | null {
  const parsed = parseJsonRecord(text);
  if (!parsed || parsed.type !== 'approval_resolved') return null;

  const rawDecision = typeof parsed.decision === 'string' ? parsed.decision : '';
  let decision: ToolCallResolutionDecision;
  if (rawDecision === 'allow' || rawDecision === 'approve' || rawDecision === 'approved') {
    decision = 'approved';
  } else if (rawDecision === 'expired') {
    decision = 'expired';
  } else if (rawDecision === 'reject' || rawDecision === 'rejected') {
    decision = 'rejected';
  } else {
    decision = 'deny';
  }

  let data: Record<string, unknown> | undefined;
  if (isRecord(parsed.data)) {
    data = parsed.data;
  } else {
    const requestId = readString(parsed, 'requestId', 'request_id');
    const toolUseId = readString(parsed, 'toolUseId', 'tool_use_id');
    if (requestId !== undefined || toolUseId !== undefined) {
      data = {};
      if (requestId !== undefined) data.requestId = requestId;
      if (toolUseId !== undefined) data.toolUseId = toolUseId;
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
