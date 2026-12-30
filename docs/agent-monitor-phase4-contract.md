# Agent Monitor — Phase 4 Contract (Optional Push Wake, Live Activities, Signed Releases & Zero-Egress Gate)

Companion to [agent-monitor-design.md](./agent-monitor-design.md), [agent-monitor-phase1-contract.md](./agent-monitor-phase1-contract.md), [agent-monitor-phase2-contract.md](./agent-monitor-phase2-contract.md), and [agent-monitor-phase3-contract.md](./agent-monitor-phase3-contract.md).

This document pins the **optional Phase 4** capabilities:

1. **Stateless wake-only push worker & opt-in daemon notifier** (content-free `{ "wake": true }` signal).
2. **iOS Live Activities** (lock-screen-safe, read-only aggregate monitor counts).
3. **Signed releases & CI zero-egress privacy gate** (OIDC Trusted Publishing, GitHub artifact attestations, signed tags, optional container provenance/cosign, and static zero-egress audit).

All Phase 4 network features remain **strictly opt-in**. Out of the box, Hextrail (`apps/web`, `apps/daemon`, `apps/mobile`, `packages/*`) continues to operate 100% locally with zero outbound telemetry and zero required cloud services.

---

## 1. Workstream Ownership (Disjoint Paths)

| Workstream | Owned Paths | Deliverable |
| :--- | :--- | :--- |
| Push wake worker & daemon notifier | `apps/push-worker/**`, `apps/daemon/**` | Stateless Cloudflare Worker (`POST /v1/wake`), strict payload validation, content-free upstream forwarding, opt-in `agentd` wake notifier (`HEXTRAIL_PUSH_WORKER_URL` / `HEXTRAIL_PUSH_WORKER_TOKEN`) |
| iOS Live Activities | `apps/mobile/**` | ActivityKit attributes/views scaffold, Expo bridge/config plugin (`NSSupportsLiveActivities`), pure-TS state mapping & tests (native Xcode build pending) |
| Signed releases, privacy gate & docs (Agent PR) | `docs/agent-monitor-phase4-contract.md`, `scripts/privacy-check.mjs`, `scripts/privacy-check.test.mjs`, `package.json`, `.github/workflows/ci.yml`, `.github/workflows/release-cli.yml`, `.github/workflows/release-sdk.yml`, `docs/RELEASING.md`, `README.md`, `CONTRIBUTING.md` | Pinned Phase 4 contract, zero-egress static audit + unit tests, CI privacy job, release tarball attestations, runbook & contributor docs |

---

## 2. Optional Stateless Push Wake Worker Contract (`apps/push-worker`)

### 2.1 Architecture & Stateless Invariants

The push worker exists solely to solve mobile OS background-fetch latency (15–30 min widget polling vs. 1–3 s wake alert when a local agent thread enters `waiting_approval`). The worker is self-hostable on the user's own Cloudflare Workers account and is never required to run Hextrail.

- **Runtime:** Stateless Cloudflare Worker (standard Fetch `export default { fetch(request, env) }`), zero runtime dependencies.
- **Zero storage:** Must NOT bind or use KV, D1, R2, Durable Objects, Queues, Cache API persistence, or Analytics Engine.
- **Zero logging:** Must NOT log request bodies, headers, tokens, device tokens, IP addresses, or upstream payloads (`console.log` / structured request telemetry forbidden).
- **No CORS / no browser access:**
  - Any request containing an `Origin` header MUST be rejected fail-closed with `403 Forbidden`.
  - Responses MUST NOT include `Access-Control-Allow-*` headers.
  - Responses MUST include `Cache-Control: no-store`.

### 2.2 HTTP Endpoint (`POST /v1/wake`)

- **Method & Path:** Only `POST /v1/wake` is accepted.
  - Any other path returns `404 Not Found`.
  - Any other method on `/v1/wake` returns `405 Method Not Allowed`.
- **Authentication:**
  - Header: `Authorization: Bearer <PUSH_WORKER_TOKEN>`.
  - Verified with a constant-time comparison against the configured worker secret (`env.PUSH_WORKER_TOKEN`).
  - Fail closed: if `PUSH_WORKER_TOKEN` is unset/empty in the worker environment, reject with `503 Service Unavailable` (never fall back to unauthenticated mode). If the header is missing, malformed, or mismatched, reject with `401 Unauthorized`.
- **Content-Type & Body Size:**
  - Must be `application/json` (reject others with `415 Unsupported Media Type` or `400 Bad Request`).
  - Strict body size cap (e.g. `<= 1024` bytes; reject oversized bodies with `413 Payload Too Large`).

