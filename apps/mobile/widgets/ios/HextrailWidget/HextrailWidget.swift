import SwiftUI
import WidgetKit

// MARK: - Timeline Entry

public struct HextrailWidgetEntry: TimelineEntry {
    public let date: Date
    public let snapshot: WidgetSnapshot
    public let isPlaceholder: Bool

    public init(date: Date, snapshot: WidgetSnapshot, isPlaceholder: Bool = false) {
        self.date = date
        self.snapshot = snapshot
        self.isPlaceholder = isPlaceholder
    }
}

// MARK: - Timeline Provider

public struct HextrailTimelineProvider: TimelineProvider {
    private let client: SummaryClient
    private let store: WidgetSharedStore

    public init(
        client: SummaryClient = SummaryClient(),
        store: WidgetSharedStore = WidgetSharedStore()
    ) {
        self.client = client
        self.store = store
    }

    public func placeholder(in context: Context) -> HextrailWidgetEntry {
        let now = Date()
        let sample = SummaryResponse(
            ts: Int64(now.timeIntervalSince1970 * 1000),
            host: SummaryHost(name: "host-mbp", online: true),
            counts: SummaryCounts(waitingApproval: 1, running: 2, error: 0, idle: 1),
            items: [
                SummaryItem(
                    id: "thr_placeholder_1",
                    title: "Refactor auth middleware",
                    repo: "hextrail",
                    branch: "main",
                    status: .waitingApproval,
                    updatedAt: Int64(now.timeIntervalSince1970 * 1000)
                ),
                SummaryItem(
                    id: "thr_placeholder_2",
                    title: "Run unit test suite",
                    repo: "hextrail",
                    branch: "feat/widgets",
                    status: .running,
                    updatedAt: Int64(now.timeIntervalSince1970 * 1000) - 30_000
                ),
            ],
            stats: SummaryStats(
                inputTokens: 320_000,
                outputTokens: 80_000,
                cacheReadTokens: 740_000,
                cacheWriteTokens: 60_000,
                totalTokens: 1_200_000,
                cacheHitRate: 0.68,
                turns: 14,
                reportedCostUsd: 0.30,
                estimatedCostUsd: 0.12,
                totalCostUsd: 0.42,
                toolCalls: 28,
                approvalRequests: 2,
                errors: 0
            )
        )
        return HextrailWidgetEntry(
            date: now,
            snapshot: WidgetSnapshot(summary: sample, fallbackHostName: "host-mbp", lastFetchedAt: now),
            isPlaceholder: true
        )
    }

    public func getSnapshot(in context: Context, completion: @escaping (HextrailWidgetEntry) -> Void) {
        if context.isPreview {
            completion(placeholder(in: context))
            return
        }
        let now = Date()
        if let cached = store.loadCachedSummary() {
            completion(
                HextrailWidgetEntry(
                    date: now,
                    snapshot: WidgetSnapshot(
                        summary: cached.summary,
                        fallbackHostName: cached.summary.host.name,
                        lastFetchedAt: cached.lastFetchedAt
                    )
                )
            )
            return
        }
        completion(HextrailWidgetEntry(date: now, snapshot: .unconfigured(hostName: store.cachedHostName())))
    }

    public func getTimeline(in context: Context, completion: @escaping (Timeline<HextrailWidgetEntry>) -> Void) {
        Task {
            let now = Date()
            let snapshot = await client.fetchSnapshot(now: now)
            let entries = buildTimelineEntries(snapshot: snapshot, now: now)
            // Baseline OS polling: 15-30 min cadence (`GET /api/summary` + ETag/304).
            let nextReload = now.addingTimeInterval(FreshnessThresholds.baselineReloadSeconds)
            completion(Timeline(entries: entries, policy: .after(nextReload)))
        }
    }

