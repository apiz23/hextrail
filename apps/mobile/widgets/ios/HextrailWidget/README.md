# iOS WidgetKit Extension (`HextrailWidget`)

Native Swift / WidgetKit source scaffold for Hextrail's **monitor-only** home screen widgets (Small `2x2` and Medium `4x2`).

## Files

- `WidgetState.swift` — Codable `/api/summary` models (including optional aggregate `SummaryStats` for today's tokens/cost/cache/activity totals), `SUMMARY_STATUS_ORDER` sorting, freshness (`<2m` fresh, `2-15m` stale/paused, `>=15m` or offline `HOST ASLEEP`), priority hero helper, compact stats formatters (`formatCompactTokens`, `formatUsd`, `formatPercent`), `t3app://thread/<id>` deep link builders, App Group `UserDefaults` + shared Keychain readers (`HextrailWidgetKeychainAccessGroup`).
- `SummaryClient.swift` — HTTPS `GET /api/summary` client using the scoped `status:read` Bearer token, `ETag` / `If-None-Match` (`304 Not Modified`), LAN -> Tailscale dual-endpoint fallback, payload size cap, fail-closed `401`/`403` handling, and `SpkiPinningSessionDelegate`.
- `HextrailWidget.swift` — `TimelineProvider` (scheduling `+2m` stale and `+15m` asleep local degradation entries + `15m` reload policy) and SwiftUI Small (`2x2`: priority hero + compact `Today $X · Y tok` footer) and Medium (`4x2`: `Today $X · Y tok · Z% cache` stats strip above up to 3 thread rows) widget layouts.
- `Info.plist.snippet` — `NSExtension`, `CFBundleURLTypes` (`t3app`), `HextrailWidgetKeychainAccessGroup`, `NSSupportsLiveActivities`, and App Group / Keychain Access Group entitlement snippets.

## Xcode / Expo Prebuild Integration Steps

1. **Prebuild with the Expo config plugin + local bridge module:**
   - Run `npx expo prebuild --platform ios`.
   - The Expo config plugin automatically configures the main app entitlements (`com.apple.security.application-groups` = `group.dev.hextrail.mobile` and `keychain-access-groups` = `$(AppIdentifierPrefix)group.dev.hextrail.mobile`), writes `HextrailWidgetKeychainAccessGroup` (`$(AppIdentifierPrefix)group.dev.hextrail.mobile`) and `NSSupportsLiveActivities = true` into the main app `Info.plist`, and copies the Swift widget scaffolds to `ios/HextrailWidget/` and `ios/HextrailLiveActivity/`.
   - The local Expo module (`apps/mobile/modules/hextrail-widget-bridge`, `HextrailWidgetBridge`) is autolinked and automatically syncs paired config, Keychain `widgetToken`, revocation clears, and `WidgetCenter.shared.reloadAllTimelines()` on pair/revoke/refresh.
2. **Add the Widget Extension target in Xcode:**
   - In Xcode, `File -> New -> Target -> Widget Extension` named `HextrailWidgetExtension` (bundle ID `dev.hextrail.mobile.widget`, minimum deployment target iOS 16.4+).
   - Attach `WidgetState.swift`, `SummaryClient.swift`, and `HextrailWidget.swift` from `ios/HextrailWidget/` to the `HextrailWidgetExtension` target.
   - Ensure the extension `Info.plist` includes `NSExtension` (`com.apple.widgetkit-extension`) and `HextrailWidgetKeychainAccessGroup` set to `$(AppIdentifierPrefix)group.dev.hextrail.mobile` (matching the build setting / main app `Info.plist` per `Info.plist.snippet`) so `WidgetSharedStore()` resolves the shared Keychain access group.
3. **Configure App Group & Keychain Access Group on `HextrailWidgetExtension`:**
   - Signing & Capabilities -> `+ Capability` -> **App Groups** -> enable `group.dev.hextrail.mobile`.
   - Signing & Capabilities -> `+ Capability` -> **Keychain Sharing** -> add `group.dev.hextrail.mobile` (which expands to `$(AppIdentifierPrefix)group.dev.hextrail.mobile`).
   - Verify the main app target has matching entitlements and `t3app` URL scheme (`CFBundleURLTypes`).
4. **Shared storage keys (managed automatically by `HextrailWidgetBridge`):**
   - Non-secret metadata in `UserDefaults(suiteName: "group.dev.hextrail.mobile")`: `hextrail.widget.tsUrl`, `hextrail.widget.lanUrl`, `hextrail.widget.hostName`, `hextrail.widget.spkiFp`, `hextrail.widget.authFailed`.
   - Secret `widgetToken` ONLY in shared Keychain (`service: "dev.hextrail.mobile.widget"`, `account: "hextrail.widget.token.v1"`, `kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly`, `kSecAttrAccessGroup` from `HextrailWidgetKeychainAccessGroup`). Never write `widgetToken` to `UserDefaults`.
   - On revoke or sign-out: `clearWidgetConfig()` deletes the Keychain token and removes all `hextrail.widget.*` keys in `UserDefaults`, then `reloadWidgets()` calls `WidgetCenter.shared.reloadAllTimelines()`.
5. **Verify deep links & SPKI pinning:**
   - Confirm `t3app://thread/<id>`, `t3app://threads`, and `t3app://pair` route inside the Expo/RN app.
   - Test `SummaryClient` against a live `agentd start --tls` host using the QR-paired `spkiFp` (`sha256:<64 lowercase hex>`).

## Refresh & Lock-Screen Rules

- Baseline polling is OS-scheduled every **15–30 minutes** (`TimelineReloadPolicy.after(now + 15m)`), sending `If-None-Match` so unchanged hosts return `304 Not Modified`. The daemon preserves its `< 1536` byte `/api/summary` cap (`2048`-byte client defensive cap).
- Local timeline transitions automatically switch to muted/paused (`Last seen Xm ago`) at 2 minutes and `HOST ASLEEP` at 15 minutes (hiding stats when asleep or unconfigured/`PAIR REQUIRED`).
- Today stats (`SummaryStats`) are optional numeric aggregates only; zero raw prompts, code snippets, file paths, or raw shell commands are ever displayed on the widget or lock screen.

## Live Activity Sharing (`HextrailLiveActivity`)

- `HextrailLiveActivity` (`apps/mobile/widgets/ios/HextrailLiveActivity/`) is designed to share `HextrailWidgetExtension` cleanly (`HextrailLiveActivityWidget` omits `@main`).
- To enable Live Activities in the shared extension target, add `LiveActivityState.swift` and `HextrailLiveActivityWidget.swift` to `HextrailWidgetExtension`, add `HextrailLiveActivityAttributes.swift` to **both** the main app target and `HextrailWidgetExtension`, and add `HextrailLiveActivityWidget()` inside `HextrailWidgetBundle` in `HextrailWidget.swift`. See [../HextrailLiveActivity/README.md](../HextrailLiveActivity/README.md) for details.
