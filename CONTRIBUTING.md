# Contributing to Hextrail

Thanks for helping make Hextrail better. Hextrail is a 100% local-first AI agent flight recorder with a read-only phone monitor (Stats-first mobile home + live status/diffs) and local stats monitoring, MIT-licensed and developed in the open. Contributions of every size are welcome: bug reports, docs fixes, test fixtures, provider adapters, web UI polish, read-only mobile monitor/stats work, and daemon/policy/crypto hardening.

No cloud accounts, paid services, or external databases are needed to develop or test Hextrail. Everything runs on Node 22+'s built-in `node:sqlite`.

## Local setup

**Prerequisites**

- Node.js **>= 22.5.0** (includes `node:sqlite`; Node 22 LTS or newer recommended)
- pnpm **10.18.0** (the repo pins this via `packageManager`; Corepack works: `corepack enable && corepack prepare pnpm@10.18.0 --activate`)

**Install and run**

```bash
git clone https://github.com/apiz23/hextrail.git
cd hextrail
pnpm install

# The web app resolves @hextrail/sdk through its built dist/ output.
# Build the SDK once after a clean install (CI does this before typecheck/build).
pnpm --filter @hextrail/sdk build

# Start the Next.js landing page + dashboard
pnpm dev
# Landing:   http://localhost:3000
# Dashboard: http://localhost:3000/overview
```

Localhost runs with zero login by default and writes to `~/.hextrail/hextrail.db` (or `./.hextrail/hextrail.db` when present). To explore with demo data, open the dashboard and use "Send demo traces", or create an API key in `/settings` and run:

```bash
pnpm seed:traces -- --key hx_live_...
```

To try the agent monitor daemon:

```bash
pnpm build:agent
pnpm --filter @hextrail/daemon build
node apps/daemon/dist/cli.js tls init
node apps/daemon/dist/cli.js start --tls
# in another terminal:
node apps/daemon/dist/cli.js pair --url https://100.88.12.4:8443 --lan https://mbp.local:8443
```

After pairing, the unlocked phone's Stats home reads `GET /api/stats?days=1..30` with the full-scope device bearer token + P-256 DPoP header; `GET /api/summary` (widget `status:read` token, bearer-only) returns compact status counts plus optional today-only `stats` totals. Both are computed locally from `agentd`'s SQLite WAL and contain aggregates only — no prompts, code, file paths, raw commands, or secrets. See [`docs/agent-monitor-stats-contract.md`](docs/agent-monitor-stats-contract.md).

Use temp paths (`HEXTRAIL_DB_PATH=...`, `--db /tmp/agentd-test.db`, `--dir /tmp/hextrail-tls`) when testing locally so you never overwrite your real `~/.hextrail` data or TLS keys.

## Repository structure

| Path | What lives there |
| --- | --- |
| `apps/web` | Next.js App Router landing page (`src/app/(marketing)`), dashboard (`src/app/(dashboard)`), local SQLite layer (`src/lib/db`), ingestion APIs, Skills Hub, UI components |
| `apps/daemon` | `@hextrail/daemon` / `agentd`: HTTP+WSS server, SQLite WAL event store, supervisor, provider-native/shell/demo adapters, policy gate, TLS + pairing endpoints, DPoP verification, local read-only stats aggregation (`GET /api/stats`) + summary stats, opt-in push wake notifier, CLI |
| `apps/mobile` | `@hextrail/mobile`: Expo/React Native read-only monitor screens (Stats-first home with Today/7d/30d, read-only Threads/diffs, pairing, Settings), Phase 3 widget bridge/plugin/layouts with today-stats previews, Phase 4 Live Activities scaffold + pure-TS tests |
| `apps/push-worker` | `@hextrail/push-worker`: optional stateless Cloudflare Worker (`POST /v1/wake`, content-free `{"wake":true}` / opaque `aead`, zero logs/storage/CORS) |
| `packages/protocol` | Shared Zod schemas, TypeScript types, WS frame unions, error codes, summary and read-only stats DTOs/parsers, pairing DTOs |
| `packages/policy` | Rule engine, `realpath` workspace containment, `actionHash`, `redactSecrets`, fuzz tests |
| `packages/crypto` | Pairing tokens/SAS/QR payload, SPKI fingerprinting, P-256 DPoP signing/verification, self-signed TLS material |
| `packages/sdk` | `@hextrail/sdk` zero-dependency ingestion client + shared wire schema |
| `packages/cli` | `hextrail` CLI bundling the standalone server + `stats`, `skills`, `sync` |
| `docs/` | Agent monitor design spec, Phase 1–4 contracts, read-only stats monitoring contract, architecture diagram, release runbook, screenshot gallery |
| `scripts/` | Release verification (`release-check.mjs`) and zero-egress privacy audit (`privacy-check.mjs` + `privacy-check.test.mjs`) |
| `apps/web/public/screenshots/` + `docs/screenshots/` | Landing page / README screenshots (keep both copies in sync) |
| `.github/workflows/` | CI: typecheck, lint, tests (Linux/macOS/Windows), SDK/server contract, web build, SDK package check, production audit, privacy & zero-egress audit; OIDC-signed release workflows |

