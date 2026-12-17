# Product

<!-- impeccable:product-schema 1 -->

## Platform

web + cli

## Users

Solo AI builders and developers running local AI coding agents and custom agent scripts (Claude Code, Codex, Antigravity, Gemini CLI, Cursor, OpenCode, and Node/TypeScript agents) who need to inspect execution steps, latency, token spend, errors, and installed provider skills without setting up cloud observability infrastructure.

## Product Purpose

Hextrail is a 100% local-first AI agent observability, token cost, and skills workbench. It captures multi-span agent runs, surfaces failures and runaway loops, tracks token usage and estimated USD cost across models and providers, and lets developers inspect, diff, and sync local `SKILL.md` skills across AI providers. Success means going from `npx hextrail` (or clone) to live traces and skills visibility in seconds with zero external accounts, zero Docker required, and zero cloud telemetry.

## Positioning

100% local-first AI agent flight recorder running exclusively on Node 22.5+'s built-in `node:sqlite` (`~/.hextrail/hextrail.db` or `./.hextrail/hextrail.db`) — zero cloud dependency, zero Docker requirement, zero telemetry lock-in — with standard OpenTelemetry (`POST /api/v1/otlp/v1/traces`), a zero-dependency TypeScript SDK (`@hextrail/sdk`), a 1-command CLI (`npx hextrail`), and optional self-hosted Docker packaging.

## Operating Context

- **One-command CLI:** `npx hextrail` starts the bundled Next.js standalone server on `http://127.0.0.1:3737` using `~/.hextrail/hextrail.db`, and provides `hextrail stats`, `hextrail skills`, and `hextrail sync` subcommands.
- **Local dev setup:** `pnpm install && pnpm dev` starts the Next.js App Router dashboard and ingestion API at `http://localhost:3000`.
- **Auth & routes:** Localhost opens directly with zero login by default. Optional self-hosted lock (`HEXTRAIL_PASSWORD` or `HEXTRAIL_AUTH_MODE=required`) enables `/login` and `/signup` session gating. `/` is the public landing page; dashboard routes cover `/overview`, `/traces`, `/projects`, `/skills`, and `/settings`. `/landing` redirects to `/`.
- **Workflows:** Automatic startup session sync imports Claude Code, Codex, and Antigravity sessions; external agents ingest via `@hextrail/sdk` (`HextrailClient`) or OpenTelemetry OTLP/HTTP JSON (`POST /api/v1/otlp/v1/traces`), or manually via `POST /api/sync/local` / `hextrail sync`.
- **Skills Hub v2:** `/skills` scans `~/.claude`, `~/.codex`, `~/.agents`, `~/.gemini`, `~/.t3`, `~/.cursor`, `~/.config/opencode`, and the current repo for `SKILL.md` files, flags content drift and missing placements, renders diffs, performs non-destructive bulk syncs via `POST /api/skills/sync`, and tracks skill usage across traces.

## Capabilities and Constraints

- **Storage:** Pure `node:sqlite` in WAL mode with atomic trace+span ingestion (`ingestTrace`), fixed-window rate limiting (`consumeRateLimit`), sync watermarks (`hx_sync_state`), and settings (`hx_settings`).
- **Security & redaction:** Server-only database access; optional custom bcrypt + SHA-256 cookie sessions (`hx_session`); SHA-256 hashed API keys; key-name and credential-pattern redaction on metadata, span attributes, and `span.error`; CSP and hardening headers in `next.config.ts`. Redaction is **not** full PII detection.
- **Ingestion limits:** `POST /api/v1/traces` enforces a 1 MB body limit and max 500 spans per trace (`schemaVersion: 1`); `POST /api/v1/otlp/v1/traces` enforces a 2 MB JSON limit (no protobuf yet).
- **Deferred / future scope:** Hosted multi-tenant SaaS and npm publication of `hextrail` / `@hextrail/sdk` (`0.1.0`) await registry release setup.

## Brand Commitments

- **Name:** Hextrail (`hextrail`).
- **Voice:** Plain, concrete developer language without marketing hype.
- **Visual constraint:** Neutral monochrome palette (near-black primary, white surfaces, blue chart accents) with a 1rem corner radius, applied consistently across the app and marketing pages.
- **Type:** Space Grotesk for headings/display, Inter for UI body, Geist Mono for telemetry, code, and tabular numerals.
- **License:** MIT (`LICENSE`).

## Evidence on Hand

- Verified working TypeScript SDK (`packages/sdk`), local CLI (`packages/cli`), pure SQLite adapter (`apps/web/src/lib/db/sqlite.ts`), OTLP/HTTP JSON receiver (`apps/web/src/app/api/v1/otlp/v1/traces/route.ts`), local session importer (`apps/web/src/lib/sync/local-sessions.ts`), and local skill scanner/sync (`apps/web/src/lib/skills/`).
- Automated test suite: Vitest unit tests across `apps/web` and `packages/sdk`, plus `node --test` CLI tests in `packages/cli`.
- **Absences not to fabricate:** No customer testimonials, no hosted `ingest.hextrail.ai` endpoint, and no published npm packages yet.

## Product Principles

1. **Zero-friction local first:** `npx hextrail` and `pnpm dev` must work immediately with no required `.env`, Docker, or external accounts.
2. **Privacy by default:** Prompts and local session logs stay on the user's machine; zero outbound telemetry leaves the device.
3. **One-line instrumentation:** Tracing an agent or exporting OTLP telemetry should require minimal boilerplate and never crash the host agent on ingest failure.
4. **Honest boundaries:** Never invent metrics, totals, testimonials, or PII-safety guarantees the code does not enforce.
