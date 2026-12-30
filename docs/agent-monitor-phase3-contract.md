# Agent Monitor — Phase 3 Contract (Widgets & Monitor-Only Direction)

Companion to [agent-monitor-design.md](./agent-monitor-design.md), [agent-monitor-phase1-contract.md](./agent-monitor-phase1-contract.md), and [agent-monitor-phase2-contract.md](./agent-monitor-phase2-contract.md).

This document pins the **monitor-only** mobile direction and the **Phase 3 home screen widgets** contract (iOS WidgetKit + Android Jetpack Glance).

---

## 1. Direction Update — Monitor-Only Phone Companion

Hextrail's mobile companion and home screen widgets are **strictly monitor-only**:

1. **Read-only mobile surface.** The phone app and widgets display agent status, thread summaries, live read-only event streams, and diffs. They do **not** send prompts (`send_prompt`), approve or reject tool calls (`resolve_approval`), or interrupt threads (`interrupt_thread`).
2. **Remote approvals belong to T3 Code; host policy stays local.** Interactive remote approvals are handled by T3 Code. `agentd`'s host-side policy engine (`allow` / `ask` / `deny`, `realpath` workspace containment, single-use `actionHash`) remains local on the host machine.
3. **Pairing & transport remain intact.** TLS 1.3 + out-of-band SPKI pinning (`t3pair://v1`), 60s QR + 4-digit SAS host confirmation, single-device revocation, and `agentd` core stay unchanged. Pairing continues to return both `bearerToken` (for read-only WS monitoring in the app) and the scoped `widgetToken` (`status:read`) for home screen widgets.
4. **Fail closed on auth or config loss.** If `widgetToken` is missing, malformed, or rejected (`401`/`403`), widgets clear cached thread items and render a non-sensitive `PAIR REQUIRED` state.

### Implementation status — native wiring landed

- `apps/mobile/widgets/**`: WidgetKit (Swift) and Glance (Kotlin) small/medium layouts, summary client/cache, freshness/stale/asleep states, SPKI pinning hooks, Keychain/Keystore token readers.
- `apps/mobile/modules/hextrail-widget-bridge/**`: local Expo module (`HextrailWidgetBridge`) exposing `syncWidgetConfig`, `clearWidgetConfig`, and `reloadWidgets`; writes App Group/SharedPreferences keys + shared Keychain / Android Keystore AES-256-GCM token, and triggers widget reload.
- `apps/mobile/src/lib/widget-bridge.ts` + `App.tsx`: fail-closed config validation and automatic sync on pair/boot, clear on local/host revoke, reload on reconnect/refresh; safe no-op fallback when native module is unavailable (dev/tests/web).
- `apps/mobile/plugins/withHextrailWidgets.cjs`: Expo config plugin adding iOS App Group/Keychain Sharing entitlements + `HextrailWidgetKeychainAccessGroup` Info.plist key + `t3app` URL scheme, Android widget receiver/strings/resources, Glance/WorkManager Gradle deps, and guarded copying of widget sources during prebuild.
- Remaining before store distribution: run `npx expo prebuild`, add the Xcode `HextrailWidgetExtension` target (iOS), compile/verify Glance + Compose setup (Android), verify live SPKI pinning against `agentd start --tls`, device-test widgets, and package for app stores.

---

## 2. Workstream Ownership (Disjoint Paths)

| Path | Owner | Deliverable |
| :--- | :--- | :--- |
| `apps/mobile/widgets/**` | Agent W (Widgets) | Native iOS WidgetKit (Swift) & Android Glance (Kotlin) widget scaffolds, config/keychain/keystore helpers, `GET /api/summary` clients, XML/plist snippets, integration READMEs |
| `docs/agent-monitor-phase3-contract.md` | Agent W (Widgets) | Pinned monitor-only & Phase 3 widget contract (this document) |
| `docs/agent-monitor-design.md` | Agent W (Widgets) | Direction update & roadmap alignment for monitor-only phone + Phase 3 widgets |

