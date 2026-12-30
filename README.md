# Hextrail

[![CI](https://github.com/apiz23/hextrail/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/apiz23/hextrail/actions/workflows/ci.yml)
[![CodeQL](https://github.com/apiz23/hextrail/actions/workflows/codeql.yml/badge.svg?branch=main)](https://github.com/apiz23/hextrail/actions/workflows/codeql.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://github.com/apiz23/hextrail/blob/main/LICENSE)
[![Node](https://img.shields.io/badge/node-%3E%3D22.5.0-brightgreen.svg)](https://nodejs.org/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.9-3178C6.svg?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![local-first](https://img.shields.io/badge/local--first-100%25-8A2BE2.svg)](#)
[![telemetry](https://img.shields.io/badge/telemetry-none-success.svg)](#)
[![PRs Welcome](https://img.shields.io/badge/PRs-welcome-brightgreen.svg)](https://github.com/apiz23/hextrail/pulls)

![Hextrail landing page](docs/screenshots/landing.png)

**100% local-first flight recorder and read-only monitor for AI coding agents.** Built on Node 22+'s built-in SQLite (`node:sqlite`) — zero cloud accounts, zero external databases, zero outbound telemetry.

Hextrail is two things that share one local-first philosophy:

- **A flight recorder** for AI coding agents. It imports sessions from Claude Code, Codex, Antigravity, and Gemini CLI, accepts `@hextrail/sdk` and OpenTelemetry OTLP/HTTP JSON traces (including OpenCode and custom runtimes via SDK/OTLP), and keeps token spend, cache hits, spans, errors, and `SKILL.md` drift across Claude Code, Codex, Antigravity, Shared Agents, Cursor, and OpenCode in one SQLite file you can copy, back up, or delete.
- **A local agent monitor.** `agentd` is a standalone local daemon that supervises coding agent threads, pauses risky tool calls behind a host-side `allow / ask / deny` policy gate, and streams live thread status + diffs read-only to one paired phone over Tailscale or opt-in LAN — with TLS 1.3 + SPKI pinning and DPoP-signed requests instead of any cloud relay. The phone is a monitor-only viewer: it never sends prompts, approves or rejects tool calls, interrupts runs, or executes remote commands. Remote approvals stay in your coding client (for example T3 Code). It also aggregates local read-only **stats monitoring** — tokens, cache hit rate, estimated/reported USD spend, turns, tool calls, approvals, and errors by provider, model, and day — for the unlocked phone's Stats-first home (`GET /api/stats?days=1..30`) and today's compact totals on home-screen widgets (`GET /api/summary`).

## Screenshots

Screenshots use demo data from a local, temporary database. The agent monitor previews show the read-only phone monitor (Stats home, live thread status + diff viewer) and Phase 3 home-screen widget layout mockups that include today's stats aggregates. Widget and Live Activities source + tests are in place; the native Xcode/Gradle build is still pending.

| Dashboard overview | Trace waterfall |
| --- | --- |
| [![Overview](docs/screenshots/overview.png)](docs/screenshots/overview.png) | [![Trace waterfall](docs/screenshots/traces.png)](docs/screenshots/traces.png) |

| Skills Hub | Add new skill |
| --- | --- |
| [![Skills Hub](docs/screenshots/skills.png)](docs/screenshots/skills.png) | [![Add new skill](docs/screenshots/add-skill.png)](docs/screenshots/add-skill.png) |

| Mobile Stats home (read-only monitor) | Agent monitor (read-only phone + widget stats preview) |
| --- | --- |
| [![Mobile Stats home](docs/screenshots/mobile-stats.png)](docs/screenshots/mobile-stats.png) | [![Agent monitor](docs/screenshots/agent-widget.png)](docs/screenshots/agent-widget.png) |

The mobile Stats home preview shows the read-only Today / 7d / 30d stats view (`GET /api/stats?days=1..30`, full-scope bearer + DPoP); the agent monitor preview shows the read-only phone thread list and home-screen widget mockups with today's spend/token/cache aggregates (`GET /api/summary`). No approve/reject controls, prompt inputs, or remote command actions exist anywhere on the phone or widgets.

The same images are served by the Next.js landing page from `apps/web/public/screenshots/`.

## Quick start

### 1. Run with one command (`npx hextrail`)

Requires **Node.js >= 22.5.0**:

```bash
npx hextrail
```

Or install globally:

```bash
npm install -g hextrail
hextrail
```

Hextrail starts on `http://127.0.0.1:3737`, stores everything locally in `~/.hextrail/hextrail.db`, and opens the landing page in your browser. The dashboard lives at `/overview`.

Useful CLI subcommands:

```bash
hextrail stats                 # Summarize traces, tokens, USD cost, providers & models
hextrail stats --days 7        # Filter stats to the last 7 days
hextrail skills                # Scan local AI provider skills & check content drift
hextrail skills add <source>   # Install local SKILL.md, folder, or git repo across providers
hextrail sync                  # Trigger local session sync on a running server
```

To enable the optional self-hosted login lock, set `HEXTRAIL_PASSWORD` (see below) or pass `--password` to the CLI. Keep the value out of source control.

### 2. Run from source (monorepo)

```bash
pnpm install
pnpm dev
```

Open `http://localhost:3000` for the landing page; the dashboard is at `http://localhost:3000/overview`. In local development, localhost opens directly with no login screen.

### 3. Optional Docker (self-hosted)

```bash
docker build -t hextrail .
docker run -d \
  --name hextrail \
  -p 3000:3000 \
  -v hextrail-data:/data \
  -e HEXTRAIL_PASSWORD \
  hextrail
```

Data persists in `/data/hextrail.db` (`HEXTRAIL_DB_PATH=/data/hextrail.db`) with a built-in container healthcheck against `/api/health`.

### 4. Try the agent monitor locally

`agentd` is in `apps/daemon` and is not published to npm yet; build it from source. The root `pnpm build:agent` compiles the shared protocol, policy, and crypto packages.

```bash
pnpm build:agent
pnpm --filter @hextrail/daemon build

# Start HTTPS + WSS on 127.0.0.1:8443 (TLS 1.3 on by default; loopback only unless --unsafe-bind)
node apps/daemon/dist/cli.js start

# In another terminal: print a 60-second t3pair:// QR payload and prompt for the 4-digit SAS confirmation
node apps/daemon/dist/cli.js pair --url https://127.0.0.1:8443

node apps/daemon/dist/cli.js devices list
node apps/daemon/dist/cli.js devices revoke <deviceId>
```

The mobile app is a read-only monitor: the Expo/React Native source in `apps/mobile` (not yet on app stores) pairs with `agentd`, lands on a **Stats-first home** after pairing (Today / 7d / 30d cards, spend/tokens/cache/turns, token breakdown, provider bars, model rows, daily mini chart, top tools, and Stats / Settings navigation). `GET /api/stats?days=1..30` requires the paired full-scope device bearer token plus DPoP and is aggregated locally from `agentd`'s SQLite WAL; it contains only aggregate numbers (no prompts, code, file paths, raw commands, or secrets). The app has no prompt input, approve/reject, interrupt, or remote-control actions:

```bash
pnpm --filter @hextrail/mobile test
pnpm --filter @hextrail/mobile start
```

Home-screen widgets (iOS WidgetKit / Android Glance) stay `status:read` bearer-only against `GET /api/summary`, whose optional additive `stats` field carries only today's aggregate totals so small/medium widgets can show `Today $0.42 · 1.8M tok · 68% cache` alongside running / needs-approval counts. Pairing approval issues the native widget token on a keyless widget-scoped companion consumer linked to the paired phone (`parent_device_id`); the keyed phone device keeps strict DPoP, and revoking the phone cascades to its widget companion. Widget and Live Activities source plus pure-TS tests are implemented; the `expo prebuild` output is committed under `apps/mobile/ios` and `apps/mobile/android`, while the Xcode widget extension target and device verification are still pending.

## Menu bar widget (macOS)

A [SwiftBar](https://github.com/swiftbar/SwiftBar) plugin (also works in xbar) shows today's spend and tokens in the menu bar, e.g. `◆ $1.42 · 1.5M`, and expands into budget, token, burn-rate and sync details. It reads `GET /api/widget` from a running Hextrail server and needs only Node.js (no extra packages).

```bash
brew install --cask swiftbar
PLUGINS="$HOME/Library/Application Support/SwiftBar/Plugins"   # or the folder you picked in SwiftBar
mkdir -p "$PLUGINS"
chmod +x scripts/widgets/swiftbar/hextrail.10s.sh scripts/widgets/swiftbar/hextrail-menu.mjs
ln -sf "$PWD/scripts/widgets/swiftbar/hextrail.10s.sh" "$PLUGINS/hextrail.10s.sh"
```

- Refreshes every 10 seconds (the `10s` in the filename).
- `HEXTRAIL_BASE_URL` (default `http://127.0.0.1:3000`) points the widget at your server; use `http://127.0.0.1:3737` for `npx hextrail`. `HEXTRAIL_WINDOW` (default `24h`) sets the usage window. Set them in SwiftBar's plugin environment or your shell profile.
- Assumes the default localhost, no-password mode; with `HEXTRAIL_PASSWORD` set the widget shows a login error instead of data.
- Turns red at 90% of the daily budget or above a 10% error rate, and shows `◆ offline` when the server is not running.

## What you get

- **Provider & Token Monitor** — Automatically imports and tracks sessions, token usage (input, output, cache read/write), and estimated USD spend across **Claude Code**, **Codex**, **Antigravity**, and **Gemini CLI**, plus **OpenTelemetry OTLP/HTTP JSON** (`POST /api/v1/otlp/v1/traces`) and **`@hextrail/sdk`** (`POST /api/v1/traces`).
- **Skills Hub** — Scans local `SKILL.md` directories across Claude Code, Codex, Antigravity, Shared Agents (`~/.agents`), Cursor, OpenCode, and the current workspace. Detects content drift and missing placements, shows diffs, supports bulk non-destructive sync (`POST /api/skills/sync`), and tracks skill usage across traces.
- **Trace Waterfall + Diff** — Inspect multi-span execution waterfalls, latency, span attributes, error payloads, side-by-side trace diffs, and JSON exports.
- **Agent Monitor (`agentd`)** — Local-only host daemon over HTTP/WSS with SQLite WAL event storage, process-group supervision, provider-native adapters (`ClaudeCodeAdapter` stream-json, `CodexAdapter` app-server JSON-RPC, `OpenCodeAdapter` ACP) plus `ShellAdapter` + `DemoAdapter`, and a host-side `allow / ask / deny` policy engine with `realpath` workspace containment, single-use action-hash approvals, and secret redaction. Its read-only monitoring surface adds bearer-authenticated `/api/summary` (ETag/304, read-only widget scope, optional today-stats aggregates), local **stats monitoring** at `GET /api/stats?days=1..30` (full-scope bearer + DPoP, tokens/cache/USD/turns/tools/errors, provider/model/daily breakdowns, `Cache-Control: no-store` JSON, aggregates only), TLS 1.3 + SPKI pinning, 60-second QR + 4-digit SAS pairing, Ed25519 DPoP-style compact JWS request signing, strict Host/Origin hardening, single-device revocation, and an Expo/React Native read-only monitor with a Stats-first home plus thread list, live status stream, diff view, and settings — no phone prompts, approvals, interrupts, or remote control.
- **100% Local Privacy** — All traces, spans, projects, API keys, and sync watermarks live in a single local SQLite file (`~/.hextrail/hextrail.db` or `./.hextrail/hextrail.db`) in WAL mode. `agentd` keeps its own local database at `~/.hextrail/agentd.db` (override with `--db`) and computes stats aggregation in-process from that SQLite WAL with no new persisted usage table and zero outbound calls. Zero outbound telemetry leaves your machine.

## Agent monitor architecture & status

Design and contracts:

- [Architecture & design spec](docs/agent-monitor-design.md) — threat model, schema, WS protocol, pairing flow, widget states.
- [Visual architecture diagram](docs/agent-monitor-diagram.html) — open locally in a browser.
- [Phase 1 contract](docs/agent-monitor-phase1-contract.md), [Phase 2 contract](docs/agent-monitor-phase2-contract.md), [Phase 3 contract](docs/agent-monitor-phase3-contract.md), and [Phase 4 contract](docs/agent-monitor-phase4-contract.md).
- [Read-only stats monitoring contract](docs/agent-monitor-stats-contract.md) — `/api/stats` response/auth/privacy, `/api/summary` today stats field, pricing catalog, and mobile Stats-first home + widget stats behavior.

Roadmap status (aligned with the design spec):

- **Phase 1 — Daemon core (complete):** `@hextrail/protocol`, `@hextrail/policy`, and `agentd` loopback server; SQLite WAL store; supervisor; `ShellAdapter` + `DemoAdapter`; approval gate with expiry + fail-closed decisions; `/api/summary` with read-only widget token and ETag/304.
- **Phase 2 — Monitor MVP (complete):** `@hextrail/crypto` (pairing QR payload, SPKI fingerprint, Ed25519 device keys, `dpop+jwt` compact JWS signing/verification, replay cache); `agentd` TLS 1.3 server, strict Host allowlist, Origin rejection, QR pairing manager + admin confirm flow, CLI `pair` command, DPoP replay protection, instant revoke; read-only Expo/RN live viewer (pairing, thread list, live status stream, diff view, settings) + pure-TS client logic with tests; read-only `status:read` widget token and `GET /api/summary` (ETag/304).
- **Phase 3 — Home-screen widgets (wiring + stats layouts done; native build next):** `apps/mobile/widgets` ships WidgetKit (iOS) and Glance (Android) small/medium layouts with freshness/stale/asleep states and today's stats aggregates from `GET /api/summary` (`stats: StatsTotals` — compact today spend/tokens/cache; lock-screen safe numeric aggregates only), plus the local `HextrailWidgetBridge` Expo module and `withHextrailWidgets` config plugin to sync widget config/token (App Group + Keychain / SharedPreferences + Keystore), register the Android receiver/resources/Gradle deps, and copy widget sources during prebuild. The generated native projects are committed. Remaining: Xcode Widget Extension target, full app builds, device verification and store distribution. The `status:read` widget token and `GET /api/summary` (with optional today `stats`) already ship in `agentd`; the current landing/README screenshots show a Phase 3 layout preview.
- **Phase 4 — Optional push, Live Activities, signed releases & privacy gate (implemented; native iOS build next):** `apps/push-worker` ships the optional stateless Cloudflare Worker (`POST /v1/wake`, strict content-free `{"wake":true}` + optional opaque `aead`, zero logs/storage/CORS) alongside an opt-in `agentd` wake notifier (`HEXTRAIL_PUSH_WORKER_URL` / `HEXTRAIL_PUSH_WORKER_TOKEN`); `apps/mobile` adds lock-screen-safe, read-only iOS Live Activities scaffolds (`NSSupportsLiveActivities`, aggregate counts only, `t3app://threads` / `t3app://pair`); release workflows add GitHub artifact build provenance attestations (`actions/attest-build-provenance@v2`) alongside npm OIDC Trusted Publishing (`--provenance`); and CI runs a static zero-egress audit (`scripts/privacy-check.mjs`). Remaining: native ActivityKit bridge, Live Activity Xcode build and app-store distribution.
- **Read-only stats monitoring extension (daemon + mobile + widget code/tests done; native widget/Live Activities build pending):** `packages/protocol` exports `StatsResponse` schemas (`StatsTotals`, provider/model/daily/tool rows, guards/parsers). `agentd` serves `GET /api/stats?days=1..30` (default 1; full-scope device bearer + DPoP; widget token and unauthenticated calls are rejected; `Cache-Control: no-store`; deterministic sorting, unpriced-model list, secret redaction defense-in-depth) aggregated in-process from SQLite WAL events using the documented built-in pricing catalog; `GET /api/summary` includes optional today-only `stats` totals and keeps its `<1536`-byte cap and ETag-aware caching. `apps/mobile` is Stats-first after pairing: Today / 7d / 30d toggle, hero spend/tokens/cache/turns cards, token breakdown, provider bars, model rows, daily mini chart, top tools, and Stats / Settings navigation. Pure-TS stats formatting/client logic and widget summary decoding have tests. Remaining: Xcode widget/Live Activities targets, full native app builds and device verification. No remote control anywhere.

Adapter status: `agentd` ships `ClaudeCodeAdapter` (`claude --print --input-format stream-json --output-format stream-json`), `CodexAdapter` (`codex app-server --stdio` JSON-RPC 2.0), `OpenCodeAdapter` (`opencode acp` Agent Client Protocol), `ShellAdapter`, and `DemoAdapter`. Native adapters implement `resolveToolCall` so policy allow/deny/approved/rejected/expired decisions answer provider permission requests directly (for example Claude `control_response`, Codex approval decisions, ACP `session/request_permission`). Unit tests use fake CLI scripts over stdio; real-CLI/device integration is a good next contribution area.

### Agent monitor security model (summary)

- **Fail closed:** auth failures, unreachable hosts, unknown/missing `Host` headers, any `Origin` header, and host-side policy approval timeouts deny by default.
- **Loopback by default:** `agentd` binds `127.0.0.1:8443`; non-loopback binds require explicit `--unsafe-bind` plus an allowed-host configuration.
- **Direct transport only:** Tailscale WireGuard (recommended) or opt-in LAN, with TLS 1.3 and out-of-band SPKI hash pinning from the QR payload. No creator backend, accounts, or cloud code relay.
- **Single-device pairing:** 60-second single-use pairing token, 4-digit SAS confirmation on the host, rate-limited exchange attempts, and atomic revocation of the previous device (connected sockets close with `1008`).
- **Read-only phone monitor:** the paired phone is view-only (Stats-first home, live thread status, diffs, settings), with no prompt input, approve/reject, interrupts, or remote command execution. Tool approvals, policy edits, workspace roots, and new pairings stay on the host (or in the coding client). `GET /api/stats?days=1..30` is restricted to the unlocked paired full-scope device bearer + DPoP signing and returns strictly aggregate usage/activity numbers — no prompts, code, file paths, raw commands, tool arguments, or secrets (redaction applied as defense-in-depth); widget tokens receive `403`. The widget token is read-only (`status:read`): `/api/summary` is capped `< 1536` bytes, keeps ETag hashing over `stats` too, and carries only today's compact aggregate stats plus existing status counts/summaries — never code, paths, or raw commands.
- **Device-key signing:** paired devices sign their read-only requests (including `/api/stats` and `/api/threads`) and WebSocket upgrades with Ed25519 `dpop+jwt` DPoP proofs bound to method/path/bearer token; `jti` replay and stale timestamps are rejected.
- **Privacy & provider ToS boundaries:** Hextrail runs 100% locally by default with zero telemetry (enforced in CI by `pnpm privacy:check`). The optional push wake worker is self-hostable, stateless, and strictly content-free (`{"wake":true}` or opaque AEAD). Hextrail never shares or pools credentials, scrapes provider UIs, or automates unofficial APIs — local adapters invoke official CLIs under your own account and normal provider quota/ToS.

## Optional self-hosted password lock

By default on localhost, Hextrail opens directly with zero login. When exposing an instance on a LAN or reverse proxy, enable session authentication by setting `HEXTRAIL_PASSWORD` or `HEXTRAIL_AUTH_MODE=required`, or by passing `--password` to the CLI. Read the value from your shell profile or secret manager; never hardcode or commit it.

```bash
# Value comes from your environment.
export HEXTRAIL_PASSWORD
# or force auth mode explicitly:
export HEXTRAIL_AUTH_MODE=required
```

When enabled, Hextrail enforces `httpOnly`, `SameSite=Lax` session cookies (`hx_session`) backed by bcrypt password hashes (`hx_users`) and SHA-256 session token hashes (`hx_sessions`). Set `HEXTRAIL_COOKIE_SECURE=true` behind HTTPS reverse proxies, or `false` on plain HTTP.

## Ingestion API & SDK

### `@hextrail/sdk`

`packages/sdk` provides the zero-dependency TypeScript client (`@hextrail/sdk`):

```ts
import { HextrailClient, LOCAL_ENDPOINT, type TraceEnvelope } from "@hextrail/sdk";

const hextrail = new HextrailClient({
  apiKey: process.env.HEXTRAIL_API_KEY!,
  endpoint: LOCAL_ENDPOINT, // http://localhost:3000/api/v1/traces
});

const payload: TraceEnvelope = {
  schemaVersion: 1,
  trace: {
    traceId: "trc_abc123",
    name: "support-assistant",
    startedAt: new Date().toISOString(),
    status: "ok",
  },
  spans: [],
};

await hextrail.ingestTrace(payload);
```

### Trace & OTLP endpoints

- **`POST /api/v1/traces`** — Project-scoped API key (`Authorization: Bearer hx_live_<key>`), 1 MB max body, max 500 spans per trace (`schemaVersion: 1`), atomic SQLite write (`ingestTrace`), idempotent by `(projectId, traceId)`.
- **`POST /api/v1/otlp/v1/traces`** — OpenTelemetry OTLP/HTTP JSON trace ingestion (2 MB max body).
- **`POST /api/sync/local`** — Imports and updates local sessions from Claude Code, Codex, and Antigravity.

### Redaction & rate limiting

- **Redaction (`apps/web/src/lib/ingestion/redact.ts`)** masks credential-shaped keys (`password`, `api_key`, `authorization`, `access_token`, etc.) and common token shapes (bearer tokens, JWTs, AWS/GitHub keys, private keys) before writing to SQLite. Redaction is **not** full PII detection. `agentd` applies the same redaction to outbound WebSocket events and summary payloads.
- **Rate limiting** uses atomic SQLite fixed windows (`hx_rate_limits`) by default, or an optional in-memory limiter when `HEXTRAIL_RATE_LIMIT_STORE=memory`.

## Workspace & commands

| Package / Path | Purpose |
| --- | --- |
| `apps/web` | Next.js App Router landing page + dashboard, local SQLite backend (`node:sqlite`), OTLP & trace ingestion APIs, Skills Hub |
| `apps/daemon` | `@hextrail/daemon` / `agentd`: local-first agent monitor daemon, SQLite WAL store, supervisor + adapters, policy gate, TLS + pairing, DPoP verification, read-only stats aggregation (`GET /api/stats`) + summary stats, opt-in push wake notifier, CLI |
| `apps/mobile` | `@hextrail/mobile`: Expo/React Native read-only Stats-first monitor (Today/7d/30d stats home, pairing, read-only thread list, live status stream/diff viewer, settings), Phase 3 widget wiring with today-stats previews, Phase 4 Live Activities scaffold + pure-TS tests |
| `apps/push-worker` | `@hextrail/push-worker`: optional, self-hostable stateless Cloudflare Worker (`POST /v1/wake`) for content-free `{"wake":true}` push wakes (zero logs, zero storage, zero CORS) |
| `packages/protocol` | Shared Zod schemas, TypeScript types, WS frame unions, error codes, summary DTOs, and read-only stats DTOs/parsers |
| `packages/policy` | `allow / ask / deny` rule engine, `realpath` containment, action hashing, secret redaction, fuzz tests |
| `packages/crypto` | Pairing tokens/SAS/QR payload, SPKI fingerprinting, Ed25519 device keys and `dpop+jwt` request signing/verification |
| `packages/cli` | `hextrail` CLI (`npx hextrail`) bundling the standalone Next.js server, `stats`, `skills`, and `sync` commands |
| `packages/sdk` | `@hextrail/sdk` zero-dependency TypeScript ingestion client & shared wire schema |
| `docs/` | Agent monitor design + phase 1–4 contracts, read-only stats monitoring contract, screenshot gallery, release notes, architecture diagram |
| `.github/workflows/` | CI (`typecheck`, `lint`, `test`, SDK/server contract check, production build, SDK package check, dependency audit, zero-egress privacy audit) and OIDC-signed release workflows (`release-sdk.yml`, `release-cli.yml`) |

| Command | What it does |
| --- | --- |
| `pnpm dev` | Start the Next.js landing/dashboard (`http://localhost:3000`) |
| `pnpm build` | Build `@hextrail/sdk` and `@hextrail/web` (standalone output) |
| `pnpm build:agent` | Build `@hextrail/protocol`, `@hextrail/policy`, and `@hextrail/crypto` |
| `pnpm build:cli` | Run `pnpm build` and bundle the standalone server into `packages/cli/dist/web` |
| `pnpm build:sdk` | Build `@hextrail/sdk` to `dist/` |
| `pnpm lint` | Run ESLint across `apps/web` |
| `pnpm typecheck` | Build agent packages, then typecheck every workspace package (`apps/web`, `apps/daemon`, `apps/mobile`, `packages/*`) |
| `pnpm test` | Build agent packages, then run all Vitest suites across workspace packages |
| `pnpm --filter @hextrail/daemon build` | Compile `agentd` to `apps/daemon/dist/` |
| `pnpm --filter @hextrail/daemon test` | Run daemon/policy/pairing integration tests |
| `pnpm --filter @hextrail/mobile test` | Run mobile pairing/DPoP/WS/read-only viewer logic tests |
| `pnpm --filter @hextrail/web test` | Run web dashboard, ingestion, skills, and auth tests |
| `pnpm seed:traces` | Send demo traces to a local server (`--key hx_live_...`) |
| `pnpm sync:watch` | Optional manual poller against `POST /api/sync/local` |
| `pnpm privacy:check` | Run the static zero-egress & telemetry privacy audit across dependencies and shipped source |
| `pnpm privacy:test` | Run the `node --test` unit suite for `scripts/privacy-check.mjs` |
| `pnpm release:check` | Build, pack, inspect, and externally typecheck `@hextrail/sdk` |

### Development & verification

For a clean checkout:

```bash
pnpm install
pnpm --filter @hextrail/sdk build
pnpm typecheck
pnpm test
pnpm lint
pnpm --filter @hextrail/web build
```

`pnpm typecheck` and `pnpm test` build the agent packages first, so a clean checkout works without manual ordering. CI also runs tests on Linux, macOS, and Windows and checks the SDK/server schema contract.

## Environment variables

All environment variables are optional. See [`.env.example`](.env.example).

| Variable | Purpose | Default |
| --- | --- | --- |
| `HEXTRAIL_DB_PATH` | Override SQLite database file path | `./.hextrail/hextrail.db` (if present) or `~/.hextrail/hextrail.db` |
| `HEXTRAIL_PASSWORD` | Enable self-hosted login lock with this password | Unset (no login on localhost) |
| `HEXTRAIL_AUTH_MODE` | Set to `required` to enforce session authentication | Unset |
| `HEXTRAIL_COOKIE_SECURE` | Force `Secure` cookie flag (`true` or `false`) | Inferred from request protocol |
| `HEXTRAIL_RATE_LIMIT` | Requests allowed per window per API key | `600` |
| `HEXTRAIL_RATE_WINDOW_SECONDS` | Rate-limit window length in seconds | `60` |
| `HEXTRAIL_RATE_LIMIT_STORE` | Set to `memory` for in-memory rate limiting | SQLite (`hx_rate_limits`) |
| `HEXTRAIL_PUSH_WORKER_URL` | Optional `agentd` wake worker `POST /v1/wake` URL (HTTPS required for remote hosts) | Unset (disabled; zero outbound calls) |
| `HEXTRAIL_PUSH_WORKER_TOKEN` | Bearer token for `HEXTRAIL_PUSH_WORKER_URL` (sends content-free `{"wake":true}` only) | Unset (disabled) |

`agentd start` accepts `--db`, `--port`, `--host`, `--workspace`, `--unsafe-bind`, `--allowed-host`, `--tls` / `--no-tls`, `--tls-dir`, `--tls-cert`, and `--tls-key` on the command line instead of environment variables (see [`apps/daemon/README.md`](apps/daemon/README.md#tls-and-allowed-hosts)). `NEXT_PUBLIC_SITE_URL` can set the absolute base URL used for Open Graph/Twitter image metadata on the landing page.

## Project status

- [x] 100% local-first SQLite storage via Node 22+'s built-in `node:sqlite`
- [x] Zero-login localhost mode + optional self-hosted password lock (`HEXTRAIL_PASSWORD`)
- [x] Automatic local session sync for Claude Code, Codex, and Antigravity
- [x] Token & cost tracking, provider breakdown, and model usage charts
- [x] Skills Hub: multi-provider discovery, drift diffing, bulk sync, and usage tracking
- [x] Trace waterfall, side-by-side trace diff, and JSON export
- [x] OTLP/HTTP JSON receiver (`POST /api/v1/otlp/v1/traces`) and `@hextrail/sdk`
- [x] `hextrail` CLI package (`packages/cli`) and self-hosted `Dockerfile`
- [x] Agent monitor Phase 1: `agentd` loopback HTTP+WSS, SQLite WAL store, supervisor, shell/demo adapters, policy gate, redaction, read-only summary API
- [x] Agent monitor Phase 2 monitor MVP: TLS 1.3 + SPKI pinning, QR + SAS pairing, DPoP-signed transport, instant revoke, read-only Expo/React Native live viewer + `status:read` widget token
- [x] Agent monitor read-only stats extension: local `GET /api/stats?days=1..30` (full-scope bearer + DPoP; tokens/cache/USD/tools/errors; provider/model/daily breakdowns) + optional today `stats` totals on `GET /api/summary`; Stats-first read-only mobile home (Today/7d/30d) + read-only Threads/diffs; widget stats layouts + protocol/daemon/mobile tests — no remote controls
- [x] Provider-native daemon adapters: Claude Code stream-json, Codex app-server JSON-RPC, OpenCode ACP, protocol-level `resolveToolCall` policy responses (fake-CLI tests)
- [ ] Agent monitor Phase 3: native home-screen widgets (WidgetKit/Glance) with today stats aggregates and stale/asleep states — layouts, config plugin, and widget config/token bridge implemented; native target builds + device verification + store distribution next (`GET /api/summary` incl. today `stats` already ships)
- [ ] Agent monitor Phase 4: optional stateless push worker (`apps/push-worker`), opt-in `agentd` wake notifier, read-only iOS Live Activities scaffold, OIDC/attested signed releases, and CI zero-egress privacy audit (`pnpm privacy:check`) — implemented; native ActivityKit bridge/Xcode build & app-store distribution next
- [ ] Publish `hextrail` and `@hextrail/sdk` to npm (see [`docs/RELEASING.md`](docs/RELEASING.md))

## Contributing

Hextrail is MIT-licensed and developed in the open. Bug reports, docs fixes, test fixtures, new provider adapters, and pull requests are welcome — no cloud accounts or paid services are needed to contribute.

- Read [`CONTRIBUTING.md`](CONTRIBUTING.md) for local setup, repository structure, commands, test expectations, coding conventions, and the PR checklist.
- Browse [good first issues](https://github.com/apiz23/hextrail/issues?q=is%3Aissue+is%3Aopen+label%3A%22good+first+issue%22) or open an issue to discuss a larger change before starting.
- **Where to start:**
  - **Web UI & landing page:** `apps/web` (Next.js App Router, Tailwind tokens, shadcn/ui primitives).
  - **Daemon, policy & crypto:** `apps/daemon`, `packages/protocol`, `packages/policy`, `packages/crypto` (Node ESM + Vitest; fail-closed security behavior is mandatory).
  - **Read-only mobile monitor:** `apps/mobile` (Expo/React Native screens + pure-TS client logic with Vitest; Stats-first read-only stats home + read-only Threads/diff viewer and widget previews, no remote control).
  - **Docs & screenshots:** `README.md`, `CONTRIBUTING.md`, `docs/`, `docs/screenshots/` and `apps/web/public/screenshots/` (keep demo screenshots in both places in sync).
- **Local-first contribution rules:** do not add outbound telemetry, hosted services, or required cloud dependencies to the default path; do not commit secrets, real session logs, or personal data; preserve fail-closed auth/policy behavior and redaction guarantees; add tests for behavior changes and update the relevant contract/design docs when changing shared interfaces.

## License

MIT — see [`LICENSE`](LICENSE).
