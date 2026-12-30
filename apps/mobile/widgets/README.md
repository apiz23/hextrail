# Hextrail Home Screen Widgets & Live Activities

Native **monitor-only** home screen widget source scaffolds for iOS (WidgetKit / SwiftUI), iOS Live Activities (ActivityKit / Dynamic Island), and Android (Jetpack Glance / Kotlin), paired with the autolinked local Expo bridge module [`apps/mobile/modules/hextrail-widget-bridge`](../modules/hextrail-widget-bridge/README.md).

For the full pinned Phase 3 specification, see [docs/agent-monitor-phase3-contract.md](../../../docs/agent-monitor-phase3-contract.md), and for the read-only stats contract, see [docs/agent-monitor-stats-contract.md](../../../docs/agent-monitor-stats-contract.md).

## Monitor-Only Guardrails

- **Read-only surface:** Home screen widgets display host online state, status counts, optional aggregate today usage totals (`stats`), and redacted thread summaries (`title`, `repo` basename, `branch`, `status`). Live Activities are even stricter and display **only** sanitized `hostName`, `hostOnline` / freshness state, and aggregate status counts. No prompt sending, tool approvals/rejections, or thread interrupts exist on the phone, widget, or Live Activity.
- **Lock-screen safe:** Zero raw prompts, code snippets, filesystem paths, or raw shell commands appear in `/api/summary`, on widget views, or in `HextrailLiveActivityAttributes`. The optional `stats` object carries numeric aggregates only (no provider/model/tool breakdowns). Live Activities additionally omit thread titles, repo/branch names, raw prompts, and auth tokens.
- **Scoped auth & fail closed:** Uses only the `status:read` `widgetToken` issued during pairing (`Authorization: Bearer <widgetToken>`). Missing token or HTTP `401`/`403` clears cached summary items (including cached `stats`) and renders `PAIR REQUIRED` (and ends any active Live Activity on revoke/sign-out).

## Directory Layout

```text
apps/mobile/
├─ modules/
│  └─ hextrail-widget-bridge/                 # Local Expo module (`HextrailWidgetBridge`) for auto sync/clear/reload
└─ widgets/
   ├─ README.md                               # This overview & shared contract summary
   ├─ ios/
   │  ├─ HextrailWidget/
   │  │  ├─ HextrailWidget.swift              # WidgetKit TimelineProvider + Small (2x2) & Medium (4x2) views
   │  │  ├─ SummaryClient.swift               # GET /api/summary, ETag/304, LAN->TS fallback, SPKI pinning hook
   │  │  ├─ WidgetState.swift                 # DTOs, status sort, freshness/hero helpers, deep links, App Group/Keychain store
   │  │  ├─ Info.plist.snippet                # NSExtension, t3app URL scheme, HextrailWidgetKeychainAccessGroup, NSSupportsLiveActivities, entitlements
   │  │  └─ README.md                         # Xcode / Expo prebuild integration steps
   │  └─ HextrailLiveActivity/
   │     ├─ HextrailLiveActivityAttributes.swift # ActivityAttributes + aggregate-only ContentState (lock-screen safe)
   │     ├─ LiveActivityState.swift           # Freshness (<2m/2-15m/>=15m), priority hero, compact Dynamic Island badges & deep links
   │     ├─ HextrailLiveActivityWidget.swift  # ActivityConfiguration Lock Screen + Dynamic Island views (no @main)
   │     ├─ Info.plist.snippet                # NSSupportsLiveActivities + extension target settings notes
   │     └─ README.md                         # ActivityKit integration, WidgetBundle sharing, native bridge state mapping
   └─ android/
      ├─ README.md                            # Expo prebuild / Gradle, AndroidManifest, WorkManager & Keystore integration
      ├─ res/xml/hextrail_widget_info.xml     # AppWidgetProviderInfo (2x2 -> 4x2 horizontal resize)
      └─ src/main/java/dev/hextrail/mobile/widget/
         ├─ HextrailGlanceWidget.kt           # Jetpack Glance Small (2x2) & Medium (4x2) composables
         ├─ HextrailWidgetReceiver.kt         # GlanceAppWidgetReceiver + WorkManager lifecycle
         ├─ HextrailWidgetRefreshWorker.kt    # 15-min periodic WorkManager summary refresh
         ├─ SummaryRepository.kt              # GET /api/summary, ETag/304, SPKI pinning, Keystore AES-GCM token store
         └─ WidgetState.kt                    # DTOs, status sort, freshness/hero helpers, deep links
```