Out of scope for Phase 3 scaffold work (do not edit in this workstream): `apps/mobile/src`, `apps/mobile/App.tsx`, `package.json`, `README.md`, `CONTRIBUTING.md`, `apps/web`, `apps/daemon`, `packages`.

---

## 3. Widget Summary API Contract (`GET /api/summary`)

Already implemented in `apps/daemon/src/server.ts` (`handleSummary`) and typed in `@hextrail/protocol` (`SummaryResponse`, `SummaryItem`).

### Authentication & Transport
- **Endpoint:** `GET /api/summary`
- **Authorization:** `Authorization: Bearer <widgetToken>`
  - Scoped to `status:read` (stored hashed in `devices.widget_token_hash`).
  - **Bearer-only** (no DPoP signature required, because OS widget extensions run in the background/lock screen without interactive key signing).
  - Using a `widgetToken` on any full-scope or mutating endpoint (`GET /api/threads`, `POST /api/threads`, `WSS /ws`) fails closed with `403 Forbidden` (`{ "error": "forbidden" }`).
  - Missing, invalid, or revoked token fails closed with `401 Unauthorized` (`{ "error": "unauthorized" }`).
- **Headers:**
  - Request: `Authorization: Bearer <token>`, `Accept: application/json`, optional `If-None-Match: <lastEtag>`.
  - **Do NOT send an `Origin` header** (`agentd` rejects any request containing `Origin` with `403`).
  - Response: `Content-Type: application/json; charset=utf-8`, `ETag: "<24-hex>"`, `Cache-Control: no-store`.
- **Transport security:**
  - HTTPS only (`https://` scheme required; cleartext `http://` URLs MUST be rejected by widget clients).
  - **Android, same network only:** a request is sent only when the phone's Wi-Fi or Ethernet network has the endpoint's address in its own subnet, and it is bound to that network. Mobile data and VPN routes (Tailscale included) never qualify. Elsewhere nothing is sent and widgets show the last saved summary with its age.
  - iOS dual-endpoint fallback: when `lanUrl` is configured, try `lanUrl` first with a short timeout (`2.5s`), then fall back to `tsUrl` (`7s` timeout).
  - SPKI certificate pinning against `hextrail.widget.spkiFp` (`sha256:<base64url>`) is required before production release with self-signed `agentd tls init` certificates (see §10).

### Response Payload (`200 OK`)

```json
{
  "ts": 1797314701000,
  "host": {
    "name": "ocgt-mbp",
    "online": true
  },
  "counts": {
    "waitingApproval": 1,
    "running": 2,
    "error": 0,
    "idle": 3
  },
  "items": [
    {
      "id": "thr_01J...",
      "title": "Fix auth middleware",
      "repo": "hextrail",
      "branch": "feat/jwt",
      "status": "waiting_approval",
      "updatedAt": 1797314680000
    }
  ]
}
```

### Size Cap & Lock-Screen Redaction
- Daemon enforces `< 1536` bytes (`MAX_SUMMARY_BYTES = 1536`) by trimming lowest-priority trailing items. Clients defensively cap accepted response bodies (e.g., `<= 2048` bytes).
- Daemon applies `redactSecrets(...)` and length truncation (`host.name` ≤ 64, `title` ≤ 80, `repo` basename only ≤ 48, `branch` ≤ 48).
- Optional `tokensByDay` (`{ lastDay, totals, byProvider? }`, last 7 UTC days) carries token totals only; `byProvider` splits `totals` per provider for chart colors. See `docs/agent-monitor-stats-contract.md`.
- **Zero code, file paths, or raw commands** appear anywhere in `/api/summary` or on widget surfaces.
- Widget clients additionally sanitize displayed strings (strip control chars/newlines, truncate safely) and never render unredacted error bodies from the network.

### Conditional Requests (`ETag` / `304 Not Modified`)
- Daemon computes `ETag` as `"<first 24 hex chars of SHA-256(JSON({ host, counts, items, stats, tokensByDay }))>"` (excluding `ts`, so unchanged state returns `304` even as wall-clock time advances).
- On `304 Not Modified`:
  - Body is empty.
  - Widget keeps its cached `SummaryResponse`, updates `lastFetchedAtMs = now`, and updates stored `ETag` if present.
  - Because `lastFetchedAtMs` is refreshed, the host remains **Fresh** without re-downloading JSON.

