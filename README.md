# Hextrail

[![CI](https://github.com/apiz23/hextrail/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/apiz23/hextrail/actions/workflows/ci.yml)
[![CodeQL](https://github.com/apiz23/hextrail/actions/workflows/codeql.yml/badge.svg?branch=main)](https://github.com/apiz23/hextrail/actions/workflows/codeql.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://github.com/apiz23/hextrail/blob/main/LICENSE)
[![Node](https://img.shields.io/badge/node-%3E%3D22.5.0-brightgreen.svg)](https://nodejs.org/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.9-3178C6.svg?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![local-first](https://img.shields.io/badge/local--first-100%25-8A2BE2.svg)](#)
[![telemetry](https://img.shields.io/badge/telemetry-none-success.svg)](#)
[![PRs Welcome](https://img.shields.io/badge/PRs-welcome-brightgreen.svg)](https://github.com/apiz23/hextrail/pulls)

**100% local-first AI agent, token, and skills monitor.** Built on Node 22+'s built-in SQLite (`node:sqlite`) — zero cloud accounts, zero external databases, zero outbound telemetry.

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
- **100% Local Privacy** — All traces, spans, projects, API keys, and sync watermarks live in a single local SQLite file (`~/.hextrail/hextrail.db` or `./.hextrail/hextrail.db`) in WAL mode. Zero outbound telemetry leaves your machine.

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

- **Redaction (`apps/web/src/lib/ingestion/redact.ts`)** masks credential-shaped keys (`password`, `api_key`, `authorization`, `access_token`, etc.) and common token shapes (bearer tokens, JWTs, AWS/GitHub keys, private keys) before writing to SQLite. Redaction is **not** full PII detection.
- **Rate limiting** uses atomic SQLite fixed windows (`hx_rate_limits`) by default, or an optional in-memory limiter when `HEXTRAIL_RATE_LIMIT_STORE=memory`.

## Workspace & commands

| Package / Path | Purpose |
| --- | --- |
| `apps/web` | Next.js App Router dashboard, local SQLite backend (`node:sqlite`), OTLP & trace ingestion APIs, Skills Hub |
| `packages/cli` | `hextrail` CLI (`npx hextrail`) bundling the standalone Next.js server, `stats`, `skills`, and `sync` commands |
| `packages/sdk` | `@hextrail/sdk` zero-dependency TypeScript ingestion client & shared wire schema |
| `.github/workflows/ci.yml` | CI pipeline (`typecheck`, `lint`, `test`, SDK/server contract check, production build, SDK package check) |

| Command | What it does |
| --- | --- |
| `pnpm dev` | Start the Next.js dashboard (`http://localhost:3000`) |
| `pnpm build` | Build `@hextrail/sdk` and `@hextrail/web` (standalone output) |
| `pnpm build:cli` | Run `pnpm build` and bundle the standalone server into `packages/cli/dist/web` |
| `pnpm build:sdk` | Build `@hextrail/sdk` to `dist/` |
| `pnpm lint` | Run ESLint across `apps/web` |
| `pnpm typecheck` | Run type checks across all workspace packages |
| `pnpm test` | Run Vitest and `node --test` suites across all workspace packages |
| `pnpm sync:watch` | Optional manual poller against `POST /api/sync/local` |
| `pnpm release:check` | Build, pack, inspect, and externally typecheck `@hextrail/sdk` |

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

## Project status

- [x] 100% local-first SQLite storage via Node 22+'s built-in `node:sqlite`
- [x] Zero-login localhost mode + optional self-hosted password lock (`HEXTRAIL_PASSWORD`)
- [x] Automatic local session sync for Claude Code, Codex, and Antigravity
- [x] Token & cost tracking, provider breakdown, and model usage charts
- [x] Skills Hub: multi-provider discovery, drift diffing, bulk sync, and usage tracking
- [x] Trace waterfall, side-by-side trace diff, and JSON export
- [x] OTLP/HTTP JSON receiver (`POST /api/v1/otlp/v1/traces`) and `@hextrail/sdk`
- [x] `hextrail` CLI package (`packages/cli`) and self-hosted `Dockerfile`
- [ ] Publish `hextrail` and `@hextrail/sdk` to npm (see [`docs/RELEASING.md`](docs/RELEASING.md))

## License

MIT — see [`LICENSE`](LICENSE).