## Automatic Sync & Prebuild Wiring

- **Native bridge (`HextrailWidgetBridge`):** Automatically mirrors paired credentials (`tsUrl`, optional `lanUrl`, `hostName`, `spkiFp`, and encrypted/Keychain `widgetToken`) on pair/refresh, clears all `hextrail.widget.*` entries and tokens on revoke, and triggers widget timeline/AppWidget reloads.
- **Expo config plugin:** Configures iOS App Group / Keychain entitlements, writes `HextrailWidgetKeychainAccessGroup` (`$(AppIdentifierPrefix)group.dev.hextrail.mobile`) and `NSSupportsLiveActivities = true` into the main app `Info.plist`, copies iOS Swift files to `ios/HextrailWidget/` and `ios/HextrailLiveActivity/`, and wires Android widget sources, XML resources, manifest receiver, and Glance/WorkManager dependencies during `expo prebuild`. On iOS, an operator still adds the `HextrailWidgetExtension` target in Xcode, confirms `HextrailWidgetKeychainAccessGroup` in its `Info.plist`, and adds `HextrailLiveActivityWidget()` to `HextrailWidgetBundle` (or creates a dedicated `HextrailLiveActivityExtension` target). See [HextrailLiveActivity/README.md](./ios/HextrailLiveActivity/README.md).

## Shared Payload & Behavior Contract

### `GET /api/summary`
- **Auth:** `Authorization: Bearer <widgetToken>` (`status:read`, bearer-only, no `Origin` header).
- **Caching:** `ETag` + `If-None-Match` -> `304 Not Modified` (updates `lastFetchedAtMs` without re-sending JSON). The ETag hash includes `host`, `counts`, `items`, and `stats` so token/cost updates invalidate cached widgets.
- **Size:** Daemon enforces `< 1536` bytes (`MAX_SUMMARY_BYTES`, trimming `items` from the end first while keeping compact `stats`); clients enforce a `2048`-byte defensive cap.
- **Sort order:** `waiting_approval` > `running` > `error` > `idle` > `interrupted` > `archived`, tie-break `updatedAt` desc.
- **Optional `stats` (`StatsTotals`, rolling 24h "today" aggregates):**
  - Additive and optional for backward compatibility (when omitted or `null`, widgets fall back cleanly to the status-only layout).
  - Numeric aggregate fields only: `inputTokens`, `outputTokens`, `cacheReadTokens`, `cacheWriteTokens`, `totalTokens`, `cacheHitRate` (`0..1`), `turns`, `reportedCostUsd`, `estimatedCostUsd`, `totalCostUsd`, `toolCalls`, `approvalRequests`, `errors`.
  - **Privacy semantics:** Aggregates only — never includes raw prompts, code snippets, file paths, raw commands, or per-provider/model/tool breakdowns.
  - **Widget display:** Small (`2x2`) renders a compact stats footer (`Today $0.42 · 1.2M tok`) above the freshness timestamp; Medium (`4x2`) renders a stats strip (`Today $0.42 · 1.2M tok · 68% cache`) above up to 3 thread rows. Both mute on `Stale` (`2–15 min`) and hide on `HOST ASLEEP` and fail-closed `PAIR REQUIRED`.

### Priority Hero (Small 2x2) & Freshness Rules

