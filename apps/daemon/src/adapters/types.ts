import type { EventKind } from '@hextrail/protocol';

export interface AgentEvent {
  kind: EventKind;
  data: Record<string, unknown>;
}

export interface AgentAdapter {
  readonly kind: string;
  start(): void;
  sendPrompt(text: string): void;
  interrupt(): void;
  stop(): void;
  onEvent(listener: (e: AgentEvent) => void): () => void;
  readonly exit: Promise<{ code: number | null; signal: NodeJS.Signals | null }>;
}