    /// Generates local transition entries at +2m (stale) and +15m (asleep) so the widget
    /// freezes running indicators and updates "Last seen Xm ago" even between network polls.
    private func buildTimelineEntries(snapshot: WidgetSnapshot, now: Date) -> [HextrailWidgetEntry] {
        var entries: [HextrailWidgetEntry] = [HextrailWidgetEntry(date: now, snapshot: snapshot)]

        guard !snapshot.authRequired,
              !snapshot.connectionRefused,
              let lastFetchedAt = snapshot.lastFetchedAt else {
            return entries
        }

        let staleDate = lastFetchedAt.addingTimeInterval(FreshnessThresholds.staleAfterSeconds)
        if staleDate > now {
            entries.append(HextrailWidgetEntry(date: staleDate, snapshot: snapshot))
        }

        let asleepDate = lastFetchedAt.addingTimeInterval(FreshnessThresholds.asleepAfterSeconds)
        if asleepDate > now {
            entries.append(HextrailWidgetEntry(date: asleepDate, snapshot: snapshot))
        }

        return entries
    }
}

// MARK: - Design Tokens (aligned with `apps/mobile/src/theme.ts`)

private enum WidgetPalette {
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

    static func color(for tone: HeroTone) -> Color {
        switch tone {
        case .warning: return warning
        case .running: return accent
        case .error: return danger
        case .idle: return success
        case .muted: return textMuted
        }
    }

    static func color(for status: ThreadStatus, muted: Bool) -> Color {
        if muted { return textMuted }
        switch status {
        case .waitingApproval: return warning
        case .running: return accent
        case .error: return danger
        case .idle: return success
        case .interrupted, .archived, .unknown: return textMuted
        }
    }

    static func hostDotColor(freshness: FreshnessState) -> Color {
        switch freshness {
        case .fresh: return success
        case .stale: return warning.opacity(0.65)
        case .asleep, .unconfigured: return textMuted
        }
    }
}

// MARK: - Widget Views

public struct HextrailWidgetEntryView: View {
    @Environment(\.widgetFamily) private var family
    public let entry: HextrailWidgetEntry

    public init(entry: HextrailWidgetEntry) {
        self.entry = entry
    }

    public var body: some View {
        Group {
            switch family {
            case .systemMedium:
                MediumWidgetView(entry: entry)
            default:
                SmallWidgetView(entry: entry)
            }
        }
        .redacted(reason: entry.isPlaceholder ? .placeholder : [])
    }
}

private struct SmallWidgetView: View {
    let entry: HextrailWidgetEntry

    var body: some View {
        let freshness = entry.snapshot.freshness(at: entry.date)
        let hero = entry.snapshot.hero(at: entry.date)
        let stats = entry.snapshot.visibleStats(at: entry.date)
        let topItem = (freshness == .asleep || freshness == .unconfigured)
            ? nil
            : entry.snapshot.sortedItems().first

        VStack(alignment: .leading, spacing: 5) {
            // Host header
            HStack(spacing: 6) {
                Circle()
                    .fill(WidgetPalette.hostDotColor(freshness: freshness))
                    .frame(width: 7, height: 7)
                Text(entry.snapshot.hostDisplayName)
                    .font(.caption2.weight(.semibold))
                    .foregroundColor(WidgetPalette.textSecondary)
                    .lineLimit(1)
                Spacer(minLength: 2)
                if hero.showPausedIndicator {
                    Image(systemName: "pause.fill")
                        .font(.system(size: 9, weight: .semibold))
                        .foregroundColor(WidgetPalette.textMuted)
                }
            }

            Spacer(minLength: 2)

            // Priority hero metric
            Text(hero.text)
                .font(.system(size: 15, weight: .bold, design: .rounded))
                .foregroundColor(WidgetPalette.color(for: hero.tone))
                .lineLimit(2)
                .minimumScaleFactor(0.75)

            // Top thread title (redacted; never code, paths, or commands)
            if let topItem {
                Text(WidgetFormatting.sanitizeDisplayText(topItem.title, maxLength: 48))
                    .font(.caption.weight(.medium))
                    .foregroundColor(freshness == .stale ? WidgetPalette.textMuted : WidgetPalette.textPrimary)
                    .lineLimit(stats == nil ? 2 : 1)
            } else if freshness == .asleep {
                Text("Daemon unreachable")
                    .font(.caption2)
                    .foregroundColor(WidgetPalette.textMuted)
                    .lineLimit(1)
            }

            Spacer(minLength: 2)

            // Today aggregate stats + freshness footer
            VStack(alignment: .leading, spacing: 2) {
                if let stats {
                    Text(WidgetFormatting.formatSmallStatsLine(stats))
                        .font(.system(size: 10, weight: .semibold, design: .rounded))
                        .foregroundColor(freshness == .stale ? WidgetPalette.textMuted : WidgetPalette.textSecondary)
                        .lineLimit(1)
                        .minimumScaleFactor(0.8)
                }
                Text(entry.snapshot.freshnessFooter(at: entry.date))
                    .font(.caption2)
                    .foregroundColor(WidgetPalette.textMuted)
                    .lineLimit(1)
            }
        }
        .padding(12)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
        .widgetURL(entry.snapshot.primaryDeepLink(at: entry.date))
    }
}

