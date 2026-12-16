# @hextrail/daemon (agentd)

Local-first coding agent monitor daemon. Loopback-only HTTP + WSS, SQLite WAL
event store, session supervisor, allow/ask/deny policy gate, and provider-native
adapters.

Spec: `docs/agent-monitor-design.md` · Contracts: `docs/agent-monitor-phase1-contract.md`,
`docs/agent-monitor-phase2-contract.md`, `docs/agent-monitor-phase3-contract.md`

```
pnpm --filter @hextrail/daemon build
node apps/daemon/dist/cli.js start
```

## Adapters

- `ClaudeCodeAdapter` (`claude_code`) — `claude --print --input-format stream-json --output-format stream-json` bidirectional stream-json; maps assistant/thinking text, tool results, `can_use_tool` control requests, result usage/cost; resolves policy decisions through `control_response`.
- `CodexAdapter` (`codex`) — `codex app-server --stdio` JSON-RPC 2.0; `initialize` → `thread/start` → `turn/start` / `turn/interrupt`; maps deltas, item lifecycle/tool results, token usage; answers `item/commandExecution/requestApproval` and `item/fileChange/requestApproval` via `resolveToolCall`.
- `OpenCodeAdapter` (`opencode`) — `opencode acp` Agent Client Protocol JSON-RPC; `initialize` → `session/new` (or `session/load`) → `session/prompt` / `session/cancel`; maps message/thought chunks, tool calls/results, and answers `session/request_permission` through `resolveToolCall`.
- `ShellAdapter` (NDJSON line protocol over any command) and `DemoAdapter` (scripted).
- Supervisor persists `providerSessionId` from adapter status events for future resume support. Native adapters implement optional `AgentAdapter.resolveToolCall` so policy allow/deny/approved/rejected/expired decisions reply directly in the provider protocol instead of injecting JSON control prompts.

Adapter unit tests use fake CLI child scripts over stdio (no real provider credentials
or model calls in CI).

Security: binds 127.0.0.1 only; refuse other interfaces without `--unsafe-bind`.
Auth failures deny (fail closed). No code/paths/secrets in `/api/summary`.
