# Agent Monitor — Phase 1 Contract (pinned)

Companion to `docs/agent-monitor-design.md`. This file pins the interfaces that the
parallel Phase 1 workstreams build against. **Do not change exported names or shapes
without updating this doc.**

## Scope — Phase 1 (local only)

Daemon core on this machine only. No QR pairing, no TLS, no mobile app, no Tailscale.
Plain HTTP/WSS bound to `127.0.0.1`. Loopback trust anchor: device tokens are minted
locally via CLI.

## Workstream ownership (disjoint paths)

| Path | Owner | Deliverable |
| :--- | :--- | :--- |
| `packages/protocol/` | Agent A (Neon) | Zod schemas + TS types for events, WS frames, errors, summary (§6) |
| `packages/policy/` | Agent A (Neon) | Rule engine, `realpath` containment, `actionHash`, `redactSecrets` + tests |
| `apps/daemon/` | Agent B (Hydrogen) | `agentd`: SQLite WAL store (§5), supervisor + 1 adapter, loopback HTTP+WSS server (§6 commands), approval gate wired to `@hextrail/policy`, CLI |

Nobody edits files outside their path. Root `pnpm-lock.yaml` is integrated by the
orchestrator after merge.

## Shared conventions (match existing repo)

- pnpm workspace (`apps/*`, `packages/*` already globbed — no root edits needed).
- ESM (`"type": "module"`), TypeScript `^5.9.3`, `strict`, `NodeNext`,
  `noUncheckedIndexedAccess`, `verbatimModuleSyntax` (copy `packages/sdk/tsconfig.json`).
- Tests: `vitest ^5` (`test` script → `vitest run`). Typecheck: `tsc --noEmit -p tsconfig.json`.
- SQLite: Node built-in `node:sqlite` (`DatabaseSync`) — same as `apps/web/src/lib/db/sqlite.ts`.
  No native sqlite deps.
- Runtime deps: `zod@^4` (protocol), `ws@^8` (daemon server). Nothing else without need.
- DB default path: `<os.homedir()>/.hextrail/agentd.db`, overridable with `--db`.
- Server default bind: `127.0.0.1:8443`, overridable `--port`. Any non-loopback bind must
  be rejected unless `--unsafe-bind` (fail closed).

## Pinned public API — `@hextrail/protocol`

All skeleton types in `packages/protocol/src/index.ts` are the contract. Agent A: keep
every exported name and shape, add zod schemas (`*Schema`), guards (`is*`), helpers,
and tests. Agent B imports only the pinned names.

Event kinds, thread statuses, WS frame unions, `SummaryResponse`, `ERROR_CODES` follow
design doc §5–§6 verbatim.

## Pinned public API — `@hextrail/policy`

`evaluatePolicy(req, cfg)`, `actionHash(req)`, `isWithin(root, target)`,
`redactSecrets(text)`, types `Decision | RiskLevel | PolicyRequest | PolicyConfig | PolicyRule | PolicyOutcome`
in `packages/policy/src/index.ts`. The skeletons ship **working minimal defaults**
(so Agent B is unblocked). Agent A replaces internals, keeps signatures, and must keep
B-callable behavior: same tool `bash` → `ask` by default; read-only tools → `allow`;
path escape → `deny`.

## Daemon behavior requirements (Agent B)

1. Store applies the §5 schema exactly (WAL on). UUIDv7-ish ids may use
   `crypto.randomUUID()`; document the deviation.
2. Supervisor spawns child with `cwd` containment check via `isWithin`; kills the whole
   process tree on interrupt.
3. Adapters implement `AgentAdapter` (pinned below). Ship `ShellAdapter` (spawns any
   command, stdin/stdout line protocol) and `DemoAdapter` (scripted, for tests).
4. `ask` tool calls: insert `approvals` row, pause forwarding to the agent, broadcast
   `approval_requested`; `resolve_approval` WS command (bearer-authed) finalizes row,
   resumes; timeout (default 300 s) → `expired` + deny.
5. Every outbound WS/summary payload passes through `redactSecrets`.
6. `GET /api/summary` needs `Authorization: Bearer <token>` (devices table); wrong token →
   401 fail closed; ETag/304 supported.
7. WS handshake requires the same bearer auth; unauthenticated upgrade → close 1008.
8. CLI (`bin`): `agentd start [--db --port --unsafe-bind]`, `agentd devices add <name>
   [--widget]`, `agentd devices list|revoke <id>`, `agentd threads list`.

## Pinned adapter interface (goes in `apps/daemon/src/adapters/types.ts`)

```ts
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
```

## Definition of done (each agent)

- `pnpm --filter <each owned package> typecheck && pnpm --filter <…> test` green.
- No new runtime deps beyond the pinned ones.
- Committed on your worktree branch, conventional commits, one commit per logical unit.
- Do not push anywhere.