---

## 4. Status Sort & Priority Hero Mapping

### Thread Status Sort Order
Must match `SUMMARY_STATUS_ORDER` in `apps/daemon/src/server.ts`:

| Priority | Status | Sort Rank | Display Badge |
| :--- | :--- | :---: | :--- |
| 1 | `waiting_approval` | `0` | Needs Approval |
| 2 | `running` | `1` | Running |
| 3 | `error` | `2` | Error |
| 4 | `idle` | `3` | Idle |
| 5 | `interrupted` | `4` | Interrupted |
| 6 | `archived` | `5` | Archived |

- **Tie-breaker:** `updatedAt` descending (most recently active thread first).
- Widgets sort defensively on the client even though `agentd` already returns items sorted.

### Priority Hero Metric (Small 2x2 & Header Summary)

Evaluated in strict top-down order:

| Condition | Hero Text | Tone | Running Indicator |
| :--- | :--- | :--- | :--- |
| Missing token/config or `401`/`403` (`UNCONFIGURED`) | `PAIR REQUIRED` | Muted | Off |
| `age >= 15 min` OR connection refused OR `host.online == false` (`ASLEEP`) | `HOST ASLEEP` | Muted | Cleared (Off) |
| `counts.waitingApproval > 0` | `<N> NEEDS APPROVAL` | Warning (`#FBBF24`) | Paused if stale |
| `counts.running > 0` | `<N> RUNNING` | Accent (`#5B8DEF`) | Active if fresh, Paused (`⏸`) if stale |
| `counts.error > 0` | `1 ERROR` / `<N> ERRORS` | Danger (`#F87171`) | Off |
| Otherwise | `ALL IDLE` | Success (`#34D399`) | Off |

Examples: `1 NEEDS APPROVAL`, `2 RUNNING`, `1 ERROR`, `3 ERRORS`, `ALL IDLE`, `HOST ASLEEP`, `PAIR REQUIRED`.

---

## 5. Freshness, Stale & Host Asleep Rules

Freshness is computed from `age = now - lastFetchedAtMs` (where `lastFetchedAtMs` updates on every successful `200` or `304` response):

| State | Condition | Visual Treatment | Footer Text |
| :--- | :--- | :--- | :--- |
| **Normal (`fresh`)** | `age < 2 min` (`< 120,000 ms`) and `host.online == true` | Full-saturation status dot & hero tint; normal running indicator | `Just now` (`< 60s`) or `1m ago` |
| **Stale (`stale`)** | `2 min <= age < 15 min` (`120,000 ms .. 899,999 ms`) and `host.online == true` | Muted tint; running spinner/dot frozen to pause icon (`⏸` / `pause.fill`) | `Last seen Xm ago` |
| **Host Asleep (`asleep`)** | `age >= 15 min` (`>= 900,000 ms`) OR connection refused / host unreachable OR `host.online == false` | `HOST ASLEEP` state; clears all running animations; monochrome muted palette | `Last seen Xm ago` / `Last seen Xh ago` (or `Offline` if never fetched) |
| **Unconfigured (`unconfigured`)** | Missing `widgetToken`, missing `tsUrl`, or HTTP `401`/`403` | Fail closed: cached items cleared; shows `PAIR REQUIRED` | `Open Hextrail to pair` |

### Timeline Degradation Between Network Polls
Because OS widget budgets refresh over the network every 15–30 minutes, iOS WidgetKit schedules local timeline entries at:
1. `now` (immediately after fetch),
2. `lastFetchedAt + 2 min` (transitions `fresh` -> `stale`), and
3. `lastFetchedAt + 15 min` (transitions `stale` -> `asleep`, clearing running indicators),
with `TimelineReloadPolicy.after(now + 15 min)`.

---

## 6. Widget Layouts & Deep Links

