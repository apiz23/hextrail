import ActivityKit
import SwiftUI
import WidgetKit

// MARK: - Design Tokens (aligned with `HextrailWidget.swift` & `apps/mobile/src/theme.ts`)

private enum LiveActivityPalette {
    static let bg = Color(red: 0x0B / 255.0, green: 0x0E / 255.0, blue: 0x14 / 255.0)
    static let surface = Color(red: 0x13 / 255.0, green: 0x18 / 255.0, blue: 0x22 / 255.0)
    static let border = Color(red: 0x25 / 255.0, green: 0x2E / 255.0, blue: 0x42 / 255.0)
    static let textPrimary = Color(red: 0xF3 / 255.0, green: 0xF6 / 255.0, blue: 0xFC / 255.0)
    static let textSecondary = Color(red: 0x9A / 255.0, green: 0xA7 / 255.0, blue: 0xBD / 255.0)
    static let textMuted = Color(red: 0x69 / 255.0, green: 0x75 / 255.0, blue: 0x8B / 255.0)
    static let accent = Color(red: 0x5B / 255.0, green: 0x8D / 255.0, blue: 0xEF / 255.0)
    static let success = Color(red: 0x34 / 255.0, green: 0xD3 / 255.0, blue: 0x99 / 255.0)
    static let warning = Color(red: 0xFB / 255.0, green: 0xBF / 255.0, blue: 0x24 / 255.0)
    static let danger = Color(red: 0xF8 / 255.0, green: 0x71 / 255.0, blue: 0x71 / 255.0)

    static func color(for tone: LiveActivityTone) -> Color {
        switch tone {
        case .warning: return warning
        case .running: return accent
        case .error: return danger
        case .idle: return success
        case .muted: return textMuted
        }
    }

    static func hostDotColor(freshness: LiveActivityFreshness) -> Color {
        switch freshness {
        case .fresh: return success
        case .stale: return warning.opacity(0.65)
        case .asleep: return textMuted
        }
    }
}

// MARK: - Live Activity Widget Configuration (no @main; add to WidgetBundle)

/// Monitor-only ActivityKit configuration for Hextrail.
///
/// Intentionally omits `@main` so it can be added directly to `HextrailWidgetBundle`
/// inside `HextrailWidgetExtension` (or wrapped in its own `WidgetBundle` if using a
/// dedicated `HextrailLiveActivityExtension` target).
@available(iOS 16.2, *)
public struct HextrailLiveActivityWidget: Widget {
    public init() {}

    public var body: some WidgetConfiguration {
        ActivityConfiguration(for: HextrailLiveActivityAttributes.self) { context in
            LockScreenLiveActivityView(
                attributes: context.attributes,
                state: context.state
            )
            .activityBackgroundTint(LiveActivityPalette.bg.opacity(0.94))
            .activitySystemActionForegroundColor(LiveActivityPalette.textPrimary)
            .widgetURL(context.state.primaryDeepLink)
        } dynamicIsland: { context in
            let freshness = context.state.freshness()
            let hero = context.state.hero()

            return DynamicIsland {
                DynamicIslandExpandedRegion(.leading) {
                    HStack(spacing: 6) {
                        Circle()
                            .fill(LiveActivityPalette.hostDotColor(freshness: freshness))
                            .frame(width: 7, height: 7)
                        Text(LiveActivitySanitizer.sanitizeHostName(context.attributes.hostName, maxLength: 20))
                            .font(.caption.weight(.semibold))
                            .foregroundColor(LiveActivityPalette.textPrimary)
                            .lineLimit(1)
                    }
                }
                DynamicIslandExpandedRegion(.trailing) {
                    HStack(spacing: 4) {
                        if hero.showPausedIndicator {
                            Image(systemName: "pause.fill")
                                .font(.system(size: 10, weight: .semibold))
                                .foregroundColor(LiveActivityPalette.textMuted)
                        }
                        Text(context.state.compactSummaryLabel())
                            .font(.caption.weight(.bold))
                            .foregroundColor(LiveActivityPalette.color(for: hero.tone))
                            .lineLimit(1)
                    }
                }
                DynamicIslandExpandedRegion(.bottom) {
                    VStack(alignment: .leading, spacing: 8) {
                        HStack(spacing: 8) {
                            Text(hero.text)
                                .font(.subheadline.weight(.bold))
                                .foregroundColor(LiveActivityPalette.color(for: hero.tone))
                                .lineLimit(1)

                            Spacer(minLength: 4)

                            if freshness != .asleep {
                                AggregateCountRow(state: context.state, isMuted: freshness == .stale)
                            }
                        }

                        HStack(spacing: 4) {
                            FreshnessRelativeLabel(state: context.state, freshness: freshness)
                            Spacer(minLength: 4)
                            Text("Monitor Only")
                                .font(.system(size: 10, weight: .medium))
                                .foregroundColor(LiveActivityPalette.textMuted)
                        }
                    }
                    .padding(.top, 2)
                }
            } compactLeading: {
                Image(systemName: context.state.compactSymbolName())
                    .font(.system(size: 12, weight: .semibold))
                    .foregroundColor(LiveActivityPalette.color(for: hero.tone))
            } compactTrailing: {
                Text(context.state.compactSummaryLabel())
                    .font(.system(size: 11, weight: .bold, design: .monospaced))
                    .foregroundColor(LiveActivityPalette.color(for: hero.tone))
                    .lineLimit(1)
            } minimal: {
                Image(systemName: context.state.compactSymbolName())
                    .font(.system(size: 12, weight: .semibold))
                    .foregroundColor(LiveActivityPalette.color(for: hero.tone))
            }
            .widgetURL(context.state.primaryDeepLink)
            .keylineTint(LiveActivityPalette.color(for: hero.tone))
        }
    }
}