Shared interfaces are pinned in [`docs/agent-monitor-phase1-contract.md`](docs/agent-monitor-phase1-contract.md), [`docs/agent-monitor-phase2-contract.md`](docs/agent-monitor-phase2-contract.md), [`docs/agent-monitor-phase3-contract.md`](docs/agent-monitor-phase3-contract.md), [`docs/agent-monitor-phase4-contract.md`](docs/agent-monitor-phase4-contract.md), and [`docs/agent-monitor-stats-contract.md`](docs/agent-monitor-stats-contract.md), with architecture in [`docs/agent-monitor-design.md`](docs/agent-monitor-design.md). Do not rename or reshape exported contract symbols without updating the relevant contract doc and downstream packages in the same PR.

## Commands

```bash
pnpm dev                              # Next.js landing + dashboard
pnpm --filter @hextrail/sdk build     # Build the SDK (needed by web)
pnpm build:agent                      # Build protocol, policy, crypto
pnpm --filter @hextrail/daemon build  # Build agentd to apps/daemon/dist
pnpm --filter @hextrail/web build     # Production Next.js build (after SDK build)
pnpm typecheck                        # Builds agent packages, then typechecks all workspaces
pnpm test                             # Builds agent packages, then runs all Vitest suites
pnpm lint                             # ESLint for apps/web
pnpm privacy:check                    # Static zero-egress & telemetry privacy audit
pnpm privacy:test                     # Unit tests for scripts/privacy-check.mjs
```

Focused checks while iterating:

```bash
pnpm --filter @hextrail/web typecheck
pnpm --filter @hextrail/web lint
pnpm --filter @hextrail/web test
pnpm --filter @hextrail/daemon test
pnpm --filter @hextrail/mobile typecheck
pnpm --filter @hextrail/mobile test
pnpm --filter @hextrail/push-worker test
pnpm --filter @hextrail/protocol test
pnpm --filter @hextrail/policy test
pnpm --filter @hextrail/crypto test
pnpm --filter @hextrail/sdk test
pnpm --filter hextrail test
```

## Test expectations

- **All behavior changes need tests.** Add or update Vitest coverage next to the code you changed. Bug fixes should include a regression test.
- **Run the relevant filtered checks before opening a PR.** Run the full root `pnpm typecheck` and `pnpm test` when changing shared packages, protocols, or CI-visible config.
- **Web changes:** run `pnpm --filter @hextrail/web typecheck`, `pnpm --filter @hextrail/web lint`, `pnpm --filter @hextrail/web test`, and `pnpm --filter @hextrail/web build` (build `@hextrail/sdk` first if needed).
- **Cross-platform matters.** CI runs tests on Linux, macOS, and Windows. Be careful with path separators, symlinks, case-insensitive filesystems, and CRLF line endings — skills scanning and SQLite paths have platform-specific tests for a reason.
- **Contract test:** `apps/web/src/lib/ingestion/schema.test.ts` asserts that runtime Zod schemas and `@hextrail/sdk` wire types still match. Keep both sides aligned.
- **Security tests are real tests.** Policy path escapes, redaction, pairing/revocation, DPoP replay rejection, Host/Origin checks, and fail-closed auth paths should stay covered when you touch them.

## Coding conventions