### Small Widget (`2x2` / `systemSmall`)
- **Top row:** Host status dot + redacted `host.name` (truncated 1 line) + pause icon if stale.
- **Hero block:** Priority hero metric (`1 NEEDS APPROVAL` / `2 RUNNING` / `1 ERROR` / `ALL IDLE` / `HOST ASLEEP` / `PAIR REQUIRED`).
- **Context line:** Top sorted thread `title` (1 line, redacted; omitted when asleep/unconfigured/empty).
- **Footer:** Freshness timestamp (`Just now` / `1m ago` / `Last seen Xm ago`).
- **Tap action:** Deep links to `t3app://thread/<topThreadId>` if a top thread exists and state is not `unconfigured`; otherwise `t3app://threads` (or `t3app://pair` when `unconfigured`).

### Medium Widget (`4x2` / `systemMedium`)
- **Header row:** Host status dot + redacted `host.name` + freshness label (with pause icon if stale) + compact counts summary (`waitingApproval`, `running`, `error`, `idle`).
- **Thread list (up to 3 rows):** Sorted by §4 priority order. Each row is an independent deep link (`t3app://thread/<id>`) displaying:
  - Status dot/tint
  - Redacted `title` (single line)
  - `repo · branch` subtitle (single line; basename + branch only — never full filesystem paths, code snippets, or shell commands)
- **Empty / Asleep / Unconfigured body:** Clean status message (`All agents idle`, `Host asleep — waiting for daemon`, or `Pair your host in Hextrail`).

### Deep Link URL Scheme (`t3app://`)
Matches `apps/mobile/app.json` (`"scheme": "t3app"`):

| URI | Purpose |
| :--- | :--- |
| `t3app://thread/<urlEncodedThreadId>` | Open read-only Thread Detail screen for `<id>` |
| `t3app://threads` | Open Threads List screen |
| `t3app://pair` | Open Pairing screen (used on `unconfigured` / `401` revoked) |

---

## 7. Refresh & Polling Policy

- **Baseline ($0, zero cloud):** OS-scheduled polling every **15–30 minutes**:
  - **iOS:** WidgetKit `TimelineProvider` requests reload after `15 minutes` (system budget typically delivers 15–30 min cadence).
  - **Android:** `WorkManager` `PeriodicWorkRequest` with `15 minute` repeat interval (`NetworkType.CONNECTED`, host network only, see §3) plus `appwidget-provider` `updatePeriodMillis="1800000"` (30 min OS fallback).
- **Bandwidth efficiency:** Every poll sends `If-None-Match` with the last `ETag`; unchanged hosts reply `304 Not Modified` with an empty body.
- **Foreground sync:** When the user opens the main Hextrail app, the app may refresh config/cache and trigger `WidgetCenter.shared.reloadAllTimelines()` (iOS) or `HextrailGlanceWidget().updateAll(context)` (Android).
- **Future (Phase 4):** Optional stateless push worker (`{ "wake": true }`) may trigger near-real-time widget reloads without changing the `/api/summary` contract.

---

## 8. Shared Config & Secret Storage Contract

The Expo/React Native companion app writes these keys upon successful pairing and **clears all of them** upon local revoke or sign-out. Android keeps the saved summary across app starts and drops it when the paired host's SPKI fingerprint changes.

### Non-Secret Metadata & Cache Keys (Identical on iOS & Android)

| Key | Type | Description |
| :--- | :--- | :--- |
| `hextrail.widget.tsUrl` | `string` | Tailscale HTTPS base URL (e.g. `https://100.88.12.4:8443`) |
| `hextrail.widget.lanUrl` | `string?` | Optional LAN HTTPS base URL (e.g. `https://mbp.local:8443`) |
| `hextrail.widget.hostName` | `string?` | Cached host display name |
| `hextrail.widget.spkiFp` | `string?` | Expected leaf cert SPKI fingerprint (`sha256:<base64url>`) |
| `hextrail.widget.etag` | `string?` | Last `ETag` returned by `GET /api/summary` |
| `hextrail.widget.lastSummaryJson` | `string?` | Last redacted `SummaryResponse` JSON payload |
| `hextrail.widget.lastFetchedAtMs` | `int64` | Epoch milliseconds of last successful `200` or `304` response |
| `hextrail.widget.offNetwork` | `bool` | Android only. `true` when the last refresh was skipped because the phone was not on the host's network |
| `hextrail.widget.authFailed` | `bool` | `true` after `401`/`403` until main app re-pairs |

