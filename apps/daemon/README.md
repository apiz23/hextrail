# @hextrail/daemon (agentd)

Local-first coding agent monitor daemon. HTTPS + WSS on loopback by default, SQLite WAL
event store, session supervisor, allow/ask/deny policy gate, and provider-native
adapters.

Spec: `docs/agent-monitor-design.md` · Contracts: `docs/agent-monitor-phase1-contract.md`,
`docs/agent-monitor-phase2-contract.md`, `docs/agent-monitor-phase3-contract.md`,
`docs/agent-monitor-phase4-contract.md`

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

### Optional real-CLI smoke test (uses your own quota)

```bash
pnpm --filter @hextrail/daemon build
node apps/daemon/scripts/smoke-providers.mjs                 # all detected local CLIs
node apps/daemon/scripts/smoke-providers.mjs --only claude   # claude | codex | opencode
# Codex local config model override when the configured model is not available to your account:
HEXTRAIL_SMOKE_CODEX_MODEL=gpt-6-luna node apps/daemon/scripts/smoke-providers.mjs --only codex
```

The smoke script runs a tiny `Reply with exactly: OK. Do not call any tools...` prompt in a
temporary directory using the locally installed/authenticated `claude`, `codex`, or
`opencode` CLI. It never prints raw model output, credentials, or tool payloads, and it is
never run in CI.

Security: binds 127.0.0.1 only; refuse other interfaces without `--unsafe-bind`.
Auth failures deny (fail closed). No code/paths/secrets in `/api/summary`.

## Usage from the web dashboard

Stats include the sessions the web dashboard imported (`~/.hextrail/hextrail.db`,
read-only), so agents started outside `agentd` count too. The web app must run for
new sessions to be imported. Use `--dashboard-db <path>` for another file or
`--no-dashboard` to count daemon threads only.

## TLS and allowed hosts

`agentd start` serves TLS 1.3 by default with a self-signed certificate that it generates
once in `~/.hextrail/tls` (next to `--db` when set; override with `--tls-dir`).

To use your own certificate, pass both files. `agentd` only reads them:

```
node apps/daemon/dist/cli.js start --tls-cert ./box.crt --tls-key ./box.key
node apps/daemon/dist/cli.js pair --tls-cert ./box.crt
```

`pair` still connects over loopback only. With `--tls-cert` it trusts the certificate by its
SPKI pin instead of its hostname, because such a certificate does not name `127.0.0.1`.

Requests are rejected with `403` unless the `Host` header is loopback, the `--host` address,
or listed with `--allowed-host <host[:port]>` (repeatable; without a port, any port matches).
`--allowed-host` does not open the listener: non-loopback access also needs `--host` and
`--unsafe-bind`. Allowed hosts are added to a newly generated self-signed certificate; an
existing one in `--tls-dir` is reused unchanged.

## Pairing a phone on the local network

One phone can be paired at a time: approving a new one revokes the old one. The QR code is valid
for 60 seconds and works once. Put the host's network address in it with `--lan-url`,
`--tailscale-url`, or both:

```
node apps/daemon/dist/cli.js start --host 0.0.0.0 --unsafe-bind --allowed-host 192.168.1.20
node apps/daemon/dist/cli.js pair --lan-url https://192.168.1.20:8443
```

`--host 0.0.0.0` opens the port on every network the host joins, so use it on networks you trust.
Pairing approval stays loopback only. Android widgets refresh only on the host's own network, so
they need an address from it in the QR code.

## Push Wake (Optional)

When configured, `agentd` sends a strictly content-free `{"wake":true}` signal to an
optional `@hextrail/push-worker` endpoint whenever an approval is requested
(`approval_requested`). No prompts, code, titles, paths, or commands leave the daemon.

Setting credentials via environment variables is recommended over `--push-url` / `--push-token`
CLI flags so the bearer token does not appear in process listings:

```
HEXTRAIL_PUSH_WORKER_URL=https://<worker>.workers.dev/v1/wake \
HEXTRAIL_PUSH_WORKER_TOKEN=<token> \
node apps/daemon/dist/cli.js start
```

Configuration fails closed: if a push URL is set without a token (or with a non-HTTPS URL
outside loopback `127.0.0.1` / `localhost` / `[::1]`), `agentd start` exits with status 1.
