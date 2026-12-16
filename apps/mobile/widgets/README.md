# Hextrail Home Screen Widgets (Phase 3)

Native **monitor-only** home screen widget source scaffolds for iOS (WidgetKit / SwiftUI) and Android (Jetpack Glance / Kotlin), paired with the autolinked local Expo bridge module [`apps/mobile/modules/hextrail-widget-bridge`](../modules/hextrail-widget-bridge/README.md).

For the full pinned Phase 3 specification, see [docs/agent-monitor-phase3-contract.md](../../../docs/agent-monitor-phase3-contract.md).

## Monitor-Only Guardrails

- **Read-only surface:** Widgets display host online state, status counts, and redacted thread summaries (`title`, `repo` basename, `branch`, `status`). No prompt sending, tool approvals/rejections, or thread interrupts exist on the phone or widget.
- **Lock-screen safe:** Zero code snippets, filesystem paths, or raw shell commands appear in `/api/summary` or on widget views.
- **Scoped auth & fail closed:** Uses only the `status:read` `widgetToken` issued during pairing (`Authorization: Bearer <widgetToken>`). Missing token or HTTP `401`/`403` clears cached summary items and renders `PAIR REQUIRED`.

## Directory Layout

```text
apps/mobile/
├─ modules/
│  └─ hextrail-widget-bridge/                 # Local Expo module (`HextrailWidgetBridge`) for auto sync/clear/reload
└─ widgets/
   ├─ README.md                               # This overview & shared contract summary
   ├─ ios/
   │  └─ HextrailWidget/
   │     ├─ HextrailWidget.swift              # WidgetKit TimelineProvider + Small (2x2) & Medium (4x2) views
   │     ├─ SummaryClient.swift               # GET /api/summary, ETag/304, LAN->TS fallback, SPKI pinning hook
   │     ├─ WidgetState.swift                 # DTOs, status sort, freshness/hero helpers, deep links, App Group/Keychain store
   │     ├─ Info.plist.snippet                # NSExtension, t3app URL scheme, HextrailWidgetKeychainAccessGroup, entitlements
   │     └─ README.md                         # Xcode / Expo prebuild integration steps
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
- **Expo config plugin:** Configures iOS App Group / Keychain entitlements, writes `HextrailWidgetKeychainAccessGroup` (`$(AppIdentifierPrefix)group.dev.hextrail.mobile`), copies iOS Swift files to `ios/HextrailWidget/`, and wires Android widget sources, XML resources, manifest receiver, and Glance/WorkManager dependencies during `expo prebuild`. On iOS, an operator still adds the `HextrailWidgetExtension` target in Xcode and confirms `HextrailWidgetKeychainAccessGroup` in its `Info.plist`.

## Shared Payload & Behavior Contract

### `GET /api/summary`
- **Auth:** `Authorization: Bearer <widgetToken>` (`status:read`, bearer-only, no `Origin` header).
- **Caching:** `ETag` + `If-None-Match` -> `304 Not Modified` (updates `lastFetchedAtMs` without re-sending JSON).
- **Size:** Daemon enforces `< 1536` bytes (`MAX_SUMMARY_BYTES`); clients enforce a `2048`-byte defensive cap.
- **Sort order:** `waiting_approval` > `running` > `error` > `idle` > `interrupted` > `archived`, tie-break `updatedAt` desc.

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
    apps/mobile/widgets/ios/HextrailWidget/HextrailWidget.swift
  ```
- **Native builds (prebuild follow-up):**
  - Full Xcode build (`HextrailWidgetExtension`) requires `expo prebuild --platform ios` + adding the extension target in Xcode.
  - Full Kotlin/Glance build requires Android SDK/Gradle after `expo prebuild --platform android`.
  - End-to-end SPKI certificate pinning (`agentd start --tls` self-signed ECDSA P-256 leaf SPKI verification) should be verified during native prebuild integration.