private struct MediumWidgetView: View {
    let entry: HextrailWidgetEntry

    var body: some View {
        let freshness = entry.snapshot.freshness(at: entry.date)
        let hero = entry.snapshot.hero(at: entry.date)
        let counts = entry.snapshot.summary?.counts ?? .zero
        let stats = entry.snapshot.visibleStats(at: entry.date)
        let isMuted = (freshness != .fresh)
        let rows = (freshness == .unconfigured || freshness == .asleep)
            ? []
            : Array(entry.snapshot.sortedItems().prefix(3))

        VStack(alignment: .leading, spacing: 4) {
            // Host header + freshness + counts
            HStack(spacing: 6) {
                Circle()
                    .fill(WidgetPalette.hostDotColor(freshness: freshness))
                    .frame(width: 7, height: 7)
                Text(entry.snapshot.hostDisplayName)
                    .font(.caption.weight(.semibold))
                    .foregroundColor(WidgetPalette.textPrimary)
                    .lineLimit(1)

                if hero.showPausedIndicator {
                    Image(systemName: "pause.fill")
                        .font(.system(size: 9, weight: .semibold))
                        .foregroundColor(WidgetPalette.textMuted)
                }

                Spacer(minLength: 4)

                if freshness == .fresh || freshness == .stale {
                    CountPill(label: "APR", count: counts.waitingApproval, color: isMuted ? WidgetPalette.textMuted : WidgetPalette.warning)
                    CountPill(label: "RUN", count: counts.running, color: isMuted ? WidgetPalette.textMuted : WidgetPalette.accent)
                    CountPill(label: "ERR", count: counts.error, color: isMuted ? WidgetPalette.textMuted : WidgetPalette.danger)
                    CountPill(label: "IDL", count: counts.idle, color: WidgetPalette.textMuted)
                } else {
                    Text(hero.text)
                        .font(.caption2.weight(.bold))
                        .foregroundColor(WidgetPalette.color(for: hero.tone))
                }
            }

            Divider()
                .overlay(WidgetPalette.border)

            // Today aggregate stats strip (aggregates only; no code, paths, or commands)
            if let stats {
                HStack(spacing: 4) {
                    Text(WidgetFormatting.formatMediumStatsLine(stats))
                        .font(.system(size: 10, weight: .semibold, design: .rounded))
                        .foregroundColor(isMuted ? WidgetPalette.textMuted : WidgetPalette.textSecondary)
                        .lineLimit(1)
                        .minimumScaleFactor(0.8)
                    Spacer(minLength: 0)
                }
                .padding(.horizontal, 6)
                .padding(.vertical, 2)
                .background(WidgetPalette.surface.opacity(0.85))
                .cornerRadius(5)
            }

            if rows.isEmpty {
                Spacer(minLength: 2)
                HStack {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(hero.text)
                            .font(.subheadline.weight(.bold))
                            .foregroundColor(WidgetPalette.color(for: hero.tone))
                        Text(emptySubtitle(for: freshness))
                            .font(.caption2)
                            .foregroundColor(WidgetPalette.textMuted)
                    }
                    Spacer()
                }
                Spacer(minLength: 2)
            } else {
                VStack(alignment: .leading, spacing: 3) {
                    ForEach(rows) { item in
                        Link(destination: WidgetDeepLinks.threadURL(id: item.id)) {
                            HStack(spacing: 8) {
                                Circle()
                                    .fill(WidgetPalette.color(for: item.status, muted: isMuted))
                                    .frame(width: 6, height: 6)
                                VStack(alignment: .leading, spacing: 0) {
                                    Text(WidgetFormatting.sanitizeDisplayText(item.title, maxLength: 52))
                                        .font(.caption.weight(.medium))
                                        .foregroundColor(isMuted ? WidgetPalette.textMuted : WidgetPalette.textPrimary)
                                        .lineLimit(1)
                                    let subtitle = WidgetFormatting.repoBranchLine(repo: item.repo, branch: item.branch)
                                    if !subtitle.isEmpty {
                                        Text(subtitle)
                                            .font(.system(size: 10))
                                            .foregroundColor(WidgetPalette.textSecondary.opacity(isMuted ? 0.65 : 1.0))
                                            .lineLimit(1)
                                    }
                                }
                                Spacer(minLength: 4)
                                Text(item.status.badgeLabel)
                                    .font(.system(size: 9, weight: .semibold))
                                    .foregroundColor(WidgetPalette.color(for: item.status, muted: isMuted))
                                    .lineLimit(1)
                            }
                        }
                    }
                }
            }

            Spacer(minLength: 0)

            HStack {
                Text(entry.snapshot.freshnessFooter(at: entry.date))
                    .font(.system(size: 10))
                    .foregroundColor(WidgetPalette.textMuted)
                Spacer()
                Text("Monitor Only")
                    .font(.system(size: 9, weight: .medium))
                    .foregroundColor(WidgetPalette.textMuted.opacity(0.8))
            }
        }
        .padding(12)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
        .widgetURL(entry.snapshot.primaryDeepLink(at: entry.date))
    }

    private func emptySubtitle(for freshness: FreshnessState) -> String {
        switch freshness {
        case .unconfigured:
            return "Open Hextrail to scan pairing QR"
        case .asleep:
            return "Host asleep — polling every 15–30 min"
        case .fresh, .stale:
            return "No active agent threads"
        }
    }
}

