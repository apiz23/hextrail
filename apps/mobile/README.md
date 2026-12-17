# Hextrail Mobile (`@hextrail/mobile`)

Read-only Expo / React Native phone companion for monitoring local coding agent sessions hosted by `agentd`.

## Monitor-Only Scope

This app is strictly a **view-only monitor** with **no remote control**:

- **Observed:** Read-only usage statistics (`GET /api/stats?days=1|7|30` with Bearer + DPoP), live WebSocket event stream (`replay_batch`, `event`, `ping`, `ack`), derived thread status counts and pinned sort order (`waiting_approval > running > error > idle > interrupted > archived`), unified diffs, connection state (`LAN`, `Tailscale`, `Reconnecting`, `Host Asleep`), and read-only pending host approval indicators (`Waiting for host approval`).
- **Not supported from mobile:** Sending prompts (`send_prompt`), resolving approvals (`resolve_approval`), or interrupting threads (`interrupt_thread`). Approvals and session control are handled directly on the host machine or in T3 Code.

## Pairing

1. Run `agentd pair` on your host machine.
2. In the mobile app, scan the QR code via `expo-camera` or paste the `t3pair://v1` URI manually.
3. The app probes Tailscale and LAN endpoints against the expected TLS SPKI fingerprint (`sha256:...`), generates an Ed25519 device keypair (`dpop+jwt` DPoP), and displays a 4-digit SAS confirmation code.
4. Confirm the pairing on the host (`agentd pair` interactively, or approve with the printed 4-digit SAS). Credentials (`bearerToken`, `widgetToken`, and Ed25519 private key) are stored locally via `expo-secure-store`.

## Screens

Top-level monitor views (`Stats`, `Threads`, `Settings`) share a persistent bottom navigation bar (`BottomNav`) with a live waiting-approval badge on `Threads`. `Pairing` and `ThreadDetail` render full-screen without the bottom tab bar.

- **Pairing (`PairingScreen`)**: QR code scanner, manual `t3pair://v1` URI fallback, endpoint probing, and 4-digit SAS confirmation.
- **Stats (`StatsScreen`, default home after boot/pairing)**: Read-only usage monitor querying `GET /api/stats?days=1|7|30` (`Today`, `7d`, `30d`) with Bearer + Ed25519 DPoP. Displays estimated/reported spend, total tokens, cache hit rate, turns, token/activity breakdown (input/output/cache read/cache write, tool calls, approvals, errors), provider share bars, daily token mini-chart (`7d`/`30d`), top models (with unpriced model badges/note), top tools, and an embedded live thread/approval strip linking to `Threads`.
- **Threads (`ThreadsScreen`)**: Live read-only thread list with status counts (`Approval`, `Running`, `Error`, `Idle`), connection pill, pull-to-refresh, and pending host approval counts.
- **Thread Detail (`ThreadDetailScreen`)**: Read-only `Stream` | `Diff (N files)` segmented viewer, parsed unified diff cards, and a view-only `Waiting for host approval` indicator when approvals are pending on the host.
- **Settings (`SettingsScreen`)**: Read-only monitor scope info, connection & TLS SPKI pinning diagnostics, manual WebSocket reconnect, re-pair flow, and local device revoke/key wipe.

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
- **Prebuild & config plugin (`./plugins/withHextrailWidgets`):** Run `npx expo prebuild` to generate native projects with the widget plugin applied:
  - **Android:** The config plugin automatically registers `dev.hextrail.mobile.widget.HextrailWidgetReceiver` in `AndroidManifest.xml`, adds Glance & WorkManager Gradle dependencies, sets widget string metadata, and copies `widgets/android` Kotlin sources and `res/xml/hextrail_widget_info.xml` into `android/app/`.
  - **iOS:** The config plugin configures App Group (`group.dev.hextrail.mobile`) and Keychain Sharing entitlements, `Info.plist` (`HextrailWidgetKeychainAccessGroup` and `t3app` URL scheme), and copies `widgets/ios/HextrailWidget/*.swift` into `ios/HextrailWidget/`. As a manual Xcode step after `expo prebuild`, add the `HextrailWidgetExtension` WidgetKit target, attach those Swift files, and enable the same App Group & Keychain Sharing capabilities on the extension target (see `apps/mobile/widgets/ios/HextrailWidget/README.md`).