### 2.3 Strict Content-Free Payload Schema

Only two JSON shapes are valid:

1. **Default content-free wake:**
   ```json
   { "wake": true }
   ```
2. **Optional opaque AEAD wake** (ciphertext encrypted end-to-end between host and paired device; the worker holds no key and cannot inspect plaintext):
   ```json
   { "wake": true, "aead": "<base64url>" }
   ```

Validation rules (fail closed with `400 Bad Request`):
- Top-level value must be a plain JSON object.
- `wake` MUST be strictly boolean `true` (reject `false`, `1`, `"true"`, or omitted).
- If `aead` is present, it MUST be a non-empty base64url string (`^[A-Za-z0-9_-]+$`, bounded length e.g. `<= 512` chars).
- **Reject all unknown keys.** In particular, any content-bearing field (`title`, `body`, `message`, `alert`, `prompt`, `code`, `diff`, `path`, `command`, `threadId`, `repo`, `branch`, `token`, `secret`, etc.) MUST be rejected.

### 2.4 Upstream Forwarding

When an upstream push gateway is configured in worker secrets (e.g., APNs/FCM silent background push or an operator-configured webhook), the worker forwards a **strictly content-free** wake payload (`{ "wake": true }` or `{ "wake": true, "aead": "<base64url>" }`).

- No user prompts, file paths, diffs, thread titles, tool arguments, or host metadata may ever be added to the upstream payload.
- On receiving a wake, the paired phone fetches fresh redacted state directly from `agentd` over Tailscale or LAN using TLS 1.3 + SPKI pinning (`GET /api/summary`).

### 2.5 Opt-In Daemon Wake Notifier (`apps/daemon`)

- **Disabled by default:** When `HEXTRAIL_PUSH_WORKER_URL` and `HEXTRAIL_PUSH_WORKER_TOKEN` are unset, `agentd` makes **zero** outbound HTTP requests.
- **Configuration:**
  - `HEXTRAIL_PUSH_WORKER_URL`: full `POST /v1/wake` endpoint URL (must use `https://` for non-loopback hosts; reject cleartext remote `http://` fail-closed).
  - `HEXTRAIL_PUSH_WORKER_TOKEN`: bearer token matching the worker's `PUSH_WORKER_TOKEN`. Never logged, never returned in `/api/summary` or WS events, never written to SQLite.
- **Trigger & Payload:**
  - Fires ONLY on `approval_requested` events (when host-side policy pauses a tool call in `ask` state).
  - Sends ONLY `{"wake":true}` with `Authorization: Bearer <HEXTRAIL_PUSH_WORKER_TOKEN>` and `Content-Type: application/json` (no `Origin` header).
  - Best-effort, bounded timeout, non-blocking: push failures MUST NOT block, alter, or bypass local policy gating or daemon availability.

### 2.6 Legal & Terms-of-Service Boundaries

- **Single-user, own-account operation:** Hextrail's daemon and optional push worker operate strictly on the user's own hardware and (if opted in) the user's own Cloudflare/push account.
- **No credential sharing or account pooling:** Hextrail never shares, proxies, resells, or pools AI provider credentials, session cookies, or OAuth tokens across users or machines.
- **No scraping or unofficial provider automation:** Adapters invoke official local CLI interfaces (`claude`, `codex`, `opencode`) within normal single-user quota and provider Terms of Service. No browser automation scraping, anti-bot bypassing, or covert API harvesting is permitted.

---

## 3. iOS Live Activities Contract (`apps/mobile`)

iOS Live Activities extend Phase 3's home-screen widget model onto the Lock Screen and Dynamic Island while keeping the exact same **monitor-only** and **lock-screen-safe** guarantees.

### 3.1 Lock-Screen-Safe Data Model (Aggregate Counts Only)

Live Activity attributes and dynamic `ContentState` MUST contain only aggregate status metadata:

| Field | Type | Constraints |
| :--- | :--- | :--- |
| `hostName` | `string` | Redacted display name, truncated (`<= 64` chars), control characters stripped |
| `waitingApproval` | `number` | Non-negative integer count of threads awaiting host-side approval |
| `running` | `number` | Non-negative integer count of actively running threads |
| `error` | `number` | Non-negative integer count of threads in error state |
| `idle` | `number` | Non-negative integer count of idle threads |
| `freshness` | `"fresh" \| "stale" \| "asleep" \| "unconfigured"` | Computed with the Phase 3 freshness rules (§3.3) |
| `lastFetchedAtMs` | `number` | Epoch ms of last successful `200`/`304` summary refresh |