private struct CountPill: View {
    let label: String
    let count: Int
    let color: Color

    var body: some View {
        HStack(spacing: 2) {
            Text("\(count)")
                .font(.system(size: 10, weight: .bold, design: .monospaced))
                .foregroundColor(count > 0 ? color : WidgetPalette.textMuted)
            Text(label)
                .font(.system(size: 8, weight: .medium))
                .foregroundColor(WidgetPalette.textMuted)
        }
    }
}

// MARK: - Widget Configuration

public struct HextrailStatusWidget: Widget {
    public static let kind: String = "dev.hextrail.mobile.widget.status"

    public init() {}

    public var body: some WidgetConfiguration {
        StaticConfiguration(kind: Self.kind, provider: HextrailTimelineProvider()) { entry in
            if #available(iOSApplicationExtension 17.0, *) {
                HextrailWidgetEntryView(entry: entry)
                    .containerBackground(WidgetPalette.bg, for: .widget)
            } else {
                HextrailWidgetEntryView(entry: entry)
                    .background(WidgetPalette.bg)
            }
        }
        .configurationDisplayName("Hextrail Agent Monitor")
        .description("Read-only status summary for your local coding agents.")
        .supportedFamilies([.systemSmall, .systemMedium])
    }
}

@main
struct HextrailWidgetBundle: WidgetBundle {
    var body: some Widget {
        HextrailStatusWidget()
    }
}
