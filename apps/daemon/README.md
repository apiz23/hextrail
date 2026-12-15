# @hextrail/daemon (agentd)

Local-first coding agent monitor daemon. Phase 1: loopback-only HTTP + WSS,
SQLite WAL event store, session supervisor, allow/ask/deny policy gate.

Spec: `docs/agent-monitor-design.md` · Contract: `docs/agent-monitor-phase1-contract.md`

```
pnpm --filter @hextrail/daemon build
node apps/daemon/dist/cli.js start
```

Security: binds 127.0.0.1 only; refuse other interfaces without --unsafe-bind.
Auth failures deny (fail closed). No code/paths/secrets in /api/summary.
