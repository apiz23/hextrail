# Releasing `@hextrail/sdk` and `hextrail` CLI

**Status: not yet published to npm.**

This is the runbook for publishing:
1. **`@hextrail/sdk`** (`packages/sdk`) to npm with Trusted Publishing (GitHub Actions OIDC).
2. **`hextrail`** (`packages/cli`) to npm as the standalone 1-command local developer CLI (`npx hextrail`).

Everything in §1–§4 is a prerequisite that a human must complete before automated publishing can run.

---

## 0. Current blockers

None of these are code problems. All are account/infrastructure state.

| # | Blocker | Where it is resolved |
|---|---|---|
| 1 | The `@hextrail` npm scope does not exist | npmjs.com — §1 |
| 2 | No GitHub Environment `npm-release` with required reviewers | §2 |
| 3 | No Trusted Publisher configured on the npm packages | §3 |
| 4 | The wire contract is not frozen; version is `0.1.0` | §6 |

Resolved and no longer blocking:

| # | Was | Resolution |
|---|---|---|
| ~~2~~ | The repository was not on GitHub, so no Actions ran | Pushed to `github.com/apiz23/hextrail`; CI runs on every push to `main` and PRs |
| ~~5~~ | `DEFAULT_ENDPOINT` (`https://ingest.hextrail.ai/api/v1/traces`) did not resolve | The default was removed; `endpoint` is now required and validated — §5 |

---

## 1. Claim the npm scope & package names

The `@hextrail` scope and `hextrail` package name must be claimed on npmjs.com.

1. Sign in to npmjs.com.
2. Create the organisation `hextrail`, **or** publish `@hextrail/sdk` from a personal account (which claims the scope implicitly).
3. Set package access to **public** — both `@hextrail/sdk` and `hextrail` are MIT and must be installable without a paid plan.

Verify:

```bash
npm view @hextrail/sdk version   # expect: 404 Not Found until first publish
npm view hextrail version        # expect: 404 Not Found until first publish
```

---

## 2. Repository settings on GitHub

### 2.1 Pre-release git hygiene

Confirm before tagging or pushing a release commit that no local database or secret file is tracked or staged:

```bash
git status --porcelain
```

`.gitignore` already excludes `.env`, `.env.local`, `.env.*.local`, `.hextrail/`, `*.db`, `*.db-wal`, and `*.db-shm`. `.env.example` is deliberately kept.

### 2.2 Branch protection on `main`

Require the CI workflow to pass before merge. Required status checks:

| Check name | Job |
|---|---|
| `Typecheck, lint, tests` | `ci.yml` → `quality` |
| `Tests (macOS)` | `ci.yml` → `quality-macos` |
| `SDK/server schema contract` | `ci.yml` → `contract` |
| `Next.js production build` | `ci.yml` → `build-web` |
| `Package build and tarball inspection` | `ci.yml` → `package` |
| `Dependency audit (prod)` | `ci.yml` → `security` |
| `Privacy & zero-egress audit` | `ci.yml` → `privacy` |
| `Analyze (javascript-typescript)` | `codeql.yml` → `analyze` |

Require these on PRs **and** on direct pushes to `main`.

### 2.3 Create the release environment

The publish job is bound to a GitHub Environment named **`npm-release`**. Until that environment exists, the job cannot run.

1. Repository → **Settings** → **Environments** → **New environment**.
2. Name it exactly `npm-release`.
3. Enable **Required reviewers** and add at least one person.
4. Leave "Prevent self-review" on if the release should require a second person.

### 2.4 Repository secrets

**None.** Trusted Publishing uses GitHub OIDC (`id-token: write`) instead of long-lived `NPM_TOKEN` secrets.

---

## 3. Configure the Trusted Publisher on npm

Do this **after** §1 and §2.

1. npmjs.com → package page → **Settings** → **Trusted Publisher**.
2. Choose **GitHub Actions** and fill in:

| Field | Value |
|---|---|
| Organization / User | the GitHub owner (org or user) |
| Repository | `hextrail` |
| Workflow filename | `release-sdk.yml` (for `@hextrail/sdk`) |
| Environment | `npm-release` |

3. Leave publishing access as **public**.

