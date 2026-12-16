# Contributing to Hextrail

Thanks for helping make Hextrail better. Hextrail is a 100% local-first AI agent flight recorder with a read-only phone monitor, MIT-licensed and developed in the open. Contributions of every size are welcome: bug reports, docs fixes, test fixtures, provider adapters, web UI polish, read-only mobile monitor work, and daemon/policy/crypto hardening.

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

Use temp paths (`HEXTRAIL_DB_PATH=...`, `--db /tmp/agentd-test.db`, `--dir /tmp/hextrail-tls`) when testing locally so you never overwrite your real `~/.hextrail` data or TLS keys.

## Repository structure

| Path | What lives there |
| --- | --- |
| `apps/web` | Next.js App Router landing page (`src/app/(marketing)`), dashboard (`src/app/(dashboard)`), local SQLite layer (`src/lib/db`), ingestion APIs, Skills Hub, UI components |
| `apps/daemon` | `@hextrail/daemon` / `agentd`: HTTP+WSS server, SQLite WAL event store, supervisor, shell/demo adapters, policy gate, TLS + pairing endpoints, DPoP verification, CLI |
| `apps/mobile` | `@hextrail/mobile`: Expo/React Native read-only monitor MVP screens + pure-TS pairing/DPoP/WebSocket/diff logic and tests |
| `packages/protocol` | Shared Zod schemas, TypeScript types, WS frame unions, error codes, summary and pairing DTOs |
| `packages/policy` | Rule engine, `realpath` workspace containment, `actionHash`, `redactSecrets`, fuzz tests |
| `packages/crypto` | Pairing tokens/SAS/QR payload, SPKI fingerprinting, P-256 DPoP signing/verification, self-signed TLS material |
| `packages/sdk` | `@hextrail/sdk` zero-dependency ingestion client + shared wire schema |
| `packages/cli` | `hextrail` CLI bundling the standalone server + `stats`, `skills`, `sync` |
| `docs/` | Agent monitor design spec, Phase 1/2 contracts, architecture diagram, release runbook, screenshot gallery |
| `apps/web/public/screenshots/` + `docs/screenshots/` | Landing page / README screenshots (keep both copies in sync) |
| `.github/workflows/` | CI: typecheck, lint, tests (Linux/macOS/Windows), SDK/server contract, web build, SDK package check, production audit |

Shared interfaces are pinned in [`docs/agent-monitor-phase1-contract.md`](docs/agent-monitor-phase1-contract.md) and [`docs/agent-monitor-phase2-contract.md`](docs/agent-monitor-phase2-contract.md), with architecture in [`docs/agent-monitor-design.md`](docs/agent-monitor-design.md). Do not rename or reshape exported contract symbols without updating the relevant contract doc and downstream packages in the same PR.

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
```

Focused checks while iterating:

```bash
pnpm --filter @hextrail/web typecheck
pnpm --filter @hextrail/web lint
pnpm --filter @hextrail/web test
pnpm --filter @hextrail/daemon test
pnpm --filter @hextrail/mobile test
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
- **Keep docs truthful.** If you ship a feature, update the README/design docs. If something is a preview or planned (e.g. native home-screen widgets are Phase 3 with scaffolds + config plugin/bridge landed but native prebuild/build pending), label it that way in UI copy.

## Local-first, privacy & security rules

Hextrail's trust model is part of its product. Contributions must preserve it:

- **No outbound telemetry or required cloud services.** Do not add analytics, hosted ingest, remote fonts/scripts, accounts, or network calls on the default local path.
- **Fail closed.** Auth failures, unknown or missing `Host`, any `Origin` header, unknown pairing tokens, replayed DPoP nonces, expired host-side policy approvals, and unreachable hosts must deny by default.
- **Loopback by default.** `agentd` binds `127.0.0.1` unless the operator explicitly passes `--unsafe-bind` and configures allowed hosts. Never weaken Host/Origin validation or TLS/SPKI checks.
- **Redact before writing or broadcasting.** Apply secret redaction to trace metadata, span attributes, errors, `agentd` WS events, and summary payloads. Redaction is pattern-based, not full PII detection — still avoid storing prompts, file contents, and tool arguments.
- **Least privilege for the phone.** The phone is a read-only monitor, not a remote control. Policy edits, workspace roots, tool approvals, interrupts, and new pairings stay host-side (or in the coding client); the phone streams live status/diffs only. Widget tokens stay `status:read` only and summary payloads stay small and free of code, paths, and raw commands.
- **Security issues:** do not open a public issue with exploit details. Follow the repository's security reporting guidance or contact the maintainers privately first.

## How to pick an issue

1. Look for issues labelled [`good first issue`](https://github.com/apiz23/hextrail/issues?q=is%3Aissue+is%3Aopen+label%3A%22good+first+issue%22) or `help wanted`.
2. Comment on the issue saying you'd like to work on it (and ask questions if scope is unclear) before investing in a large PR.
3. For a new feature or refactor, open an issue first so the approach can be agreed before you write code.
4. Keep PRs small and reviewable: one logical change per PR.

## Where to start

- **Web UI & landing page (`apps/web`):** onboarding and empty states, dashboard charts/accessibility, responsive polish, Skills Hub UX, landing page copy/showcase. Reuse the neutral token system and existing components; verify keyboard/focus behavior and check mobile widths.
- **Daemon, policy & crypto (`apps/daemon`, `packages/protocol`, `packages/policy`, `packages/crypto`):** provider-native adapter improvements (Claude Code stream-json, Codex app-server JSON-RPC, and OpenCode ACP are implemented with fake-CLI tests; real-CLI integration and edge cases are a good next step), shell/demo adapters, policy rules and path-escape tests, redaction patterns, pairing/TLS/DpoP edge cases, and packaging.
- **Read-only mobile monitor (`apps/mobile`):** Expo/React Native UI states, pairing/probe UX, read-only thread status stream/diff rendering, Phase 3 widget layouts + `HextrailWidgetBridge` module + `withHextrailWidgets` config plugin, settings diagnostics. Keep the phone monitor-only (no prompt input, approve/reject, interrupt, or remote-control actions); policy and approvals stay host-side. Pure-TS client logic and widget bridge wrapper are unit-tested with Vitest and need no native build; native widget target builds need `expo prebuild` + Xcode/Gradle.
- **Docs & screenshots (`README.md`, `CONTRIBUTING.md`, `docs/`, `docs/screenshots/`, `apps/web/public/screenshots/`):** fix inaccuracies, document new commands/flows, add architecture notes. When updating screenshots: capture from the local app with demo data, avoid personal paths/names, keep dimensions consistent (1440×900), optimize file size, and copy the same files into both `apps/web/public/screenshots/` and `docs/screenshots/`. Keep the agent monitor preview read-only (Phase 3 widgets labelled as preview; no approve/reject bar, prompt input, or interrupt button).
- **Tests & tooling:** new contract tests, cross-platform edge cases, CI improvements, and release checks.

## Pull request checklist

- [ ] The change is scoped to one logical purpose and linked to an issue (or explains why not).
- [ ] `pnpm typecheck` and `pnpm test` pass (or the relevant filtered equivalents for the packages you touched).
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