- **TypeScript strict, ESM only.** Agent packages use `NodeNext`, `strict`, `noUncheckedIndexedAccess`, and `verbatimModuleSyntax` (use `import type` for types). Match the tsconfig of the package you are in.
- **Keep dependencies minimal.** Prefer Node built-ins (`node:sqlite`, `node:crypto`, `node:tls`) and existing workspace packages. `@hextrail/crypto` and `@hextrail/sdk` are zero-runtime-dependency by design. Do not add dependencies for problems a few lines of standard code solve; do not add runtime deps to the daemon beyond the pinned set (`ws`, workspace packages) without prior discussion.
- **Follow existing patterns and naming.** Small, focused modules; comments explain *why*, not *what*. For UI changes, reuse the existing Tailwind tokens and `components/ui` primitives; avoid one-off colors and generic dashboard slop.
- **Conventional commits.** Use `feat:`, `fix:`, `docs:`, `test:`, `refactor:`, `chore:`, `ci:` with a concise summary, e.g. `feat(daemon): add pairing poll endpoint`.
- **No secrets or personal data in commits, tests, issues, or screenshots.** Use generated keys/tokens, demo data, and temp directories. Never commit `.env`, real session logs, database files, TLS private keys, or personal screenshots.
- **Keep docs truthful.** If you ship a feature, update the README/design docs. If something is a preview or planned (e.g. native home-screen widgets and Live Activities have source + tests and widget layouts include today's stats preview, but native `expo prebuild` + Xcode/Gradle target builds and device verification are still pending), label it that way in UI copy. Read-only stats monitoring (`GET /api/stats`, `/api/summary` today stats, mobile Stats-first home) is implemented in daemon + mobile + widget code/tests; the native widget/Live Activities build remains pending.

## Local-first, privacy & security rules

Hextrail's trust model is part of its product. Contributions must preserve it:

- **No outbound telemetry or required cloud services.** Do not add analytics, hosted ingest, remote fonts/scripts, accounts, or network calls on the default local path. Run `pnpm privacy:check` and `pnpm privacy:test` whenever adding dependencies or URLs to shipped source files; if a benign documentation or schema URL genuinely belongs in shipped code, add a narrow, documented rule to `scripts/privacy-check.mjs`.
- **Optional push worker stays content-free and stateless.** Changes to `apps/push-worker` or the opt-in daemon wake notifier must preserve zero logs, zero storage (no KV/D1/R2), `Origin` rejection, no CORS, and strictly content-free `{"wake":true}` (or opaque `aead`) payloads.
- **No credential sharing or provider scraping.** Keep all adapters on official local CLIs under single-user quota and provider Terms of Service.
- **Fail closed.** Auth failures, unknown or missing `Host`, any `Origin` header, unknown pairing tokens, replayed DPoP nonces, expired host-side policy approvals, and unreachable hosts must deny by default.
- **Loopback by default.** `agentd` binds `127.0.0.1` unless the operator explicitly passes `--unsafe-bind` and configures allowed hosts. Never weaken Host/Origin validation or TLS/SPKI checks.
- **Redact before writing or broadcasting.** Apply secret redaction to trace metadata, span attributes, errors, `agentd` WS events, and summary payloads. Redaction is pattern-based, not full PII detection — still avoid storing prompts, file contents, and tool arguments.
- **Least privilege for the phone.** The phone is a read-only monitor, not a remote control. Policy edits, workspace roots, tool approvals, interrupts, and new pairings stay host-side (or in the coding client); the phone only views a Stats-first home, live status, and diffs. `GET /api/stats?days=1..30` requires the unlocked paired full-scope device bearer token plus DPoP (widget tokens fail closed with `403`) and returns only aggregate usage/activity numbers — never prompts, code, file paths, raw commands, or secrets. Widget tokens stay `status:read` only and `/api/summary` stays `< 1536` bytes with only compact today-stats aggregates plus existing summary fields; it must never add code, paths, or raw commands, and ETag/trim behavior must keep `stats` hashed and bounded.
- **Security issues:** do not open a public issue with exploit details. Follow the repository's security reporting guidance or contact the maintainers privately first.

## How to pick an issue

1. Look for issues labelled [`good first issue`](https://github.com/apiz23/hextrail/issues?q=is%3Aissue+is%3Aopen+label%3A%22good+first+issue%22) or `help wanted`.
2. Comment on the issue saying you'd like to work on it (and ask questions if scope is unclear) before investing in a large PR.
3. For a new feature or refactor, open an issue first so the approach can be agreed before you write code.
4. Keep PRs small and reviewable: one logical change per PR.

## Where to start

- **Web UI & landing page (`apps/web`):** onboarding and empty states, dashboard charts/accessibility, responsive polish, Skills Hub UX, landing page copy/showcase. Reuse the neutral token system and existing components; verify keyboard/focus behavior and check mobile widths.
- **Daemon, policy & crypto (`apps/daemon`, `packages/protocol`, `packages/policy`, `packages/crypto`):** provider-native adapter improvements (Claude Code stream-json, Codex app-server JSON-RPC, and OpenCode ACP are implemented with fake-CLI tests; real-CLI integration and edge cases are a good next step), shell/demo adapters, policy rules and path-escape tests, redaction patterns, pairing/TLS/DpoP edge cases, and packaging.
- **Read-only mobile monitor (`apps/mobile`):** Expo/React Native UI states, pairing/probe UX, Stats-first home (`Today`/`7d`/`30d` cards, token breakdown, provider bars, model rows, daily mini chart, top tools, error/empty/loading states), read-only thread status stream/diff rendering, Phase 3 widget layouts + today-stats strip/cards + `HextrailWidgetBridge` module + `withHextrailWidgets` config plugin, Phase 4 Live Activities scaffold (lock-screen-safe aggregate counts only, `NSSupportsLiveActivities`, `t3app://threads` / `t3app://pair`), settings diagnostics. Keep the phone monitor-only (no prompt input, approve/reject, interrupt, or remote-control actions); policy and approvals stay host-side. Pure-TS client logic (`src/lib/stats.ts`), widget bridge wrapper, widget stat parsing/formatting, and Live Activity state mappers are unit-tested with Vitest and need no native build; native widget and ActivityKit target builds need `expo prebuild` + Xcode/Gradle.
- **Optional push wake worker (`apps/push-worker`):** stateless Cloudflare Worker (`POST /v1/wake`), strict payload validation, content-free upstream forwarding, and opt-in `agentd` wake notifier tests.
- **Docs & screenshots (`README.md`, `CONTRIBUTING.md`, `docs/`, `docs/screenshots/`, `apps/web/public/screenshots/`):** fix inaccuracies, document new commands/flows, add architecture notes. When updating screenshots: capture from the local app with demo data, avoid personal paths/names, keep dimensions consistent (1440×900), optimize file size (< 700 KB), and copy the same files into both `apps/web/public/screenshots/` and `docs/screenshots/`. Keep the agent monitor previews read-only and label native widgets/Live Activities as previews pending native builds; include today's stats aggregates in widget mocks and the mobile Stats home (`mobile-stats.png`) with no approve/reject bar, prompt input, interrupt button, or remote command controls.
- **Tests, privacy & release tooling (`scripts/`, `.github/workflows/`):** zero-egress privacy audit (`privacy-check.mjs`), signed release attestations, contract tests, cross-platform edge cases, and release checks.

## Pull request checklist

- [ ] The change is scoped to one logical purpose and linked to an issue (or explains why not).
- [ ] `pnpm typecheck` and `pnpm test` pass (or the relevant filtered equivalents for the packages you touched).
- [ ] `pnpm privacy:check` and `pnpm privacy:test` pass.
- [ ] `pnpm --filter @hextrail/web lint` passes if you touched web code.
- [ ] `pnpm --filter @hextrail/web build` passes if you touched the Next.js app or landing assets.
- [ ] Tests were added or updated for behavior changes, and security-sensitive paths still cover failure/deny cases.
- [ ] No new runtime dependencies unless clearly justified; no lockfile churn beyond what is needed.
- [ ] No secrets, personal data, real session logs, or local database/TLS files are committed.
- [ ] Shared contract symbols/schemas were not changed without updating the contract docs and all consumers.
- [ ] README/CONTRIBUTING/design docs and screenshots are updated when behavior or UI copy changes; previews/planned features are labelled truthfully.
- [ ] Local-first/privacy guarantees are preserved: no telemetry, no default cloud dependency, no weakened auth/policy/redaction.

## Questions?

Open a [GitHub issue](https://github.com/apiz23/hextrail/issues) or start a discussion on an existing issue. Thanks for contributing!
