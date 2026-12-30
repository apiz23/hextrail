import type { EventKind } from '@hextrail/protocol';

export interface AgentEvent {
  kind: EventKind;
  data: Record<string, unknown>;
}

export type ToolCallResolutionDecision =
  | 'allow'
  | 'deny'
  | 'approved'
  | 'rejected'
  | 'expired';

/**
 * Policy-gate resolution delivered to provider-native adapters that pause a
 * tool call/approval request. Legacy adapters without `resolveToolCall` keep
 * receiving the JSON control payload through `sendPrompt`.
 */
export interface ToolCallResolution {
  decision: ToolCallResolutionDecision;
  tool: string;
  input?: unknown;
  /** Original `tool_call` event data (may carry itemId/toolCallId/requestId). */
  data?: Record<string, unknown>;
  reason?: string;
}

export interface AgentAdapter {
  readonly kind: string;
  start(): void;
  sendPrompt(text: string): void;
  interrupt(): void;
  stop(): void;
  onEvent(listener: (e: AgentEvent) => void): () => void;
  readonly exit: Promise<{ code: number | null; signal: NodeJS.Signals | null }>;
  /** Optional: native protocol adapters resolve pending approvals directly. */
  resolveToolCall?(resolution: ToolCallResolution): void;
}
