export { DemoAdapter, type DemoAdapterOptions, type DemoPromptHandler } from './adapters/demo.js';
export { ShellAdapter, type ShellAdapterOptions } from './adapters/shell.js';
export type { AgentAdapter, AgentEvent } from './adapters/types.js';
export { runCli, defaultDbPath } from './cli.js';
export { handleToolCallPolicy, type PendingToolCall, type PolicyGateResult } from './policy-gate.js';
export { redactSecrets, redactValue } from './redact.js';
export { DaemonServer, isLoopbackHost, type DaemonServerOptions } from './server.js';
export {
  DaemonStore,
  generateId,
  sha256Hex,
  type AddDeviceResult,
  type AuthDeviceResult,
  type CreateApprovalInput,
  type CreateThreadInput,
  type ResolveApprovalResult,
} from './store.js';
export {
  Supervisor,
  ThreadNotFoundError,
  WorkspaceContainmentError,
  type CreateThreadOptions,
  type SupervisorOptions,
} from './supervisor.js';