Requirements verified against the workflow:
- npm CLI **≥ 11.5.1** (`npm install --global npm@latest` in the workflow).
- Workflow permission **`id-token: write`** scoped only to the `publish` job.
- GitHub-hosted runner (`ubuntu-latest`).

---

## 4. Triggering an `@hextrail/sdk` release

The workflow is **manual-dispatch only**.

### 4.1 Before triggering

1. Bump `version` in `packages/sdk/package.json`.
2. Update release notes in `packages/sdk/README.md`.
3. Confirm CI is green on the exact commit you intend to release.
4. Run the local gate:

```bash
pnpm release:check
```

5. Preview the tarball contents:

```bash
pnpm release:preview
```

### 4.2 Triggering

Actions → **Release SDK** → **Run workflow** → type `publish` in the confirmation field → run.

### 4.3 After publishing

1. Confirm the provenance attestation on the npm package page.
2. Verify installation outside the monorepo:

```bash
npm install @hextrail/sdk@<version>
```

3. Create a signed git tag after verifying the release:

```bash
git tag -s sdk-v<version> -m "Release @hextrail/sdk v<version>"
git push origin sdk-v<version>
```

---

## 5. Publishing the `hextrail` CLI (`packages/cli`)

`packages/cli` bundles the standalone Next.js dashboard (`apps/web/.next/standalone` + `.next/static`) into `packages/cli/dist/web` so `npx hextrail` works out of the box with zero build step for users.

### 5.1 Pre-publish checklist

1. Bump `version` in `packages/cli/package.json`.
2. Run the full workspace check and build the standalone CLI bundle:

```bash
pnpm typecheck
pnpm lint
pnpm test
pnpm build:cli
```

3. Verify the CLI unit tests and tarball contents:

```bash
pnpm --filter hextrail test
pnpm --filter hextrail exec npm pack --dry-run
```

Confirm the tarball includes `bin/hextrail.mjs`, `dist/web/apps/web/server.js` (or `dist/web/server.js`), `.next/static`, `README.md`, and `LICENSE`, and excludes any `.db` or `.env` files.

4. Smoke-test the packed tarball locally:

```bash
pnpm --filter hextrail exec npm pack
npx --yes ./packages/cli/hextrail-<version>.tgz --help
npx --yes ./packages/cli/hextrail-<version>.tgz --no-open --port 3738
```

Remove the `.tgz` file afterwards (`*.tgz` is gitignored).

### 5.2 Publish

The CLI is published by the **Release CLI** workflow (`.github/workflows/release-cli.yml`), using the same Trusted Publishing (OIDC) path as the SDK — no `NODE_AUTH_TOKEN` lives on a developer machine.

Before triggering, complete the same npm/git prerequisites as §1–§3, configuring the Trusted Publisher for the `hextrail` package:

| Field | Value |
|---|---|
| Organization / User | the GitHub owner (org or user) |
| Repository | `hextrail` |
| Workflow filename | `release-cli.yml` |
| Environment | `npm-release` |

Then: Actions → **Release CLI** → **Run workflow** → type `publish` in the confirmation field → run. The workflow builds the standalone bundle, verifies the packed tarball contains `bin/hextrail.mjs` and the bundled `server.js`/static assets, refuses to publish if any `.db` or `.env` file slipped in, packs the release tarball, records a GitHub build provenance attestation (`actions/attest-build-provenance@v2`), and publishes that exact attested tarball with `npm publish --provenance`.

Create a signed git tag after a successful publish:

```bash
git tag -s cli-v<version> -m "Release hextrail CLI v<version>"
git push origin cli-v<version>
```

---

## 6. Endpoint & contract stability

- `endpoint` is required on `HextrailClient` (`LOCAL_ENDPOINT` is exported for local development).
- Both `@hextrail/sdk` and `hextrail` are at `0.1.0`; keep `apps/web/src/lib/ingestion/schema.test.ts` as the contract gate between the SDK and server ingestion route.

---

## 7. Signed releases, provenance & privacy gate

### 7.1 npm Trusted Publishing & GitHub artifact attestations

Both `.github/workflows/release-sdk.yml` and `.github/workflows/release-cli.yml` follow a keyless, verifiable supply-chain flow:

