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

**100% local-first AI agent observability and a local agent monitor.** Built on Node 22+'s built-in SQLite (`node:sqlite`) — zero cloud accounts, zero external databases, zero outbound telemetry.

Hextrail is two things that share one local-first philosophy:

- **A flight recorder** for AI coding agents. It imports sessions from Claude Code, Codex, Antigravity, and Gemini CLI, accepts `@hextrail/sdk` and OpenTelemetry OTLP/HTTP JSON traces, and keeps token spend, cache hits, spans, errors, and `SKILL.md` drift in one SQLite file you can copy, back up, or delete.
- **A local agent monitor.** `agentd` is a standalone local daemon that supervises coding agent threads, pauses risky tool calls behind an `allow / ask / deny` policy gate, and streams threads + diffs to one paired phone companion over Tailscale or opt-in LAN — with TLS 1.3 + SPKI pinning and DPoP-signed requests instead of any cloud relay.

## Screenshots

Screenshots use demo data from a local, temporary database. The agent monitor preview includes a Phase 3 home-screen widget layout mockup; native widgets are not shipped yet.

| Dashboard overview | Trace waterfall |
| --- | --- |
| [![Overview](docs/screenshots/overview.png)](docs/screenshots/overview.png) | [![Trace waterfall](docs/screenshots/traces.png)](docs/screenshots/traces.png) |

| Skills Hub | Agent monitor (Phase 2 MVP + widget preview) |
| --- | --- |
| [![Skills Hub](docs/screenshots/skills.png)](docs/screenshots/skills.png) | [![Agent monitor](docs/screenshots/agent-widget.png)](docs/screenshots/agent-widget.png) |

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

# Generate local TLS material (cert.pem, key.pem) and print the SPKI fingerprint
node apps/daemon/dist/cli.js tls init

# Start HTTPS + WSS on 127.0.0.1:8443 (loopback only unless --unsafe-bind)
node apps/daemon/dist/cli.js start --tls

# In another terminal: print a 60-second QR pairing payload
# Replace the URLs with your Tailscale IP and opt-in LAN mDNS hostname
node apps/daemon/dist/cli.js pair \
  --url https://100.88.12.4:8443 \
  --lan https://mbp.local:8443