// MARK: - Lock Screen & Shared Read-Only Views

@available(iOS 16.2, *)
private struct LockScreenLiveActivityView: View {
    let attributes: HextrailLiveActivityAttributes
    let state: HextrailLiveActivityAttributes.ContentState

    var body: some View {
        let freshness = state.freshness()
        let hero = state.hero()
        let isMuted = (freshness != .fresh)

        VStack(alignment: .leading, spacing: 8) {
            // Host header (sanitized host name only — no paths, code, or commands)
            HStack(spacing: 6) {
                Circle()
                    .fill(LiveActivityPalette.hostDotColor(freshness: freshness))
                    .frame(width: 7, height: 7)
                Text(LiveActivitySanitizer.sanitizeHostName(attributes.hostName))
                    .font(.caption.weight(.semibold))
                    .foregroundColor(LiveActivityPalette.textPrimary)
                    .lineLimit(1)
                if hero.showPausedIndicator {
                    Image(systemName: "pause.fill")
                        .font(.system(size: 9, weight: .semibold))
                        .foregroundColor(LiveActivityPalette.textMuted)
                }
                Spacer(minLength: 4)
                Text("Monitor Only")
                    .font(.system(size: 10, weight: .medium))
                    .foregroundColor(LiveActivityPalette.textMuted)
            }

            // Priority hero + aggregate counts (no interactive controls)
            HStack(alignment: .center, spacing: 8) {
                Text(hero.text)
                    .font(.system(size: 17, weight: .bold, design: .rounded))
                    .foregroundColor(LiveActivityPalette.color(for: hero.tone))
                    .lineLimit(1)
                    .minimumScaleFactor(0.8)

                Spacer(minLength: 4)

                if freshness != .asleep {
                    AggregateCountRow(state: state, isMuted: isMuted)
                }
            }

            // Freshness / relative elapsed timer
            HStack(spacing: 4) {
                FreshnessRelativeLabel(state: state, freshness: freshness)
                Spacer(minLength: 4)
                if state.waitingApproval > 0 && freshness != .asleep {
                    Text("Resolve on host")
                        .font(.system(size: 10, weight: .medium))
                        .foregroundColor(LiveActivityPalette.textSecondary)
                }
            }
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 12)
        .background(LiveActivityPalette.surface.opacity(0.65))
        .overlay(
            RoundedRectangle(cornerRadius: 14, style: .continuous)
                .stroke(LiveActivityPalette.border.opacity(0.65), lineWidth: 1)
        )
    }
}

@available(iOS 16.2, *)
private struct AggregateCountRow: View {
    let state: HextrailLiveActivityAttributes.ContentState
    let isMuted: Bool

    var body: some View {
        HStack(spacing: 8) {
            LiveActivityCountBadge(
                label: "APR",
                count: state.waitingApproval,
                color: isMuted ? LiveActivityPalette.textMuted : LiveActivityPalette.warning
            )
            LiveActivityCountBadge(
                label: "RUN",
                count: state.running,
                color: isMuted ? LiveActivityPalette.textMuted : LiveActivityPalette.accent
            )
            LiveActivityCountBadge(
                label: "ERR",
                count: state.error,
                color: isMuted ? LiveActivityPalette.textMuted : LiveActivityPalette.danger
            )
            LiveActivityCountBadge(
                label: "IDL",
                count: state.idle,
                color: LiveActivityPalette.textMuted
            )
        }
    }
}

private struct LiveActivityCountBadge: View {
    let label: String
    let count: Int
    let color: Color

    var body: some View {
        HStack(spacing: 2) {
            Text("\(count)")
                .font(.system(size: 11, weight: .bold, design: .monospaced))
                .foregroundColor(count > 0 ? color : LiveActivityPalette.textMuted)
            Text(label)
                .font(.system(size: 9, weight: .medium))
                .foregroundColor(LiveActivityPalette.textMuted)
        }
    }
}

@available(iOS 16.2, *)
private struct FreshnessRelativeLabel: View {
    let state: HextrailLiveActivityAttributes.ContentState
    let freshness: LiveActivityFreshness

    var body: some View {
        HStack(spacing: 3) {
            switch freshness {
            case .asleep:
                Text("HOST ASLEEP · Last seen")
                Text(state.updatedAt, style: .relative)
                Text("ago")
            case .stale:
                Text("Paused · Last seen")
                Text(state.updatedAt, style: .relative)
                Text("ago")
            case .fresh:
                Text("Last seen")
                Text(state.updatedAt, style: .relative)
                Text("ago")
            }
        }
        .font(.system(size: 11))
        .foregroundColor(LiveActivityPalette.textMuted)
        .lineLimit(1)
    }
}

/*
// Optional standalone WidgetBundle if you create a separate `HextrailLiveActivityExtension`
// target instead of sharing `HextrailWidgetExtension`:
@available(iOS 16.2, *)
@main
struct HextrailLiveActivitiesWidgetBundle: WidgetBundle {
    var body: some Widget {
        HextrailLiveActivityWidget()
    }
}
*/