### Platform Storage Containers

| Platform | Non-Secret Config / Cache | Secret `widgetToken` Storage |
| :--- | :--- | :--- |
| **iOS** | `UserDefaults(suiteName: "group.dev.hextrail.mobile")` | Shared Keychain (`kSecAttrAccessGroup` = `$(AppIdentifierPrefix)group.dev.hextrail.mobile`, service = `dev.hextrail.mobile.widget`, account = `hextrail.widget.token.v1`, accessibility = `kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly`) |
| **Android** | `SharedPreferences` file `hextrail_widget_prefs` (`MODE_PRIVATE`) | Android Keystore AES-256-GCM encrypted store (`hextrail_widget_secure_prefs`, key alias `hextrail_widget_token_aes_v1`, entry key `hextrail.widget.token.v1`) |

**Security invariant:** `widgetToken` MUST NEVER be written to plain `UserDefaults`, plain `SharedPreferences`, widget timeline logs, or crash reports.

---

## 9. Verification Expectations

- **JS / TypeScript workspace (automated here):**
  - Native Swift/Kotlin widget files live strictly under `apps/mobile/widgets/**` and are outside `apps/mobile/tsconfig.json`'s `include` globs (`App.tsx`, `src/**/*`).
  - Existing mobile typecheck and unit tests (`pnpm --filter @hextrail/mobile typecheck && pnpm --filter @hextrail/mobile test`) must remain 100% green and unaffected without modifying `package.json`.
- **Native builds (manual / native CI follow-up):**
  - Xcode (`swiftc` / WidgetKit Extension target) and Android Gradle (`assembleDebug` with Glance + WorkManager) are not executed in the JS-only workspace; native compilation and simulator/emulator visual checks are verified during native prebuild integration.

---

## 10. Follow-Ups (Native Prebuild & SPKI Pinning)

1. **Expo Prebuild / Config Plugin Wiring:**
   - Generate native projects (`expo prebuild`) or add an Expo config plugin to:
     - Register the iOS `HextrailWidgetExtension` target, App Group (`group.dev.hextrail.mobile`), and Keychain Access Group entitlements.
     - Add Android Jetpack Glance (`androidx.glance:glance-appwidget`) and WorkManager (`androidx.work:work-runtime-ktx`) dependencies, manifest `<receiver>` + `<meta-data>`, and `t3app` deep link `<intent-filter>`.
   - Add a lightweight native module (or Expo Module) so `apps/mobile/src/lib/storage.ts` mirrors `widgetToken` (to Keychain/Keystore) and host URLs/SPKI fingerprint (to App Group `UserDefaults` / `SharedPreferences`) on pair & revoke, and triggers immediate widget reload.
2. **Native SPKI Certificate Pinning:**
   - `agentd start --tls` generates self-signed ECDSA P-256 TLS certificates identified by `sha256:<base64url>` of the leaf certificate's DER `SubjectPublicKeyInfo`.
   - Android scaffold includes `SpkiPinningSocketFactory` verifying `SHA-256(leafCert.publicKey.encoded)` against `hextrail.widget.spkiFp`.
   - iOS `SummaryClient.swift` includes a `URLSessionDelegate` pinning hook (`SpkiPinningSessionDelegate`) computing SHA-256 over the leaf ECDSA P-256 / RSA SPKI DER bytes (using `SecTrustCopyKey` + ASN.1 SPKI prefix) and failing closed on mismatch. Both paths should be verified end-to-end against a live `agentd start --tls` instance once native prebuild is enabled.
3. **Monitor-Only Mobile App Cleanup (Separate Workstream):**
   - Removing any residual Phase 2 interactive prompt/approve/reject/interrupt UI controls from `apps/mobile/src` belongs to the mobile app workstream, not Agent W.
