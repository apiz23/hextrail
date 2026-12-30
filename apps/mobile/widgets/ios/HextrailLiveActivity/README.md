# iOS Live Activities (`HextrailLiveActivity`)

Native Swift / ActivityKit + SwiftUI scaffold for Hextrail's **monitor-only** Lock Screen and Dynamic Island Live Activities (iOS 16.2+).

## Files

- `HextrailLiveActivityAttributes.swift` — `HextrailLiveActivityAttributes` (`ActivityAttributes`) with sanitized `hostName` and `ContentState` containing **only** lock-screen-safe aggregate fields (`waitingApproval`, `running`, `error`, `idle`, `hostOnline`, `updatedAt`, `stale`).
- `LiveActivityState.swift` — Freshness thresholds (`<2m` fresh, `2–15m` stale/paused, `>=15m` or `!hostOnline` `HOST ASLEEP`), priority hero helper (`N NEEDS APPROVAL` / `N RUNNING` / `N ERROR(S)` / `ALL IDLE` / `HOST ASLEEP`), compact Dynamic Island badge/symbol helpers, and `t3app://threads` deep link.
- `HextrailLiveActivityWidget.swift` — `HextrailLiveActivityWidget` (`ActivityConfiguration(for: HextrailLiveActivityAttributes.self)`) rendering Lock Screen and Dynamic Island (compact, minimal, expanded) views. Intentionally omits `@main` so it can be added directly to `HextrailWidgetBundle`.
- `Info.plist.snippet` — Main app `NSSupportsLiveActivities` (`true`), optional `NSSupportsLiveActivitiesFrequentUpdates` (`false`/omitted), and Widget Extension `NSExtension` notes.

## Lock-Screen Safety & Monitor-Only Rules

- **Aggregate-only payload:** `HextrailLiveActivityAttributes` and `ContentState` store zero file paths, code snippets, shell commands, repository/branch names, thread titles, raw prompts, or auth tokens.
- **No remote control:** Lock Screen and Dynamic Island surfaces contain zero `Button` or `AppIntent` controls (no approve, reject, send prompt, or interrupt). Tapping opens `t3app://threads` in the read-only companion app.
- **Stale & asleep transitions:**
  - `< 2 min` & `hostOnline == true` & `!stale`: Active priority hero + aggregate counts (`APR`, `RUN`, `ERR`, `IDL`).
  - `2–15 min` & `hostOnline == true` (or `stale == true`): Muted tint, pause icon (`pause.fill`), `Paused · Last seen <relative> ago`.
  - `>= 15 min` or `hostOnline == false`: `HOST ASLEEP`, aggregate count badges hidden, `HOST ASLEEP · Last seen <relative> ago`.

## Xcode Integration Steps

1. **Prebuild with Expo config plugin:**
   - Run `npx expo prebuild --platform ios`.
   - `apps/mobile/plugins/withHextrailWidgets.cjs` automatically sets `NSSupportsLiveActivities = true` in the main app `Info.plist` and copies `widgets/ios/HextrailLiveActivity/*.swift` to `ios/HextrailLiveActivity/`.
2. **Choose Widget Extension target (recommended: share `HextrailWidgetExtension`):**
   - **Option A — Share `HextrailWidgetExtension` (recommended):**
     1. Add `LiveActivityState.swift` and `HextrailLiveActivityWidget.swift` to `HextrailWidgetExtension`.
     2. Add `HextrailLiveActivityAttributes.swift` to **both** the main app target (needed by the future native ActivityKit bridge) and `HextrailWidgetExtension`.
     3. Update `HextrailWidgetBundle` in `ios/HextrailWidget/HextrailWidget.swift`:
        ```swift
        @main
        struct HextrailWidgetBundle: WidgetBundle {
            var body: some Widget {
                HextrailStatusWidget()
                if #available(iOSApplicationExtension 16.2, *) {
                    HextrailLiveActivityWidget()
                }
            }
        }
        ```
   - **Option B — Separate `HextrailLiveActivityExtension` target:**
     1. In Xcode, `File -> New -> Target -> Widget Extension` (enable **Include Live Activity**, iOS 16.2+).
     2. Add `HextrailLiveActivityAttributes.swift` to both the main app target and `HextrailLiveActivityExtension`, and add `LiveActivityState.swift` + `HextrailLiveActivityWidget.swift` to `HextrailLiveActivityExtension`.
     3. Uncomment `HextrailLiveActivitiesWidgetBundle` (`@main`) at the bottom of `HextrailLiveActivityWidget.swift`.
3. **Confirm `Info.plist` & Deployment Target:**
   - Verify the main app `Info.plist` contains `<key>NSSupportsLiveActivities</key><true/>` (auto-applied by `withHextrailWidgets.cjs`).
   - Keep `NSSupportsLiveActivitiesFrequentUpdates` unset or `false` unless high-frequency APNs push-to-update budgets are explicitly enabled later.
   - Ensure the extension target deployment version is **iOS 16.2+** (or 16.4+ when sharing `HextrailWidgetExtension`).

## Native Bridge State Mapping (Future Phase 4 Hook)

When wiring the native ActivityKit bridge inside `HextrailWidgetBridge` (or a dedicated ActivityKit Expo module), start/update/end `Activity<HextrailLiveActivityAttributes>` from either `GET /api/summary` or the mobile WebSocket aggregate state:

| Source Field (`SummaryResponse` / Mobile WS State) | `HextrailLiveActivityAttributes` / `ContentState` |
| :--- | :--- |
| `host.name` (sanitized, max 32 chars) | `attributes.hostName` |
| `counts.waitingApproval` | `state.waitingApproval` |
| `counts.running` | `state.running` |
| `counts.error` | `state.error` |
| `counts.idle` | `state.idle` |
| `host.online` (false on sleep / unreachable) | `state.hostOnline` |
| Last fresh summary/WS timestamp | `state.updatedAt` |
| Local stale flag (`>= 2m` or WS reconnecting) | `state.stale` |

- **Start:** When the user enables monitoring or an active session begins (`waitingApproval + running + error > 0`), call `Activity.request(attributes:content:pushType:)` (pass `.token` when registering APNs ActivityKit push-to-update tokens with `apps/push-worker`).
- **Update:** On foreground WS aggregate changes or background wake refresh, call `await activity.update(ActivityContent(state: nextState, staleDate: nextState.updatedAt.addingTimeInterval(15 * 60)))`.
- **End:** On device revoke, sign-out, or when the user stops monitoring, immediately call `await activity.end(nil, dismissalPolicy: .immediate)` so no stale state remains on the lock screen.

## Verification

- **Syntax check (macOS CLI, runnable in this repo):**
  ```bash
  swiftc -parse \
    apps/mobile/widgets/ios/HextrailLiveActivity/HextrailLiveActivityAttributes.swift \
    apps/mobile/widgets/ios/HextrailLiveActivity/LiveActivityState.swift \
    apps/mobile/widgets/ios/HextrailLiveActivity/HextrailLiveActivityWidget.swift
  ```
- **Native build:** Full ActivityKit compilation and Lock Screen / Dynamic Island Simulator verification require `npx expo prebuild --platform ios` and building in Xcode with an iOS 16.2+ SDK.
