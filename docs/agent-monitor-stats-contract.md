# Agent Monitor — Read-Only Stats Monitoring Contract

Companion to `docs/agent-monitor-design.md` and Phase 1–4 contracts. Adds the
monitor-only **statistics** layer promised by the phone pivot: tokens, cache,
turns, tools, errors, and reported/estimated cost aggregated locally by `agentd`
and displayed on the unlocked read-only mobile app.

## Scope

- **Read-only** aggregate usage/activity stats. No prompts, code, file paths,
  raw commands, or secrets in the response.
- **Unlocked full-scope phone only:** `GET /api/stats` requires a paired full-scope
  device bearer token plus DPoP when the device has a real public key (same auth
  as `/api/threads`).
- **Widget wants stats too:** `GET /api/summary` (widget `status:read` bearer token)
  gains an optional additive `stats: StatsTotals` field with **today's** aggregate
  token/cost/cache/turn/tool/error totals only (no provider/model breakdowns, thread
  titles are existing summary behavior, never code/paths/commands/raw commands).
  Widgets show today's spend/tokens/cache compactly alongside status counts.
  `/api/summary` still caps response `< 1536` bytes (trim items first, then keep stats
  compact) and ETag includes `stats`.
- **Local-only:** computed from the daemon's existing SQLite WAL store; no outbound
  calls, no new database schema (an additive `idx_events_created_at` index is OK).

## Pinned `@hextrail/protocol` additions (already exported)

`StatsTokenFields`, `StatsTotals`, `StatsProviderRow`, `StatsModelRow`,
`StatsDailyRow`, `StatsToolRow`, `StatsStatusCounts`, `StatsResponse` (+ `*Schema`,
`is*`, `parseStatsResponse`, `parseStatsResponseJson`, `safeParseStatsResponse`).

Normalized token fields: `inputTokens`, `outputTokens`, `cacheReadTokens`,
`cacheWriteTokens`, `totalTokens` (sum of the four), `cacheHitRate` (0..1 =
cacheRead / (input + cacheRead), 0 when denominator 0), `turns`,
`reportedCostUsd`, `estimatedCostUsd`, `totalCostUsd` (= reported + estimated).
`totals` additionally has `toolCalls`, `approvalRequests`, `errors`.
`statusCounts` mirrors `/api/summary` counts (`waitingApproval`, `running`,
`error`, `idle`). `unpricedModels` lists unique model names that had tokens but no
price match.

## Daemon behavior

### Widget summary stats (`GET /api/summary`)

- Uses existing bearer `widgetToken` (`status:read`) auth; no DPoP (unchanged).
- Includes `stats` = today's `StatsTotals` (same aggregation as `GET /api/stats?days=1`
  totals: tokens, cache hit rate, turns, reported/estimated/total cost, toolCalls,
  approvalRequests, errors) computed over the last 24h (`now - 86_400_000`).
- ETag state hash includes `host`, `counts`, `items`, and `stats` so token/cost
  changes invalidate widgets. The size trim loop removes `items` from the end until
  JSON < 1536 bytes; stats stays (compact numeric fields).
- No raw prompts/code/paths/commands/tools lists in `/api/summary`; only the aggregate
  `stats` numbers. Widgets display `Today $0.42 · 1.2M tok · 68% cache` (small:
  compact line/footer; medium: stats strip) with existing status hero/rows.

### Endpoint

`GET /api/stats?days=<1..30>` (default `1`; invalid/out-of-range -> `400 bad_request`).
- Full-scope bearer auth + DPoP verification required (legacy `{}` key devices stay
  bearer-only; widget token -> `403 forbidden`; unauthenticated -> `401`).
- `Cache-Control: no-store`; response is JSON `StatsResponse` (`ts` = now,
  `windowDays`, `windowStart = now - days * 86_400_000`, totals, statusCounts,
  byProvider, byModel, byTool, daily, unpricedModels).
- `daily` has one row per UTC day from `windowStart` through now (at most 30 rows,
  zero-filled, ascending by day).
- Deterministic sorting: `byProvider`/`byModel` by `totalTokens` desc then
  id asc; `byTool` by `calls` desc then tool asc (cap 20); `unpricedModels` sorted;
  `byModel` cap 20; `daily` ascending; `byProvider` all providers in window.
- `toolCalls` counts `tool_call` events; `approvalRequests` counts
  `approval_requested` events; `errors` counts `error` events plus `status_change`
  with `status: 'error'`; `byTool` maps `tool`/`toolName`/`name` (fallback
  `'unknown'`) and errors from `tool_result` with `ok === false`/`isError` or
  `error` event with matching tool if present. `redactSecrets` applied to tool
  names / model labels / response strings just in case.

### Usage extraction from existing event payloads

Events are read from SQLite (`events` joined to `threads` for provider/model) where
`created_at >= windowStart`. No new persisted usage table is required.

