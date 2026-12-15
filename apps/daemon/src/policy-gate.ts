import {
  actionHash,
  evaluatePolicy,
  type PolicyConfig,
  type PolicyOutcome,
} from '@hextrail/policy';
import type { EventKind } from '@hextrail/protocol';
import { redactValue } from './redact.js';
import type { DaemonStore } from './store.js';

export interface ToolCallContext {
  threadId: string;
  cwd: string;
  data: Record<string, unknown>;
  store: DaemonStore;
  policyConfig: PolicyConfig;
  emitEvent: (threadId: string, kind: EventKind, data: Record<string, unknown>) => void;
  onAskPending: (pending: PendingToolCall) => void;
}

export interface PendingToolCall {
  approvalId: string;
  threadId: string;
  tool: string;
  input: unknown;
  inputJson: string;
  actionHash: string;
  outcome: PolicyOutcome;
}

export type PolicyGateResult =
  | { decision: 'allow'; outcome: PolicyOutcome; tool: string }
  | { decision: 'deny'; outcome: PolicyOutcome; tool: string }
  | { decision: 'ask'; outcome: PolicyOutcome; pending: PendingToolCall };

/**
 * Evaluates a `tool_call` event through `@hextrail/policy`:
 * - `allow` -> forwards (returns `allow`)
 * - `deny` -> emits `approval_resolved` (`decision: 'denied', reason: 'policy_denied'`)
 * - `ask` -> inserts pending `approvals` row with `action_hash`, emits `approval_requested`,
 *   and invokes `onAskPending` so the supervisor pauses stdin forwarding.
 */
export function handleToolCallPolicy(ctx: ToolCallContext): PolicyGateResult {
  const tool = extractToolName(ctx.data);
  const rawInput = extractToolInput(ctx.data);
  const inputJson = typeof rawInput === 'string' ? rawInput : JSON.stringify(rawInput ?? {});

  const outcome = evaluatePolicy({ tool, inputJson, cwd: ctx.cwd }, ctx.policyConfig);

  if (outcome.decision === 'allow') {
    return { decision: 'allow', outcome, tool };
  }

  if (outcome.decision === 'deny') {
    ctx.emitEvent(
      ctx.threadId,
      'approval_resolved',
      redactValue({
        decision: 'denied',
        reason: 'policy_denied',
        ruleId: outcome.ruleId,
        tool,
        message: outcome.reason,
      }),
    );
    return { decision: 'deny', outcome, tool };
  }

  const hash = actionHash({ tool, inputJson, cwd: ctx.cwd });
  const approval = ctx.store.insertApproval({
    threadId: ctx.threadId,
    toolName: tool,
    inputJson,
    actionHash: hash,
    riskLevel: outcome.risk,
  });

  const pending: PendingToolCall = {
    approvalId: approval.id,
    threadId: ctx.threadId,
    tool,
    input: rawInput,
    inputJson,
    actionHash: hash,
    outcome,
  };

  ctx.onAskPending(pending);

  ctx.emitEvent(
    ctx.threadId,
    'approval_requested',
    redactValue({
      approvalId: approval.id,
      threadId: ctx.threadId,
      tool,
      input: rawInput,
      actionHash: hash,
      riskLevel: outcome.risk,
      ruleId: outcome.ruleId,
      reason: outcome.reason,
    }),
  );

  return { decision: 'ask', outcome, pending };
}

function extractToolName(data: Record<string, unknown>): string {
  if (typeof data.tool === 'string' && data.tool.length > 0) return data.tool;
  if (typeof data.toolName === 'string' && data.toolName.length > 0) return data.toolName;
  if (typeof data.name === 'string' && data.name.length > 0) return data.name;
  return 'unknown';
}

function extractToolInput(data: Record<string, unknown>): unknown {
  if ('input' in data) return data.input;
  if ('args' in data) return data.args;
  return data;
}
