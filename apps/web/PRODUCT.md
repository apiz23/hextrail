# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

Solo AI builders and developers running local AI coding agents and custom agent scripts (Claude Code, Codex, Antigravity, Cursor, and Node/TypeScript agents) who need to inspect execution steps, latency, token spend, errors, and installed provider skills without setting up cloud observability infrastructure.

## Product Purpose

Hextrail is a local-first AI agent observability and debugging workbench. It captures multi-span agent runs, surfaces failures and runaway loops, tracks token usage and estimated USD cost across models, and lets developers inspect and sync local `SKILL.md` skills across AI providers. Success means going from clone to live traces in seconds with zero external accounts or Docker.

## Positioning

Local-first AI agent flight recorder running on Node's built-in `node:sqlite` (`.hextrail/hextrail.db`) by default — zero cloud dependency, zero Docker, zero telemetry lock-in — while keeping an optional Supabase Postgres backend (`HEXTRAIL_DB_DRIVER=supabase`) and standard OpenTelemetry (`POST /api/v1/otlp/v1/traces`) + zero-dependency TypeScript SDK (`@hextrail/sdk`).

## Operating Context

- **Local setup:** `pnpm install && pnpm dev` starts the Next.js App Router dashboard and ingestion API at `http://localhost:3000`.
- **Routes:** Public landing (`/landing`, also the redirect target for signed-out `/`), auth (`/login`, `/signup`), and authenticated dashboard (`/`, `/traces`, `/projects`, `/skills`, `/settings`).
- **Workflows:** Sign up locally, create a project and `hx_live_...` API key, then ingest via `@hextrail/sdk` (`HextrailClient` / `traceAgent()`), OpenTelemetry OTLP/HTTP JSON, 1-click local session sync (`POST /api/sync/local`), or `pnpm sync:watch`.
- **Skill management:** `/skills` scans `~/.claude`, `~/.codex`, `~/.agents`, `~/.gemini`, `~/.t3`, `~/.cursor`, and the current repo for `SKILL.md` files and performs non-destructive copy syncs via `POST /api/skills/sync`.

## Capabilities and Constraints

- **Default storage:** Built-in `node:sqlite` in WAL mode with atomic trace+span ingestion (`hx_ingest_trace`) and fixed-window rate limiting (`hx_rate_limit_consume`).
- **Optional cloud storage:** Supabase PostgreSQL migrations (`0002`–`0004`) preserved when `HEXTRAIL_DB_DRIVER=supabase` and credentials are set.
- **Security & redaction:** Server-only database access; custom bcrypt + SHA-256 cookie sessions (`hx_session`); SHA-256 hashed API keys; key-name and credential-pattern redaction on metadata, span attributes, and `span.error`. Redaction is **not** full PII detection.
- **Ingestion limits:** `POST /api/v1/traces` enforces a 1 MB body limit and max 500 spans per trace (`schemaVersion: 1`); `POST /api/v1/otlp/v1/traces` enforces a 2 MB JSON limit (no protobuf yet).
- **Undecided / future scope:** Hosted multi-tenant SaaS, npm publication of `@hextrail/sdk` (`0.1.0`), and standalone `npx hextrail` CLI packaging are deferred.

## Brand Commitments

- **Name:** Hextrail (`hextrail`).
- **Voice:** Plain, concrete developer language without marketing hype.
- **Visual constraint:** Minimalist UI with 0px sharp corners (no rounded corners).
- **License:** MIT (`LICENSE`).

## Evidence on Hand

- Verified working TypeScript SDK (`packages/sdk`), local SQLite + Supabase adapters (`apps/web/src/lib/db/sqlite.ts`, `apps/web/src/lib/supabase/service.ts`), OTLP/HTTP JSON receiver (`apps/web/src/app/api/v1/otlp/v1/traces/route.ts`), local session importer (`apps/web/src/lib/sync/local-sessions.ts`), and local skill scanner/sync (`apps/web/src/lib/skills/`).
- Automated test suite: Vitest unit tests across `apps/web` and `packages/sdk`. Live Postgres integration tests (`ingestion.integration.test.ts`) are skipped unless isolated test Supabase credentials are provided.
- **Absences not to fabricate:** No customer testimonials, no hosted `ingest.hextrail.ai` endpoint, and no published npm package yet.

## Product Principles

1. **Zero-friction local first:** Cloning and running `pnpm dev` must work immediately with no required `.env`, Docker, or external accounts.
2. **Privacy by default:** Prompts and local session logs stay on the user's machine; local sync imports structural telemetry without storing raw prompt text.
3. **One-line instrumentation:** Tracing an agent or exporting OTLP telemetry should require minimal boilerplate and never crash the host agent on ingest failure.
4. **Honest boundaries:** Never invent metrics, totals, testimonials, or PII-safety guarantees the code does not enforce.
