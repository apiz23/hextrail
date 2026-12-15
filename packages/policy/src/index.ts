/**
 * @hextrail/policy — pinned Phase 1 contract (docs/agent-monitor-phase1-contract.md).
 *
 * Exports:
 * - evaluatePolicy(req, cfg)
 * - actionHash(req)
 * - isWithin(root, target)
 * - redactSecrets(text)
 * - Types: Decision, RiskLevel, PolicyRequest, PolicyRule, PolicyConfig, PolicyOutcome
 */

export type {
  Decision,
  RiskLevel,
  PolicyRequest,
  PolicyRule,
  PolicyConfig,
  PolicyOutcome,
} from './types.js';

export { evaluatePolicy } from './engine.js';
export { isWithin } from './containment.js';
export { actionHash } from './action-hash.js';
export { redactSecrets } from './redact.js';
