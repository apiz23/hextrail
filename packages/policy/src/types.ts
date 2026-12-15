/**
 * @hextrail/policy — pinned Phase 1 contract types.
 * See docs/agent-monitor-phase1-contract.md.
 */

export type Decision = 'allow' | 'ask' | 'deny';
export type RiskLevel = 'low' | 'medium' | 'high';

export interface PolicyRequest {
  tool: string;
  inputJson: string;
  cwd: string;
}

export interface PolicyRule {
  id: string;
  /** tool name, exact match; '*' matches any */
  tool: string;
  decision: Decision;
  risk: RiskLevel;
  /** optional regex tested against inputJson */
  match?: string;
}

export interface PolicyConfig {
  workspaceRoots: string[];
  rules?: PolicyRule[];
}

export interface PolicyOutcome {
  decision: Decision;
  risk: RiskLevel;
  ruleId: string;
  reason: string;
}