- **Claude Code** (`status_change` with result fields): `usage` may be snake_case
  (`input_tokens`, `output_tokens`, `cache_read_input_tokens`,
  `cache_creation_input_tokens`) or camelCase (`inputTokens`, `outputTokens`,
  `cacheReadTokens`, `cacheWriteTokens`, `cacheReadInputTokens`, `cacheCreation...`);
  `totalCostUsd`/`total_cost_usd` is reported cost. Count one turn for usage-bearing
  result events (or `numTurns`? count 1 per completed result event to avoid
  overcounting cumulative usage).
- **Codex** (`status_change` with `tokenUsage`): use `tokenUsage.last` breakdown
  when present (otherwise `tokenUsage.total`) with fields `inputTokens`,
  `outputTokens`, `cachedInputTokens` -> `cacheReadTokens`,
  `cacheWriteInputTokens` -> `cacheWriteTokens`; count one turn per usage-bearing
  turn/completed event. Reported cost absent.
- **OpenCode/others**: no usage fields yet -> contributes turns/tools/approvals
  only (documented gap).
- **Cost estimation**: if an event has a reported numeric cost, add to
  `reportedCostUsd` and do not estimate that event. Otherwise if a model matches
  the compact built-in pricing catalog in `stats.ts` (pattern, input/output/
  cacheRead/cacheWrite USD per 1M tokens), add to `estimatedCostUsd`. Unknown
  models with non-zero tokens go to `unpricedModels` (still count tokens). Keep
  the catalog documented and easy to extend.
- Model resolution: event payload `model` if non-empty string, else thread `model`,
  else `'unknown'`. Provider from thread `provider` (fall back `'shell'` if
  unexpected? validate against protocol Provider).

### Files

- `apps/daemon/src/stats.ts` — pure `buildStatsResponse(input)` aggregator +
  `extractUsageFromEvent`/pricing helpers; unit-testable with injected events/now.
- `apps/daemon/src/store.ts` — additive `listStatsEvents(sinceMs)` returning events
  joined with thread provider/model/title? (no cwd needed) and `CREATE INDEX IF NOT
  EXISTS idx_events_created_at ON events(created_at)`.
- `apps/daemon/src/server.ts` — route, auth+DPoP, query parse, `Cache-Control:
  no-store`, `redactValue` defense-in-depth.
- `apps/daemon/src/index.ts` — export stats helpers/types.
- `apps/daemon/src/__tests__/stats.test.ts` — unit + HTTP endpoint tests.

## Mobile + native widget behavior (`apps/mobile`)

- **Home-screen widgets show stats** (primary aim): update iOS WidgetKit
  `WidgetState.swift` `SummaryResponse` to decode optional `stats`; small 2x2 shows
  priority hero + footer `Today $X · Y tok`; medium 4x2 adds stats strip
  `Today $X · Y tok · Z% cache` above up to 3 thread rows. Update Android Glance
  `WidgetState.kt`/`HextrailGlanceWidget.kt` similarly. Keep stale/asleep/freshness
  rules, fail-closed `PAIR REQUIRED`, lock-screen privacy (aggregates only; no
  code/paths/commands/titles beyond existing).
- **Stats is the home screen** after pair/boot (read-only monitor): window toggle
  `Today` (`days=1`) / `7d` / `30d`; refresh + error/empty/loading states; pulls
  `GET /api/stats?days=N` with `Authorization: Bearer <bearerToken>` + DPoP header
  (`createDpopHeader`, method GET, path `/api/stats?days=N`, body `''`).
- Key UI: hero cards (Est. spend `totalCostUsd`, total tokens, cache hit %,
  turns); token breakdown (input/output/cache read/cache write); tool calls,
  approvals waiting, errors, live `statusCounts`; provider breakdown bars; model
  rows; daily token bar mini-chart (7d/30d); top tools; unpriced-model note.
  Values formatted compactly (`1.2M`, `$0.42`, `68%`); no code/paths/commands.
- Navigation: Stats home with clear buttons to `Threads` (live status list) and
  `Settings`; Threads screen links back to Stats (`Stats` chip) and keeps
  monitor-only read-only detail/diff; Settings keeps diagnostics, re-pair, revoke,
  plus link back to Stats. Pairing remains onboarding; after pairing land on Stats.
- Pure-TS `src/lib/stats.ts`: auth/DPoP request builder, `fetchStats` with injected
  fetch, `parseStatsResponse` validation, formatting helpers (`formatCompactTokens`,
  `formatUsd`, `formatPercent`, `computeProviderShare`) with Vitest tests. Failure
  states fail closed and never render unvalidated payloads.
- No remote commands anywhere; all existing monitor-only guarantees/tests remain.

## Verification

- `pnpm --filter @hextrail/protocol typecheck && pnpm --filter @hextrail/protocol test`
- `pnpm --filter @hextrail/daemon typecheck && pnpm --filter @hextrail/daemon test`
- `pnpm --filter @hextrail/mobile typecheck && pnpm --filter @hextrail/mobile test`
- Root `pnpm typecheck && pnpm test && pnpm privacy:check` green.