**Explicitly forbidden on Live Activities (Lock Screen / Dynamic Island):**
- No code snippets, diffs, or file contents.
- No filesystem paths, repo trees, or raw shell commands.
- No raw prompts, tool arguments, or model output text.
- No bearer tokens, `widgetToken`, SPKI pins, pairing tokens, or error response bodies.

### 3.2 Monitor-Only / Read-Only Guarantee

Live Activities are strictly view-only:
- **No interactive mutation controls:** No approve/reject buttons, no prompt input, no interrupt/stop action, and no remote command triggers in Lock Screen, Notification Center, or Dynamic Island presentations.
- **Deep links only:** Tapping a Live Activity opens the read-only mobile monitor using the existing `t3app://` URL scheme:
  - `t3app://threads` — normal/stale/asleep states (opens the read-only Threads List).
  - `t3app://pair` — `unconfigured` / revoked state (opens Pairing screen).

### 3.3 Freshness, Stale & Host Asleep Rules

Live Activities reuse the exact Phase 3 freshness contract (`docs/agent-monitor-phase3-contract.md` §5):

| State | Condition | Presentation |
| :--- | :--- | :--- |
| `fresh` | `age < 2 min` (`< 120,000 ms`) and `host.online == true` | Full-saturation priority badge (`N NEEDS APPROVAL` > `N RUNNING` > `N ERROR` > `ALL IDLE`) |
| `stale` | `2 min <= age < 15 min` and `host.online == true` | Muted tint, running indicator frozen/paused (`Last seen Xm ago`) |
| `asleep` | `age >= 15 min` OR host unreachable OR `host.online == false` | `HOST ASLEEP`, running indicators cleared |
| `unconfigured` | Missing config/token or `401`/`403` | Fail closed: clear counts and end/dismiss activity (or render `PAIR REQUIRED` linking to `t3app://pair`) |

### 3.4 Platform Configuration & Build Status

- **Info.plist:** `NSSupportsLiveActivities` set to `true` via Expo config plugin (`apps/mobile/plugins/withHextrailWidgets.cjs` or companion plugin).
- **Native build status:** Swift/ActivityKit source scaffolds, TypeScript state mappers, bridge wrappers, and Vitest unit tests land in Phase 4. Native Xcode compilation (`expo prebuild` + Widget Extension target + ActivityKit signing + physical iOS device verification) remains pending because Xcode is not present in this environment.

---

## 4. Signed Releases & Supply-Chain Provenance Contract

### 4.1 npm Trusted Publishing (OIDC)

Both `@hextrail/sdk` (`.github/workflows/release-sdk.yml`) and `hextrail` (`.github/workflows/release-cli.yml`) publish exclusively through **npm Trusted Publishing (GitHub Actions OIDC)**:
- **Zero long-lived `NPM_TOKEN`:** No `NPM_TOKEN` or `NODE_AUTH_TOKEN` secret is stored in GitHub Actions or required on developer machines.
- **Least-privilege permissions:** Workflow top-level permission is `contents: read`. Elevated scopes (`id-token: write`, `attestations: write`) are granted **only** to the `publish` job, which is gated by manual confirmation (`confirm == "publish"`) and the protected `npm-release` GitHub Environment (required human reviewers).
- **Provenance flag:** `npm publish <tarball> --provenance --access public` attaches a Sigstore-backed npm provenance attestation linking the published package to the exact commit SHA and workflow run.

### 4.2 GitHub Artifact Build Provenance Attestations

Before publishing to npm, both release workflows pack the exact release tarball (`npm pack`) and generate a GitHub Build Provenance Attestation using `actions/attest-build-provenance@v2` (`attestations: write` on the `publish` job):
- `@hextrail/sdk`: attests `packages/sdk/*.tgz` and publishes that exact attested tarball (`npm publish ./<tarball> --provenance --access public`).
- `hextrail` CLI: attests `packages/cli/*.tgz` and publishes that exact attested tarball (`npm publish ./<tarball> --provenance --access public`).
- Packed `*.tgz` files remain gitignored (`.gitignore`) and are never committed to the repository.
- Consumers can verify downloaded tarballs offline/online with `gh attestation verify <tarball> --owner apiz23` as well as `npm audit signatures`.

### 4.3 Signed Git Tags

Maintainers SHOULD create cryptographically signed annotated git tags (`git tag -s sdk-v<version>` / `git tag -s cli-v<version>`, using SSH or GPG commit signing) after verifying the published package and provenance. Unsigned tag pushes remain disabled as automatic publish triggers until environment protection and maintainer verification rules are finalized.