| Freshness | Condition | Hero / Visual Behavior | Footer |
| :--- | :--- | :--- | :--- |
| **Normal** | `< 2 min` & `host.online == true` | `N NEEDS APPROVAL` / `N RUNNING` / `N ERROR(S)` / `ALL IDLE` | `Just now` / `1m ago` |
| **Stale** | `2–15 min` & `host.online == true` | Muted tint, running indicator frozen to pause (`⏸` / `pause.fill`) | `Last seen Xm ago` |
| **Host Asleep** | `>= 15 min` OR connection refused OR `host.online == false` | `HOST ASLEEP`, running animations cleared | `Last seen Xm ago` / `Last seen Xh ago` / `Offline` |
| **Unconfigured** | Missing token/URL or `401`/`403` | `PAIR REQUIRED`, cached items cleared (fail closed) | `Open Hextrail to pair` |

### Shared Config Keys (iOS App Group & Android SharedPreferences)

Non-secret metadata & cache keys (`group.dev.hextrail.mobile` on iOS; `hextrail_widget_prefs` on Android):
- `hextrail.widget.tsUrl`
- `hextrail.widget.lanUrl`
- `hextrail.widget.hostName`
- `hextrail.widget.spkiFp`
- `hextrail.widget.etag`
- `hextrail.widget.lastSummaryJson`
- `hextrail.widget.lastFetchedAtMs`
- `hextrail.widget.authFailed`

Secret `widgetToken` (NEVER stored in plain `UserDefaults` or plain `SharedPreferences`):
- **iOS:** Shared Keychain (`service: dev.hextrail.mobile.widget`, `account: hextrail.widget.token.v1`, `kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly`, optional `kSecAttrAccessGroup` resolved from `HextrailWidgetKeychainAccessGroup`).
- **Android:** Android Keystore AES-256-GCM encrypted store (`hextrail_widget_secure_prefs`, key `hextrail.widget.token.v1`, Keystore alias `hextrail_widget_token_aes_v1`).

### Deep Links (`t3app://`)
- Row / top-thread tap: `t3app://thread/<urlEncodedThreadId>`
- Empty / fallback tap: `t3app://threads`
- Unconfigured / auth failed tap: `t3app://pair`

## Verification Notes

- **JS / TypeScript CI (runnable in this workspace):**
  - `apps/mobile/tsconfig.json` includes only `App.tsx` and `src/**/*`, so native Swift/Kotlin files do not affect JS bundling, typechecking, or Vitest suites.
  - Verify with:
    ```bash
    pnpm --filter @hextrail/mobile typecheck
    pnpm --filter @hextrail/mobile test
    ```
- **Swift syntax check (runnable on macOS):**
  ```bash
  swiftc -parse apps/mobile/modules/hextrail-widget-bridge/ios/HextrailWidgetBridgeModule.swift \
    apps/mobile/widgets/ios/HextrailWidget/WidgetState.swift \
    apps/mobile/widgets/ios/HextrailWidget/SummaryClient.swift \
    apps/mobile/widgets/ios/HextrailWidget/HextrailWidget.swift \
    apps/mobile/widgets/ios/HextrailLiveActivity/HextrailLiveActivityAttributes.swift \
    apps/mobile/widgets/ios/HextrailLiveActivity/LiveActivityState.swift \
    apps/mobile/widgets/ios/HextrailLiveActivity/HextrailLiveActivityWidget.swift
  ```
- **Native builds (prebuild follow-up):**
  - Full Xcode build (`HextrailWidgetExtension` + `HextrailLiveActivity`) requires `expo prebuild --platform ios` + adding the extension target (and `HextrailLiveActivityWidget()` in `HextrailWidgetBundle`, plus `HextrailLiveActivityAttributes.swift` in both app and extension targets) in Xcode.
  - Full Kotlin/Glance build requires Android SDK/Gradle after `expo prebuild --platform android`.
  - End-to-end SPKI certificate pinning (`agentd start --tls` self-signed ECDSA P-256 leaf SPKI verification) should be verified during native prebuild integration.
