export { DemoAdapter, type DemoAdapterOptions, type DemoPromptHandler } from './adapters/demo.js';
export { ShellAdapter, type ShellAdapterOptions } from './adapters/shell.js';
export type { AgentAdapter, AgentEvent } from './adapters/types.js';
export { runCli, runPairCommand, defaultDbPath, type RunPairOptions } from './cli.js';
export {
  extractDpopHeader,
  parseDeviceDpopKey,
  verifyRequestDpop,
  type DeviceDpopKeyState,
  type DpopCheckResult,
} from './dpop.js';
export {
  checkRequestHardening,
  HostAllowlist,
  isLoopbackRemoteAddress,
  type HardeningResult,
} from './hardening.js';
export {
  DEFAULT_PAIRING_TTL_MS,
  PairingManager,
  type PairingHttpResult,
  type PairingManagerOptions,
  type PendingPairingView,
} from './pairing.js';
export { handleToolCallPolicy, type PendingToolCall, type PolicyGateResult } from './policy-gate.js';
export { redactSecrets, redactValue } from './redact.js';
export {
  DaemonServer,
  isLoopbackHost,
  type DaemonServerOptions,
  type DaemonTlsOptions,
} from './server.js';
export {
  DaemonStore,
  generateId,
  sha256Hex,
  type AddDeviceResult,
  type AuthDeviceResult,
  type CreateApprovalInput,
  type CreateThreadInput,
  type PairingTokenData,
  type ResolveApprovalResult,
} from './store.js';
export {
  Supervisor,
  ThreadNotFoundError,
  WorkspaceContainmentError,
  type CreateThreadOptions,
  type SupervisorOptions,
} from './supervisor.js';
export {
  defaultTlsDir,
  loadOrCreateTlsIdentity,
  type TlsIdentity,
  type TlsIdentityOptions,
} from './tls.js';