### 4.4 Optional Self-Hosted Container Provenance & Cosign

For operators or future releases publishing container images from the root `Dockerfile`:
- Build multi-arch or single-arch images with SLSA provenance and SBOM attestations: `docker buildx build --provenance=true --sbom=true ...`.
- Sign published image digests using keyless Sigstore `cosign sign` (GitHub Actions OIDC, no static private signing keys) and document verification via `cosign verify` in [`docs/RELEASING.md`](./RELEASING.md).

---

## 5. CI Zero-Egress & Privacy Gate Contract

### 5.1 Privacy Invariants

Hextrail enforces the following invariants continuously via static CI auditing and unit tests:

1. **Zero analytics or telemetry packages:** No workspace `package.json` (`dependencies`, `devDependencies`, `optionalDependencies`, `peerDependencies`) may include analytics, crash-reporting, or session-replay SDKs (e.g. Sentry, PostHog, Mixpanel, Segment, Amplitude, Datadog, New Relic, FullStory, Hotjar, Plausible, Umami, Vercel Analytics, Google Analytics, etc.).
2. **Zero tracking APIs or analytics domains in shipped sources:** Shipped source code must not call browser/app tracking APIs (`navigator.sendBeacon`, `gtag(`, `dataLayer`, `analytics.track`, etc.) or embed analytics/ad/telemetry endpoints.
3. **No hidden hardcoded external URLs in default shipped paths:** Every hardcoded `http://` / `https://` URL in default shipped source directories must match a small, explicit, code-reviewed allowlist (loopback `localhost`/`127.0.0.1`/`[::1]`, repository links `github.com/apiz23/hextrail`, `nodejs.org` upgrade hint, XML/SVG standard schema URIs, RFC 6598/mDNS local documentation snippets, and template/placeholder examples). Any unrecognized external URL fails CI.
4. **Opt-in boundary for `apps/push-worker`:** Because `apps/push-worker` is an optional, user-deployed Cloudflare Worker that forwards wake signals to user-configured upstream push endpoints, its source files are excluded from the default-path zero-egress URL scan — **however**, its `package.json` IS audited for analytics/telemetry dependencies and it must never be imported by default runtime paths.
5. **Redaction & local-first defaults:** Secret redaction runs before SQLite persistence and before WS/summary broadcast; `agentd` binds loopback (`127.0.0.1`) by default and refuses non-loopback binds without explicit `--unsafe-bind`.

### 5.2 Audit Script, Tests & CI Integration

- **Script:** `scripts/privacy-check.mjs` (Node 22+ ESM, zero external dependencies, supports `--root <dir>` for isolated fixture testing).
- **Unit tests:** `scripts/privacy-check.test.mjs` (`node:test`, portable across Linux/macOS/Windows) covering clean pass, forbidden dependency fail, tracking API/domain fail, unknown external URL fail, allowlisted benign URL pass, test-file exclusion, and `apps/push-worker` source exclusion (with dependency audit still active).
- **Root scripts (`package.json`):**
  - `pnpm privacy:check` → `node scripts/privacy-check.mjs`
  - `pnpm privacy:test` → `node --test scripts/privacy-check.test.mjs`
- **CI job (`.github/workflows/ci.yml`):** Dedicated job `privacy` (`Privacy & zero-egress audit`) on `ubuntu-latest` running `node scripts/privacy-check.mjs` and `node --test scripts/privacy-check.test.mjs` with zero dependency installation required.

---

## 6. Verification Expectations

Before considering Phase 4 complete, all of the following checks must pass:

```bash
node scripts/privacy-check.mjs
node --test scripts/privacy-check.test.mjs
pnpm typecheck
pnpm test
```

Additionally:
- `.github/workflows/ci.yml`, `.github/workflows/release-sdk.yml`, and `.github/workflows/release-cli.yml` must parse cleanly as valid YAML and preserve manual-dispatch confirmation + `npm-release` environment gating.
- `apps/push-worker` tests must verify `POST /v1/wake` auth failure, `Origin` rejection, strict `{"wake":true}` / opaque `aead` acceptance, unknown/content key rejection, and content-free upstream forwarding.
- `apps/daemon` tests must verify zero outbound calls when push env vars are unset and `{"wake":true}`-only emission on `approval_requested` when opted in.
- `apps/mobile` tests must verify Live Activity aggregate-only payloads, absence of code/paths/commands/tokens, monitor-only deep links (`t3app://threads`, `t3app://pair`), and freshness/stale/asleep/unconfigured transitions.
