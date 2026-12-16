# iOS WidgetKit Extension (`HextrailWidget`)

Native Swift / WidgetKit source scaffold for Hextrail's **monitor-only** home screen widgets (Small `2x2` and Medium `4x2`).

## Files

- `WidgetState.swift` — Codable `/api/summary` models, `SUMMARY_STATUS_ORDER` sorting, freshness (`<2m` fresh, `2-15m` stale/paused, `>=15m` or offline `HOST ASLEEP`), priority hero helper, `t3app://thread/<id>` deep link builders, App Group `UserDefaults` + Keychain readers.
- `SummaryClient.swift` — HTTPS `GET /api/summary` client using the scoped `status:read` Bearer token, `ETag` / `If-None-Match` (`304 Not Modified`), LAN -> Tailscale dual-endpoint fallback, payload size cap, fail-closed `401`/`403` handling, and `SpkiPinningSessionDelegate`.
- `HextrailWidget.swift` — `TimelineProvider` (scheduling `+2m` stale and `+15m` asleep local degradation entries + `15m` reload policy) and SwiftUI Small + Medium widget layouts.
- `Info.plist.snippet` — `NSExtension`, `CFBundleURLTypes` (`t3app`), and App Group / Keychain Access Group entitlement snippets.

## Xcode / Expo Prebuild Integration Steps

1. **Generate native project** (separate prebuild follow-up):
   - Run `npx expo prebuild --platform ios` (or configure an Expo config plugin).
2. **Add Widget Extension target:**
   - In Xcode, `File -> New -> Target -> Widget Extension` named `HextrailWidgetExtension` (bundle ID `dev.hextrail.mobile.widget`, minimum deployment target iOS 16.0+, recommended iOS 17.0+).
   - Replace the template Swift files with `WidgetState.swift`, `SummaryClient.swift`, and `HextrailWidget.swift`.
   - Merge `Info.plist.snippet` into the extension `Info.plist` and verify `t3app` scheme in the main app `Info.plist`.
3. **Configure App Group & Keychain Access Group (BOTH main app and widget extension):**
   - Signing & Capabilities -> `+ Capability` -> **App Groups** -> enable `group.dev.hextrail.mobile`.
   - Signing & Capabilities -> `+ Capability` -> **Keychain Sharing** -> add `group.dev.hextrail.mobile`.
   - Pass `accessGroup: "$(AppIdentifierPrefix)group.dev.hextrail.mobile"` (resolved via `Bundle` entitlement or Team ID prefix) when initializing `WidgetKeychainStore` in production builds.
4. **Mirror paired config from the main app:**
   - On pair success: write `hextrail.widget.tsUrl`, `hextrail.widget.lanUrl`, `hextrail.widget.hostName`, `hextrail.widget.spkiFp`, and `hextrail.widget.authFailed = false` into `UserDefaults(suiteName: "group.dev.hextrail.mobile")`.
   - Store `widgetToken` ONLY in the shared Keychain (`service: "dev.hextrail.mobile.widget"`, `account: "hextrail.widget.token.v1"`, accessibility `kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly`). Never write `widgetToken` to `UserDefaults`.
   - Call `WidgetCenter.shared.reloadAllTimelines()` after pair, revoke, or foreground refresh.
   - On local revoke or sign-out: delete the Keychain token and clear all `hextrail.widget.*` keys in `UserDefaults`.
5. **Verify deep links & SPKI pinning:**
   - Confirm `t3app://thread/<id>`, `t3app://threads`, and `t3app://pair` route inside the Expo/RN app.
   - Test `SummaryClient` against a live `agentd start --tls` host using the QR-paired `spkiFp` (`sha256:<64 lowercase hex>`).

## Refresh & Lock-Screen Rules

- Baseline polling is OS-scheduled every **15–30 minutes** (`TimelineReloadPolicy.after(now + 15m)`), sending `If-None-Match` so unchanged hosts return `304 Not Modified`.
- Local timeline transitions automatically switch to muted/paused (`Last seen Xm ago`) at 2 minutes and `HOST ASLEEP` at 15 minutes.
- Zero code snippets, file paths, or raw shell commands are ever displayed on the widget or lock screen.
