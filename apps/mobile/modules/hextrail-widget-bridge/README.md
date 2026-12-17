# `hextrail-widget-bridge` (Local Expo Module)

Local Expo Modules API bridge (`HextrailWidgetBridge`) synchronizing paired Hextrail host configuration and the scoped `status:read` `widgetToken` between the React Native app and native home screen widgets.

## Native Module Contract

Resolved in JS via `requireNativeModule('HextrailWidgetBridge')` from `'expo'`:

- `syncWidgetConfig(tsUrl: string, lanUrl: string | null, hostName: string, spkiFp: string, widgetToken: string): Promise<void>`
  - Validates `https://` URLs (`tsUrl`, and `lanUrl` if non-null), non-empty `hostName`, `spkiFp` (canonical `sha256:<base64url>`), and non-empty `widgetToken` (fails closed on invalid input; never logs `widgetToken`).
  - Writes non-secret metadata (`hextrail.widget.tsUrl`, `hextrail.widget.lanUrl`, `hextrail.widget.hostName`, `hextrail.widget.spkiFp`, `hextrail.widget.authFailed = false`) and clears cached summary keys (`hextrail.widget.lastSummaryJson`, `hextrail.widget.etag`, `hextrail.widget.lastFetchedAtMs`).
  - Writes `widgetToken` only to secure native storage (iOS shared Keychain or Android Keystore AES-256-GCM encrypted preferences).
- `clearWidgetConfig(): Promise<void>`
  - Removes all `hextrail.widget.*` metadata/cache keys and deletes the stored `widgetToken`.
- `reloadWidgets(): Promise<void>`
  - iOS: calls `WidgetCenter.shared.reloadAllTimelines()`.
  - Android: broadcasts `AppWidgetManager.ACTION_APPWIDGET_UPDATE` to `dev.hextrail.mobile.widget.HextrailWidgetReceiver` with all active widget IDs.

## Storage & Entitlement Alignment

- **iOS:**
  - App Group `UserDefaults(suiteName: "group.dev.hextrail.mobile")`.
  - Keychain item (`service: "dev.hextrail.mobile.widget"`, `account: "hextrail.widget.token.v1"`, `kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly`).
  - Reads optional `HextrailWidgetKeychainAccessGroup` from `Bundle.main` `Info.plist` (ignoring empty or unresolved `$(...)` values) so the app and `HextrailWidgetExtension` share the same Keychain access group (`$(AppIdentifierPrefix)group.dev.hextrail.mobile`).
- **Android:**
  - Metadata `SharedPreferences`: `"hextrail_widget_prefs"`.
  - Encrypted token `SharedPreferences`: `"hextrail_widget_secure_prefs"` key `"hextrail.widget.token.v1"`, encrypted using Android Keystore AES-256-GCM alias `"hextrail_widget_token_aes_v1"` (`AES/GCM/NoPadding`, `12`-byte IV prefix + ciphertext, `Base64.NO_WRAP`), matching `KeystoreWidgetTokenStore` in `apps/mobile/widgets/android/`.

## Verification

- Swift syntax check:
  ```bash
  swiftc -parse apps/mobile/modules/hextrail-widget-bridge/ios/HextrailWidgetBridgeModule.swift
  ```
- End-to-end native compilation requires `expo prebuild --platform ios` / `expo prebuild --platform android` with Xcode / Android SDK.
