import type { AgentAdapter, AgentEvent } from './types.js';

export type DemoPromptHandler = (
  text: string,
  emit: (event: AgentEvent) => void,
) => void | Promise<void>;

export interface DemoAdapterOptions {
  onPrompt?: DemoPromptHandler;
}

/**
 * Scripted in-process adapter for tests and local smoke runs.
 */
export class DemoAdapter implements AgentAdapter {
  readonly kind = 'demo';
  readonly exit: Promise<{ code: number | null; signal: NodeJS.Signals | null }>;
  readonly receivedPrompts: string[] = [];

  private readonly listeners = new Set<(e: AgentEvent) => void>();
  private readonly customHandler?: DemoPromptHandler;
  private started = false;
  private exited = false;
  private resolveExit!: (res: { code: number | null; signal: NodeJS.Signals | null }) => void;

  constructor(options: DemoAdapterOptions = {}) {
    this.customHandler = options.onPrompt;
    this.exit = new Promise((resolve) => {
      this.resolveExit = resolve;
    });
  }

  start(): void {
    if (this.started) return;
    this.started = true;
  }

  sendPrompt(text: string): void {
    if (this.exited) return;
    this.receivedPrompts.push(text);

    if (this.customHandler) {
      void this.customHandler(text, (e) => this.emit(e));
      return;
    }

    const parsed = tryParseApprovalControl(text);
    if (parsed) {
      if (parsed.decision === 'approve') {
        this.emit({
          kind: 'tool_result',
          data: {
            approvalId: parsed.approvalId,
            tool: parsed.tool,
            ok: true,
            output: `executed ${parsed.tool}`,
          },
        });
        this.emit({
          kind: 'assistant_delta',
          data: { text: `Executed ${parsed.tool}` },
        });
      } else {
        this.emit({
          kind: 'tool_result',
          data: {
            approvalId: parsed.approvalId,
            tool: parsed.tool,
            ok: false,
            error: parsed.decision,
          },
        });
      }
      return;
    }

    const lower = text.toLowerCase();
    if (lower.startsWith('bash:') || lower.includes('run bash')) {
      const cmd = text.replace(/^bash:\s*/i, '').trim() || 'echo hello';
      this.emit({
        kind: 'tool_call',
        data: { tool: 'bash', input: { command: cmd } },
      });
    } else if (lower.startsWith('read:')) {
      const file = text.replace(/^read:\s*/i, '').trim() || 'README.md';
      this.emit({
        kind: 'tool_call',
        data: { tool: 'read', input: { path: file } },
      });
    } else {
      this.emit({
        kind: 'assistant_delta',
        data: { text: `demo: ${text}` },
      });
    }
  }

  emit(event: AgentEvent): void {
    if (this.exited) return;
    for (const listener of this.listeners) {
      listener(event);
    }
  }

  interrupt(): void {
    this.finish(null, 'SIGINT');
  }

  stop(): void {
    this.finish(0, null);
  }

  onEvent(listener: (e: AgentEvent) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private finish(code: number | null, signal: NodeJS.Signals | null): void {
    if (this.exited) return;
    this.exited = true;
    this.resolveExit({ code, signal });
  }
}

function tryParseApprovalControl(
  text: string,
): { approvalId: string; decision: string; tool: string } | null {
  if (!text.startsWith('{')) return null;
  try {
    const obj = JSON.parse(text) as Record<string, unknown>;
    if (obj.type !== 'approval_resolved') return null;
    return {
      approvalId: typeof obj.approvalId === 'string' ? obj.approvalId : '',
      decision: typeof obj.decision === 'string' ? obj.decision : '',
      tool: typeof obj.tool === 'string' ? obj.tool : 'tool',
    };
  } catch {
    return null;
  }
}