# Host-side confirmation for the phone
node apps/daemon/dist/cli.js pair pending
node apps/daemon/dist/cli.js pair approve <pairingId>
node apps/daemon/dist/cli.js devices list
node apps/daemon/dist/cli.js devices revoke <deviceId>
```

The mobile companion is the Expo/React Native source MVP in `apps/mobile` (not yet on app stores):

```bash
pnpm --filter @hextrail/mobile test
pnpm --filter @hextrail/mobile start
```

## What you get

- **Provider & Token Monitor** — Automatically imports and tracks sessions, token usage (input, output, cache read/write), and estimated USD spend across **Claude Code**, **Codex**, **Antigravity**, and **Gemini CLI**, plus **OpenTelemetry OTLP/HTTP JSON** (`POST /api/v1/otlp/v1/traces`) and **`@hextrail/sdk`** (`POST /api/v1/traces`).
- **Skills Hub** — Scans local `SKILL.md` directories across Claude Code, Codex, Antigravity, Shared Agents (`~/.agents`), Cursor, OpenCode, and the current workspace. Detects content drift and missing placements, shows diffs, supports bulk non-destructive sync (`POST /api/skills/sync`), and tracks skill usage across traces.
- **Trace Waterfall + Diff** — Inspect multi-span execution waterfalls, latency, span attributes, error payloads, side-by-side trace diffs, and JSON exports.
- **Agent Monitor (`agentd`)** — Local-only control plane over HTTP/WSS with SQLite WAL event storage, process-group supervision, `ShellAdapter` + `DemoAdapter`, an `allow / ask / deny` policy engine with `realpath` workspace containment, single-use action-hash approvals, secret redaction, bearer-authenticated `/api/summary` (ETag/304, read-only widget scope), TLS 1.3 + SPKI pinning, 60-second QR + 4-digit SAS pairing, P-256 DPoP-style request signing, single-device revocation, and an Expo/React Native companion MVP (pairing, thread list, live stream, diff view, biometric approve/reject, settings).
- **100% Local Privacy** — All traces, spans, projects, API keys, and sync watermarks live in a single local SQLite file (`~/.hextrail/hextrail.db` or `./.hextrail/hextrail.db`) in WAL mode. `agentd` keeps its own local database at `~/.hextrail/agentd.db` (override with `--db`). Zero outbound telemetry leaves your machine.

## Agent monitor architecture & status

Design and contracts:

- [Architecture & design spec](docs/agent-monitor-design.md) — threat model, schema, WS protocol, pairing flow, widget states.
- [Visual architecture diagram](docs/agent-monitor-diagram.html) — open locally in a browser.
- [Phase 1 contract](docs/agent-monitor-phase1-contract.md) and [Phase 2 contract](docs/agent-monitor-phase2-contract.md).

Roadmap status (aligned with the design spec):

- **Phase 1 — Daemon core (complete):** `@hextrail/protocol`, `@hextrail/policy`, and `agentd` loopback server; SQLite WAL store; supervisor; `ShellAdapter` + `DemoAdapter`; approval gate with expiry + fail-closed decisions; `/api/summary` with read-only widget token and ETag/304.
- **Phase 2 — Pairing & mobile MVP (complete):** `@hextrail/crypto` (pairing payload, SPKI fingerprint, self-signed TLS material via Node only, P-256 DPoP signing/verification); `agentd` TLS server, strict Host allowlist, Origin rejection, QR exchange/poll flow, CLI `tls` + `pair` commands, DPoP nonce replay protection, instant revoke; Expo/RN companion MVP screens + pure-TS client logic with tests.
- **Phase 3 — Home-screen widgets (next / preview):** `status:read` widget token and `GET /api/summary` already ship in `agentd`. Native WidgetKit (iOS) and Glance (Android) small/medium layouts, stale/asleep rendering, and store distribution are next.
- **Phase 4 — Optional push & distribution (planned):** stateless wake worker (`{wake: true}` + optional AEAD), iOS Live Activities, signed releases, and CI zero-egress privacy test.

Current adapter note: `agentd` ships `ShellAdapter` and `DemoAdapter`. Provider-native adapters are not implemented yet and are a good area for contributions.

### Agent monitor security model (summary)

- **Fail closed:** auth failures, unreachable hosts, unknown/missing `Host` headers, any `Origin` header, and approval timeouts deny by default.
- **Loopback by default:** `agentd` binds `127.0.0.1:8443`; non-loopback binds require explicit `--unsafe-bind` plus an allowed-host configuration.
- **Direct transport only:** Tailscale WireGuard (recommended) or opt-in LAN, with TLS 1.3 and out-of-band SPKI hash pinning from the QR payload. No creator backend, accounts, or cloud code relay.
- **Single-device pairing:** 60-second single-use pairing token, 4-digit SAS confirmation on the host, rate-limited exchange attempts, and atomic revocation of the previous device (connected sockets close with `1008`).
- **Remote cannot widen privilege:** policy edits, workspace roots, and new pairings are initiated locally on the host. The widget token is read-only (`status:read`) and `/api/summary` is capped small and excludes raw commands, code, and file paths.
- **Device-key signing:** paired devices sign full-scope requests and WebSocket upgrades with P-256 DPoP headers; nonce replay and stale timestamps are rejected.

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
| `apps/daemon` | `@hextrail/daemon` / `agentd`: local-first agent monitor daemon, SQLite WAL store, supervisor + adapters, policy gate, TLS + pairing, DPoP verification, CLI |
| `apps/mobile` | `@hextrail/mobile`: Expo/React Native companion MVP (pairing, threads, live stream/diff, biometric approvals, settings) + pure-TS client tests |
| `packages/protocol` | Shared Zod schemas, TypeScript types, WS frame unions, error codes, and summary DTOs |
| `packages/policy` | `allow / ask / deny` rule engine, `realpath` containment, action hashing, secret redaction, fuzz tests |
| `packages/crypto` | Pairing tokens/SAS/QR payload, SPKI fingerprinting, P-256 DPoP signing/verification, self-signed TLS material |
| `packages/cli` | `hextrail` CLI (`npx hextrail`) bundling the standalone Next.js server, `stats`, `skills`, and `sync` commands |
| `packages/sdk` | `@hextrail/sdk` zero-dependency TypeScript ingestion client & shared wire schema |
| `docs/` | Agent monitor design + phase contracts, screenshot gallery, release notes, architecture diagram |
| `.github/workflows/` | CI (`typecheck`, `lint`, `test`, SDK/server contract check, production build, SDK package check, dependency audit) |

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
| `pnpm --filter @hextrail/mobile test` | Run mobile pairing/DPoP/WS/diff/approval logic tests |
| `pnpm --filter @hextrail/web test` | Run web dashboard, ingestion, skills, and auth tests |
| `pnpm seed:traces` | Send demo traces to a local server (`--key hx_live_...`) |
| `pnpm sync:watch` | Optional manual poller against `POST /api/sync/local` |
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

`agentd` accepts `--db`, `--port`, `--host`, `--workspace`, `--unsafe-bind`, `--tls`, `--tls-cert`, `--tls-key`, and `--allowed-host` on the command line instead of environment variables. `NEXT_PUBLIC_SITE_URL` can set the absolute base URL used for Open Graph/Twitter image metadata on the landing page.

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
- [x] Agent monitor Phase 2: TLS 1.3 + SPKI pinning, QR + SAS pairing, DPoP device signing, instant revoke, Expo/React Native mobile MVP
- [ ] Agent monitor Phase 3: native home-screen widgets (WidgetKit/Glance) and stale/asleep states — layouts previewed, `GET /api/summary` endpoint already implemented
- [ ] Agent monitor Phase 4: optional stateless push worker (`{wake: true}`), Live Activities, signed releases, CI zero-egress test
- [ ] Publish `hextrail` and `@hextrail/sdk` to npm (see [`docs/RELEASING.md`](docs/RELEASING.md))

## Contributing

Hextrail is MIT-licensed and developed in the open. Bug reports, docs fixes, test fixtures, new provider adapters, and pull requests are welcome — no cloud accounts or paid services are needed to contribute.

- Read [`CONTRIBUTING.md`](CONTRIBUTING.md) for local setup, repository structure, commands, test expectations, coding conventions, and the PR checklist.
- Browse [good first issues](https://github.com/apiz23/hextrail/issues?q=is%3Aissue+is%3Aopen+label%3A%22good+first+issue%22) or open an issue to discuss a larger change before starting.
- **Where to start:**
  - **Web UI & landing page:** `apps/web` (Next.js App Router, Tailwind tokens, shadcn/ui primitives).
  - **Daemon, policy & crypto:** `apps/daemon`, `packages/protocol`, `packages/policy`, `packages/crypto` (Node ESM + Vitest; fail-closed security behavior is mandatory).
  - **Mobile companion:** `apps/mobile` (Expo/React Native screens + pure-TS client logic with Vitest; no native build required for tests).
  - **Docs & screenshots:** `README.md`, `CONTRIBUTING.md`, `docs/`, `docs/screenshots/` and `apps/web/public/screenshots/` (keep demo screenshots in both places in sync).
- **Local-first contribution rules:** do not add outbound telemetry, hosted services, or required cloud dependencies to the default path; do not commit secrets, real session logs, or personal data; preserve fail-closed auth/policy behavior and redaction guarantees; add tests for behavior changes and update the relevant contract/design docs when changing shared interfaces.

## License

MIT — see [`LICENSE`](LICENSE).
