# Hextrail Mobile (`@hextrail/mobile`)

Read-only Expo / React Native phone companion for monitoring local coding agent sessions hosted by `agentd`.

## Monitor-Only Scope

This app is strictly a **view-only monitor** with **no remote control**:

- **Observed:** Live WebSocket event stream (`replay_batch`, `event`, `ping`, `ack`), derived thread status counts and pinned sort order (`waiting_approval > running > error > idle > interrupted > archived`), unified diffs, connection state (`LAN`, `Tailscale`, `Reconnecting`, `Host Asleep`), and read-only pending host approval indicators (`Waiting for host approval`).
- **Not supported from mobile:** Sending prompts (`send_prompt`), resolving approvals (`resolve_approval`), or interrupting threads (`interrupt_thread`). Approvals and session control are handled directly on the host machine or in T3 Code.

## Pairing

1. Run `agentd pair` on your host machine.
2. In the mobile app, scan the QR code via `expo-camera` or paste the `t3pair://v1` URI manually.
3. The app probes Tailscale and LAN endpoints against the expected TLS SPKI fingerprint (`sha256:...`), generates an ECDSA P-256 device keypair (`DPoP`), and displays a 4-digit SAS confirmation code.
4. Confirm the pairing on the host (`agentd pair approve <pairingId>`). Credentials (`bearerToken`, `widgetToken`, and P-256 private key) are stored locally via `expo-secure-store`.

## Screens

- **Pairing (`PairingScreen`)**: QR code scanner, manual `t3pair://v1` URI fallback, endpoint probing, and 4-digit SAS confirmation.
- **Threads (`ThreadsScreen`)**: Live read-only thread list with status counts (`Approval`, `Running`, `Error`, `Idle`), connection pill, pull-to-refresh, and pending host approval counts.
- **Thread Detail (`ThreadDetailScreen`)**: Read-only `Stream` | `Diff (N files)` segmented viewer, parsed unified diff cards, and a view-only `Waiting for host approval` indicator when approvals are pending on the host.
- **Settings (`SettingsScreen`)**: Read-only monitor scope info, connection & TLS SPKI pinning diagnostics, manual WebSocket reconnect, re-pair flow, and local device revoke/key wipe.

## Development & Test Commands

Run from the repository root (without running `pnpm install` if workspace deps are already installed):

```bash
# Type-check mobile TypeScript sources
pnpm --filter @hextrail/mobile typecheck

# Run unit tests (DPoP, pairing URI/client, probe, storage, WS controller, diff parser)
pnpm --filter @hextrail/mobile test

# Start Expo dev server
pnpm --filter @hextrail/mobile start
```

## Phase 3 Widget Directions

Home screen widgets (iOS WidgetKit / Android Glance) live outside the main RN bundle (see `apps/mobile/widgets/` when present and `docs/agent-monitor-design.md`). Widgets authenticate with the scoped read-only `widgetToken` (`status:read`) against `GET /api/summary` (`ETag` / `304 Not Modified`, `< 1.5 KB` redacted payload with no code, paths, or raw commands) and deep-link to `t3app://thread/<id>`.