1. **No long-lived `NPM_TOKEN`:** Neither GitHub Actions secrets nor developer laptops hold long-lived npm publish tokens. Publishing relies exclusively on GitHub Actions OIDC (`id-token: write`, scoped only to the `publish` job behind the `npm-release` approval environment).
2. **Pack once, attest, publish the exact tarball:** In the `publish` job, the workflow runs `npm pack` into `packages/sdk/` or `packages/cli/`, attests that exact `.tgz` file with `actions/attest-build-provenance@v2` (`attestations: write`, scoped only to `publish`), and publishes that exact tarball with `npm publish "./<tarball>" --provenance --access public`. Because the tarball is not re-packed between attestation and publish, the GitHub build provenance digest and the npm registry tarball digest are identical.
3. **Verifying a published release:**

```bash
# Verify npm registry Sigstore provenance signatures on installed packages
npm audit signatures

# Verify a downloaded release tarball against GitHub's build provenance ledger
gh attestation verify hextrail-<version>.tgz --owner apiz23
gh attestation verify hextrail-sdk-<version>.tgz --owner apiz23
```

### 7.2 Signed git tags & checksums

- Always sign release tags (`git tag -s`) using an SSH or GPG signing key registered on GitHub (`git tag -v sdk-v<version>` / `git tag -v cli-v<version>` to verify).
- When attaching any manual release archives to a GitHub Release, generate and publish a `SHA256SUMS.txt` alongside them (`shasum -a 256 *.tgz > SHA256SUMS.txt` on macOS or `sha256sum *.tgz > SHA256SUMS.txt` on Linux) and keep `*.tgz` untracked (`*.tgz` is gitignored).

### 7.3 Optional container provenance & keyless Cosign

If publishing self-hosted container images built from the root `Dockerfile` to a registry (e.g., GHCR):

```bash
# Build and push with SLSA provenance + SBOM attestations
docker buildx build \
  --platform linux/amd64,linux/arm64 \
  --provenance=true \
  --sbom=true \
  --push \
  -t ghcr.io/apiz23/hextrail:<version> .

# Sign the immutable image digest using keyless Sigstore OIDC (no static signing key)
cosign sign --yes ghcr.io/apiz23/hextrail@sha256:<digest>

# Verify image signature
cosign verify \
  --certificate-identity-regexp "^https://github.com/apiz23/hextrail/" \
  --certificate-oidc-issuer "https://token.actions.githubusercontent.com" \
  ghcr.io/apiz23/hextrail@sha256:<digest>
```

### 7.4 Key & credential hygiene

- Never create or commit long-lived `NPM_TOKEN` / `NODE_AUTH_TOKEN` secrets.
- Never commit `.tgz` tarballs, `.env` files, SQLite databases (`*.db`), TLS private keys (`key.pem`), or optional push tokens (`HEXTRAIL_PUSH_WORKER_TOKEN`, `PUSH_WORKER_TOKEN`).
- Keep `id-token: write` and `attestations: write` scoped strictly to the environment-protected `publish` job — never workflow-wide.

### 7.5 Zero-egress privacy gate

Before any release (and automatically on every PR/push in `ci.yml` → `privacy`), run the static zero-egress audit and its unit test suite:

```bash
pnpm privacy:check
pnpm privacy:test
```

The audit verifies zero analytics/telemetry packages across all workspace `package.json` files (including opt-in `apps/push-worker`), zero tracking APIs or telemetry domains in shipped source files, and no unrecognized hardcoded external URLs outside the documented allowlist in `scripts/privacy-check.mjs`.

---

## 8. Local release commands

| Command | Does | Time |
|---|---|---|
| `pnpm privacy:check` | Static zero-egress & telemetry audit across workspace dependencies and shipped source | ~1 s |
| `pnpm privacy:test` | Unit test suite for the zero-egress audit (`node --test`) | ~1 s |
| `pnpm release:check` | Full `@hextrail/sdk` gate: builds, packs, inspects tarball, scans for secrets, installs into a clean project, typechecks with `skipLibCheck: false` | ~1–2 min |
| `pnpm release:check:quick` | Same minus the external install and typecheck | ~20 s |
| `pnpm release:preview` | `npm pack --dry-run` for `@hextrail/sdk` | ~5 s |
| `pnpm build:cli` | Builds SDK, standalone Next.js web app, and bundles `packages/cli/dist/web` | ~1–2 min |
