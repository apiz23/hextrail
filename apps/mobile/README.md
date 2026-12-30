# Hextrail Mobile (`@hextrail/mobile`)

Read-only Expo / React Native phone companion for monitoring local coding agent sessions hosted by `agentd`.

## Monitor-Only Scope

This app is strictly a **view-only monitor** with **no remote control**:

- **Observed:** Read-only usage statistics (`GET /api/stats?days=1|7|30` with Bearer + DPoP), live WebSocket event stream (`replay_batch`, `event`, `ping`, `ack`), derived thread status counts and pinned sort order (`waiting_approval > running > error > idle > interrupted > archived`), unified diffs, connection state (`LAN`, `Tailscale`, `Reconnecting`, `Host Asleep`), and read-only pending host approval indicators (`Waiting for host approval`).
- **Not supported from mobile:** Sending prompts (`send_prompt`), resolving approvals (`resolve_approval`), or interrupting threads (`interrupt_thread`). Approvals and session control are handled directly on the host machine or in T3 Code.

## Pairing

1. Run `agentd pair` on your host machine.
2. In the mobile app, scan the QR code via `expo-camera` or paste the `t3pair://v1` URI manually.
3. The app probes Tailscale and LAN endpoints against the expected TLS SPKI fingerprint (`sha256:...`, enforced natively by [`hextrail-pinned-transport`](modules/hextrail-pinned-transport/README.md); Expo Go lacks this module, so it only reaches hosts with a publicly trusted certificate), generates an Ed25519 device keypair (`dpop+jwt` DPoP), and displays a 4-digit SAS confirmation code.
4. Confirm the pairing on the host (`agentd pair` interactively, or approve with the printed 4-digit SAS). Credentials (`bearerToken`, `widgetToken`, and Ed25519 private key) are stored locally via `expo-secure-store`.

## Screens

The app tracks token usage only. `Stats` and `Settings` share a bottom navigation bar (`BottomNav`); `Pairing` renders full-screen without it.

- **Pairing (`PairingScreen`)**: QR code scanner, manual `t3pair://v1` URI fallback, endpoint probing, and 4-digit SAS confirmation.
- **Stats (`StatsScreen`, default home after boot/pairing)**: Read-only usage monitor querying `GET /api/stats?days=1|7|30` (`Today`, `7d`, `30d`) with Bearer + Ed25519 DPoP. Displays estimated/reported spend, total tokens, cache hit rate, turns, tool calls, cost per turn, errors, token breakdown (input/output/cache read/cache write), provider share bars, daily token chart (`7d`/`30d`) stacked by provider, top models (unpriced models are marked), top tools.
- **Settings (`SettingsScreen`)**: Read-only monitor scope info, connection & TLS SPKI pinning diagnostics, manual WebSocket reconnect, re-pair flow, and local device revoke/key wipe.

## Visual System

The app uses the web dashboard's dark theme in monochrome. Color marks status (green for connected, amber for approvals, red for errors) and, in charts and the 7-day widget, the provider: Claude orange, Codex green, Antigravity violet, OpenCode pink.

- **Tokens:** `src/theme.ts` holds the sRGB values of the `.dark` tokens in `apps/web/src/app/globals.css`. When a web token changes, update both files, plus the palettes in `widgets/`.
- **Type:** Space Grotesk for headings, Inter for the interface, Geist Mono for code and identifiers. The files in `assets/fonts/` ship with the app under the SIL Open Font License, so no font is fetched at runtime.
- **Icons:** `src/components/icon-data.ts` holds the lucide shapes the web app uses, drawn with `react-native-svg`.
- **Shared controls:** cards, buttons, badges, tabs and banners live in `src/components/ui.tsx`. Touch targets are at least 48 dp.

## Development & Test Commands

Run from the repository root (without running `pnpm install` if workspace deps are already installed):

```bash
# Type-check mobile TypeScript sources
pnpm --filter @hextrail/mobile typecheck

# Run unit tests (DPoP, pairing URI/client, probe, stats, storage, WS controller, diff parser)
pnpm --filter @hextrail/mobile test

# Start Expo dev server
pnpm --filter @hextrail/mobile start
```

## Phase 3 Native Widgets (Monitor-Only)

Home screen widgets (iOS WidgetKit / Android Jetpack Glance) remain strictly **read-only** with **no remote control**. They authenticate with the scoped `status:read` `widgetToken` against `GET /api/summary` (`ETag` / `304 Not Modified`, `< 1.5 KB` redacted payload with no code, paths, or raw commands) and deep-link into the app via `t3app://thread/<id>`.

- **Automatic config sync:** `App.tsx` wires `src/lib/widget-bridge.ts` to the local native `HextrailWidgetBridge` module so paired host URLs, SPKI fingerprint, and `widgetToken` sync automatically on boot/pair, reload on refresh/reconnect, and wipe cleanly on local or host-initiated revoke (safely no-oping when native modules are absent in tests/web/dev).
- **Same network only (Android):** widgets send a request only on the host's own Wi-Fi or Ethernet network. Elsewhere they show the summary saved on the phone, with its age. Backups are off (`allowBackup: false`), so saved data stays on the device.
- **Widget taps:** `src/lib/app-link.ts` maps `t3app://stats` to Stats and ignores every other link.
- **Prebuild & config plugin (`./plugins/withHextrailWidgets`):** Run `npx expo prebuild` to generate native projects with the widget plugin applied:
  - **Android:** The config plugin automatically registers one receiver per widget in `ANDROID_WIDGETS` (usage, spend today, tokens over 7 days) in `AndroidManifest.xml`, adds Glance & WorkManager Gradle dependencies, enables the Kotlin Compose compiler plugin that Glance `@Composable` code needs, sets widget string metadata, and copies `widgets/android` Kotlin sources and `res/xml/hextrail_widget_info.xml` into `android/app/`.
  - **iOS:** The config plugin configures App Group (`group.dev.hextrail.mobile`) and Keychain Sharing entitlements, `Info.plist` (`HextrailWidgetKeychainAccessGroup` and `t3app` URL scheme), and copies `widgets/ios/HextrailWidget/*.swift` into `ios/HextrailWidget/`. As a manual Xcode step after `expo prebuild`, add the `HextrailWidgetExtension` WidgetKit target, attach those Swift files, and enable the same App Group & Keychain Sharing capabilities on the extension target (see `apps/mobile/widgets/ios/HextrailWidget/README.md`).
