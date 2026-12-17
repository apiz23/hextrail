import Foundation
import Security

// MARK: - Shared Contract Constants

/// Shared storage identifiers matching `docs/agent-monitor-phase3-contract.md`.
public enum HextrailWidgetConfigKeys {
    public static let appGroupId = "group.dev.hextrail.mobile"
    public static let keychainService = "dev.hextrail.mobile.widget"
    public static let keychainTokenAccount = "hextrail.widget.token.v1"
    public static let keychainAccessGroupInfoPlistKey = "HextrailWidgetKeychainAccessGroup"

    public static let tsUrl = "hextrail.widget.tsUrl"
    public static let lanUrl = "hextrail.widget.lanUrl"
    public static let hostName = "hextrail.widget.hostName"
    public static let spkiFp = "hextrail.widget.spkiFp"
    public static let etag = "hextrail.widget.etag"
    public static let lastSummaryJson = "hextrail.widget.lastSummaryJson"
    public static let lastFetchedAtMs = "hextrail.widget.lastFetchedAtMs"
    public static let authFailed = "hextrail.widget.authFailed"

    public static let urlScheme = "t3app"
}

// MARK: - Summary DTOs (`GET /api/summary`)

public enum ThreadStatus: String, Codable, Sendable, CaseIterable {
    case waitingApproval = "waiting_approval"
    case running = "running"
    case error = "error"
    case idle = "idle"
    case interrupted = "interrupted"
    case archived = "archived"
    case unknown = "unknown"

    public init(from decoder: Decoder) throws {
        let container = try decoder.singleValueContainer()
        let raw = try container.decode(String.self)
        self = ThreadStatus(rawValue: raw) ?? .unknown
    }

    /// Matches `SUMMARY_STATUS_ORDER` in `apps/daemon/src/server.ts`.
    public var sortRank: Int {
        switch self {
        case .waitingApproval: return 0
        case .running: return 1
        case .error: return 2
        case .idle: return 3
        case .interrupted: return 4
        case .archived: return 5
        case .unknown: return 6
        }
    }

    public var badgeLabel: String {
        switch self {
        case .waitingApproval: return "Needs Approval"
        case .running: return "Running"
        case .error: return "Error"
        case .idle: return "Idle"
        case .interrupted: return "Interrupted"
        case .archived: return "Archived"
        case .unknown: return "Status"
        }
    }
}

public struct SummaryHost: Codable, Equatable, Sendable {
    public let name: String
    public let online: Bool

    public init(name: String, online: Bool) {
        self.name = name
        self.online = online
    }
}

public struct SummaryCounts: Codable, Equatable, Sendable {
    public let waitingApproval: Int
    public let running: Int
    public let error: Int
    public let idle: Int

    public init(waitingApproval: Int, running: Int, error: Int, idle: Int) {
        self.waitingApproval = waitingApproval
        self.running = running
        self.error = error
        self.idle = idle
    }

    public static let zero = SummaryCounts(waitingApproval: 0, running: 0, error: 0, idle: 0)
}

public struct SummaryItem: Codable, Equatable, Identifiable, Sendable {
    public let id: String
    public let title: String
    public let repo: String
    public let branch: String
    public let status: ThreadStatus
    public let updatedAt: Int64

    public init(
        id: String,
        title: String,
        repo: String,
        branch: String,
        status: ThreadStatus,
        updatedAt: Int64
    ) {
        self.id = id
        self.title = title
        self.repo = repo
        self.branch = branch
        self.status = status
        self.updatedAt = updatedAt
    }
}

public struct SummaryStats: Codable, Equatable, Sendable {
    public let inputTokens: Int64
    public let outputTokens: Int64
    public let cacheReadTokens: Int64
    public let cacheWriteTokens: Int64
    public let totalTokens: Int64
    public let cacheHitRate: Double
    public let turns: Int
    public let reportedCostUsd: Double
    public let estimatedCostUsd: Double
    public let totalCostUsd: Double
    public let toolCalls: Int
    public let approvalRequests: Int
    public let errors: Int

    public init(
        inputTokens: Int64 = 0,
        outputTokens: Int64 = 0,
        cacheReadTokens: Int64 = 0,
        cacheWriteTokens: Int64 = 0,
        totalTokens: Int64 = 0,
        cacheHitRate: Double = 0,
        turns: Int = 0,
        reportedCostUsd: Double = 0,
        estimatedCostUsd: Double = 0,
        totalCostUsd: Double = 0,
        toolCalls: Int = 0,
        approvalRequests: Int = 0,
        errors: Int = 0
    ) {
        self.inputTokens = max(0, inputTokens)
        self.outputTokens = max(0, outputTokens)
        self.cacheReadTokens = max(0, cacheReadTokens)
        self.cacheWriteTokens = max(0, cacheWriteTokens)
        self.totalTokens = max(0, totalTokens)
        self.cacheHitRate = Self.clampUnit(cacheHitRate)
        self.turns = max(0, turns)
        self.reportedCostUsd = Self.clampNonNegative(reportedCostUsd)
        self.estimatedCostUsd = Self.clampNonNegative(estimatedCostUsd)
        self.totalCostUsd = Self.clampNonNegative(totalCostUsd)
        self.toolCalls = max(0, toolCalls)
        self.approvalRequests = max(0, approvalRequests)
        self.errors = max(0, errors)
    }

    private enum CodingKeys: String, CodingKey {
        case inputTokens
        case outputTokens
        case cacheReadTokens
        case cacheWriteTokens
        case totalTokens
        case cacheHitRate
        case turns
        case reportedCostUsd
        case estimatedCostUsd
        case totalCostUsd
        case toolCalls
        case approvalRequests
        case errors
    }

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        self.init(
            inputTokens: try container.decodeIfPresent(Int64.self, forKey: .inputTokens) ?? 0,
            outputTokens: try container.decodeIfPresent(Int64.self, forKey: .outputTokens) ?? 0,
            cacheReadTokens: try container.decodeIfPresent(Int64.self, forKey: .cacheReadTokens) ?? 0,
            cacheWriteTokens: try container.decodeIfPresent(Int64.self, forKey: .cacheWriteTokens) ?? 0,
            totalTokens: try container.decodeIfPresent(Int64.self, forKey: .totalTokens) ?? 0,
            cacheHitRate: try container.decodeIfPresent(Double.self, forKey: .cacheHitRate) ?? 0,
            turns: try container.decodeIfPresent(Int.self, forKey: .turns) ?? 0,
            reportedCostUsd: try container.decodeIfPresent(Double.self, forKey: .reportedCostUsd) ?? 0,
            estimatedCostUsd: try container.decodeIfPresent(Double.self, forKey: .estimatedCostUsd) ?? 0,
            totalCostUsd: try container.decodeIfPresent(Double.self, forKey: .totalCostUsd) ?? 0,
            toolCalls: try container.decodeIfPresent(Int.self, forKey: .toolCalls) ?? 0,
            approvalRequests: try container.decodeIfPresent(Int.self, forKey: .approvalRequests) ?? 0,
            errors: try container.decodeIfPresent(Int.self, forKey: .errors) ?? 0
        )
    }

    private static func clampNonNegative(_ value: Double) -> Double {
        guard value.isFinite, value > 0 else { return 0 }
        return value
    }

    private static func clampUnit(_ value: Double) -> Double {
        guard value.isFinite else { return 0 }
        return min(1, max(0, value))
    }
}

public struct SummaryResponse: Codable, Equatable, Sendable {
    public let ts: Int64
    public let host: SummaryHost
    public let counts: SummaryCounts
    public let items: [SummaryItem]
    /// Optional additive today stats (aggregates only, lock-screen safe).
    public let stats: SummaryStats?

    public init(
        ts: Int64,
        host: SummaryHost,
        counts: SummaryCounts,
        items: [SummaryItem],
        stats: SummaryStats? = nil
    ) {
        self.ts = ts
        self.host = host
        self.counts = counts
        self.items = items
        self.stats = stats
    }
}

// MARK: - Freshness, Hero & Sorting Helpers

public enum FreshnessThresholds {
    public static let staleAfterSeconds: TimeInterval = 2 * 60       // 2 minutes
    public static let asleepAfterSeconds: TimeInterval = 15 * 60     // 15 minutes
    public static let baselineReloadSeconds: TimeInterval = 15 * 60  // 15 minutes
}

public enum FreshnessState: Equatable, Sendable {
    case fresh
    case stale
    case asleep
    case unconfigured
}

public enum HeroTone: Equatable, Sendable {
    case warning
    case running
    case error
    case idle
    case muted
}

public struct HeroDisplay: Equatable, Sendable {
    public let text: String
    public let tone: HeroTone
    public let showPausedIndicator: Bool
    public let allowRunningAnimation: Bool

    public init(
        text: String,
        tone: HeroTone,
        showPausedIndicator: Bool,
        allowRunningAnimation: Bool
    ) {
        self.text = text
        self.tone = tone
        self.showPausedIndicator = showPausedIndicator
        self.allowRunningAnimation = allowRunningAnimation
    }
}

/// Immutable view-model rendered by WidgetKit views.
public struct WidgetSnapshot: Equatable, Sendable {
    public let summary: SummaryResponse?
    public let fallbackHostName: String
    public let lastFetchedAt: Date?
    public let connectionRefused: Bool
    public let authRequired: Bool

    public init(
        summary: SummaryResponse?,
        fallbackHostName: String = "Host",
        lastFetchedAt: Date?,
        connectionRefused: Bool = false,
        authRequired: Bool = false
    ) {
        self.summary = summary
        self.fallbackHostName = fallbackHostName
        self.lastFetchedAt = lastFetchedAt
        self.connectionRefused = connectionRefused
        self.authRequired = authRequired
    }

    public static func unconfigured(hostName: String = "Hextrail") -> WidgetSnapshot {
        WidgetSnapshot(
            summary: nil,
            fallbackHostName: hostName,
            lastFetchedAt: nil,
            connectionRefused: false,
            authRequired: true
        )
    }

    public static func hostAsleep(
        cached: SummaryResponse?,
        fallbackHostName: String = "Host",
        lastFetchedAt: Date?
    ) -> WidgetSnapshot {
        WidgetSnapshot(
            summary: cached,
            fallbackHostName: fallbackHostName,
            lastFetchedAt: lastFetchedAt,
            connectionRefused: true,
            authRequired: false
        )
    }

    public var hostDisplayName: String {
        let raw = summary?.host.name ?? fallbackHostName
        let clean = WidgetFormatting.sanitizeDisplayText(raw, maxLength: 32)
        return clean.isEmpty ? "Host" : clean
    }

    public func freshness(at now: Date) -> FreshnessState {
        if authRequired {
            return .unconfigured
        }
        if connectionRefused {
            return .asleep
        }
        guard let summary, let lastFetchedAt else {
            return .asleep
        }
        if !summary.host.online {
            return .asleep
        }
        let age = max(0, now.timeIntervalSince(lastFetchedAt))
        if age >= FreshnessThresholds.asleepAfterSeconds {
            return .asleep
        }
        if age >= FreshnessThresholds.staleAfterSeconds {
            return .stale
        }
        return .fresh
    }

    public func sortedItems() -> [SummaryItem] {
        guard !authRequired, let items = summary?.items else {
            return []
        }
        return WidgetFormatting.sortSummaryItems(items)
    }

    /// Returns today's aggregate stats only when the host is reachable/fresh or stale
    /// (hidden on `HOST ASLEEP` and fail-closed `PAIR REQUIRED`).
    public func visibleStats(at now: Date) -> SummaryStats? {
        let state = freshness(at: now)
        guard state == .fresh || state == .stale else {
            return nil
        }
        return summary?.stats
    }

    public func hero(at now: Date) -> HeroDisplay {
        let state = freshness(at: now)
        switch state {
        case .unconfigured:
            return HeroDisplay(
                text: "PAIR REQUIRED",
                tone: .muted,
                showPausedIndicator: false,
                allowRunningAnimation: false
            )
        case .asleep:
            return HeroDisplay(
                text: "HOST ASLEEP",
                tone: .muted,
                showPausedIndicator: false,
                allowRunningAnimation: false
            )
        case .fresh, .stale:
            let counts = summary?.counts ?? .zero
            let isStale = (state == .stale)
            if counts.waitingApproval > 0 {
                return HeroDisplay(
                    text: "\(counts.waitingApproval) NEEDS APPROVAL",
                    tone: isStale ? .muted : .warning,
                    showPausedIndicator: isStale,
                    allowRunningAnimation: false
                )
            }
            if counts.running > 0 {
                return HeroDisplay(
                    text: "\(counts.running) RUNNING",
                    tone: isStale ? .muted : .running,
                    showPausedIndicator: isStale,
                    allowRunningAnimation: !isStale
                )
            }
            if counts.error > 0 {
                let label = counts.error == 1 ? "1 ERROR" : "\(counts.error) ERRORS"
                return HeroDisplay(
                    text: label,
                    tone: isStale ? .muted : .error,
                    showPausedIndicator: isStale,
                    allowRunningAnimation: false
                )
            }
            return HeroDisplay(
                text: "ALL IDLE",
                tone: isStale ? .muted : .idle,
                showPausedIndicator: isStale,
                allowRunningAnimation: false
            )
        }
    }

    public func freshnessFooter(at now: Date) -> String {
        let state = freshness(at: now)
        if state == .unconfigured {
            return "Open Hextrail to pair"
        }
        guard let lastFetchedAt else {
            return "Offline"
        }
        let age = max(0, now.timeIntervalSince(lastFetchedAt))
        return WidgetFormatting.formatLastSeen(ageSeconds: age, isStaleOrAsleep: state != .fresh)
    }

    public func primaryDeepLink(at now: Date) -> URL {
        if freshness(at: now) == .unconfigured {
            return WidgetDeepLinks.pairURL
        }
        if let top = sortedItems().first {
            return WidgetDeepLinks.threadURL(id: top.id)
        }
        return WidgetDeepLinks.threadsURL
    }
}

public enum WidgetFormatting {
    /// Sorts threads by daemon status priority, breaking ties by `updatedAt` descending.
    public static func sortSummaryItems(_ items: [SummaryItem]) -> [SummaryItem] {
        items.sorted { lhs, rhs in
            if lhs.status.sortRank != rhs.status.sortRank {
                return lhs.status.sortRank < rhs.status.sortRank
            }
            if lhs.updatedAt != rhs.updatedAt {
                return lhs.updatedAt > rhs.updatedAt
            }
            return lhs.id < rhs.id
        }
    }

    /// Formats elapsed freshness timestamp per Phase 3 contract.
    public static func formatLastSeen(ageSeconds: TimeInterval, isStaleOrAsleep: Bool) -> String {
        let clamped = max(0, Int(ageSeconds))
        if clamped < 60 && !isStaleOrAsleep {
            return "Just now"
        }
        let minutes = max(1, clamped / 60)
        if !isStaleOrAsleep {
            return "\(minutes)m ago"
        }
        if minutes < 60 {
            return "Last seen \(minutes)m ago"
        }
        let hours = minutes / 60
        return "Last seen \(hours)h ago"
    }

    /// Lock-screen defensive sanitizer: removes control chars/newlines and enforces max length.
    /// Does not display code, filesystem paths, or raw commands.
    public static func sanitizeDisplayText(_ input: String, maxLength: Int) -> String {
        let cleaned = input
            .replacingOccurrences(of: "\r", with: " ")
            .replacingOccurrences(of: "\n", with: " ")
            .replacingOccurrences(of: "\t", with: " ")
            .trimmingCharacters(in: .whitespacesAndNewlines)

        guard cleaned.count > maxLength, maxLength > 1 else {
            return cleaned
        }
        let endIndex = cleaned.index(cleaned.startIndex, offsetBy: maxLength - 1)
        return String(cleaned[..<endIndex]) + "…"
    }

    /// Compact `repo · branch` line using basename/branch only (no paths).
    public static func repoBranchLine(repo: String, branch: String) -> String {
        let safeRepo = sanitizeDisplayText(repo, maxLength: 28)
        let safeBranch = sanitizeDisplayText(branch, maxLength: 28)
        if safeRepo.isEmpty && safeBranch.isEmpty {
            return ""
        }
        if safeBranch.isEmpty {
            return safeRepo
        }
        if safeRepo.isEmpty {
            return safeBranch
        }
        return "\(safeRepo) · \(safeBranch)"
    }

    private static let posixLocale = Locale(identifier: "en_US_POSIX")

    /// Formats token counts compactly (e.g., `0`, `850`, `1.2K`, `45.6K`, `1.2M`, `1.5B`).
    public static func formatCompactTokens(_ tokens: Int64) -> String {
        let clamped = max(0, tokens)
        if clamped < 1_000 {
            return "\(clamped)"
        }
        if clamped >= 999_500_000 {
            return formatScaled(Double(clamped) / 1_000_000_000.0, suffix: "B")
        }
        if clamped >= 999_500 {
            return formatScaled(Double(clamped) / 1_000_000.0, suffix: "M")
        }
        return formatScaled(Double(clamped) / 1_000.0, suffix: "K")
    }

    /// Formats USD spend compactly (e.g., `$0.00`, `<$0.01`, `$0.42`, `$12.35`, `$1250`).
    public static func formatUsd(_ usd: Double) -> String {
        guard usd.isFinite, usd > 0 else {
            return "$0.00"
        }
        if usd < 0.01 {
            return "<$0.01"
        }
        if usd >= 1_000.0 {
            return String(format: "$%.0f", locale: posixLocale, usd)
        }
        return String(format: "$%.2f", locale: posixLocale, usd)
    }

    /// Formats a `0..1` ratio as a whole percentage (e.g., `0%`, `68%`, `100%`).
    public static func formatPercent(_ rate: Double) -> String {
        guard rate.isFinite else {
            return "0%"
        }
        let clamped = min(1.0, max(0.0, rate))
        let pct = Int((clamped * 100.0).rounded())
        return "\(pct)%"
    }

    /// Compact Small (2x2) footer stats line: `Today $0.42 · 1.2M tok`.
    public static func formatSmallStatsLine(_ stats: SummaryStats) -> String {
        "Today \(formatUsd(stats.totalCostUsd)) · \(formatCompactTokens(stats.totalTokens)) tok"
    }

    /// Compact Medium (4x2) stats strip: `Today $0.42 · 1.2M tok · 68% cache`.
    public static func formatMediumStatsLine(_ stats: SummaryStats) -> String {
        "Today \(formatUsd(stats.totalCostUsd)) · \(formatCompactTokens(stats.totalTokens)) tok · \(formatPercent(stats.cacheHitRate)) cache"
    }

    private static func formatScaled(_ value: Double, suffix: String) -> String {
        if value >= 100.0 {
            return String(format: "%.0f", locale: posixLocale, value) + suffix
        }
        let formatted = String(format: "%.1f", locale: posixLocale, value)
        if formatted.hasSuffix(".0") {
            return String(formatted.dropLast(2)) + suffix
        }
        return formatted + suffix
    }
}

public enum WidgetDeepLinks {
    public static let threadsURL = URL(string: "\(HextrailWidgetConfigKeys.urlScheme)://threads")!
    public static let pairURL = URL(string: "\(HextrailWidgetConfigKeys.urlScheme)://pair")!

    /// Builds `t3app://thread/<id>` with safe URL path encoding.
    public static func threadURL(id: String) -> URL {
        let trimmed = id.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty,
              let encoded = trimmed.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed),
              !encoded.contains("/"),
              let url = URL(string: "\(HextrailWidgetConfigKeys.urlScheme)://thread/\(encoded)") else {
            return threadsURL
        }
        return url
    }
}

// MARK: - Shared App Group Config + Keychain Token Store

public struct WidgetConfig: Sendable {
    public let tsUrl: URL
    public let lanUrl: URL?
    public let spkiFingerprint: String?
    public let hostName: String?
    public let widgetToken: String
}

public final class WidgetKeychainStore: Sendable {
    private let service: String
    private let account: String
    private let accessGroup: String?

    public init(
        service: String = HextrailWidgetConfigKeys.keychainService,
        account: String = HextrailWidgetConfigKeys.keychainTokenAccount,
        accessGroup: String? = nil
    ) {
        self.service = service
        self.account = account
        self.accessGroup = Self.normalizeAccessGroup(accessGroup)
    }

    public static func resolvedAccessGroup(from bundle: Bundle = .main) -> String? {
        guard let raw = bundle.object(forInfoDictionaryKey: HextrailWidgetConfigKeys.keychainAccessGroupInfoPlistKey) as? String else {
            return nil
        }
        return normalizeAccessGroup(raw)
    }

    private static func normalizeAccessGroup(_ raw: String?) -> String? {
        guard let trimmed = raw?.trimmingCharacters(in: .whitespacesAndNewlines),
              !trimmed.isEmpty,
              !trimmed.contains("$(") else {
            return nil
        }
        return trimmed
    }

    public func readWidgetToken() -> String? {
        var query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
            kSecReturnData as String: true,
            kSecMatchLimit as String: kSecMatchLimitOne,
        ]
        if let accessGroup, !accessGroup.isEmpty {
            query[kSecAttrAccessGroup as String] = accessGroup
        }

        var result: AnyObject?
        let status = SecItemCopyMatching(query as CFDictionary, &result)
        guard status == errSecSuccess,
              let data = result as? Data,
              let token = String(data: data, encoding: .utf8)?
                .trimmingCharacters(in: .whitespacesAndNewlines),
              !token.isEmpty else {
            return nil
        }
        return token
    }
}

public final class WidgetSharedStore: @unchecked Sendable {
    private let defaults: UserDefaults?
    private let keychain: WidgetKeychainStore

    public init(
        appGroupId: String = HextrailWidgetConfigKeys.appGroupId,
        keychain: WidgetKeychainStore = WidgetKeychainStore(
            accessGroup: WidgetKeychainStore.resolvedAccessGroup()
        )
    ) {
        self.defaults = UserDefaults(suiteName: appGroupId)
        self.keychain = keychain
    }

    public func loadConfig() -> WidgetConfig? {
        guard let defaults else { return nil }
        if defaults.bool(forKey: HextrailWidgetConfigKeys.authFailed) {
            return nil
        }
        guard let rawTs = defaults.string(forKey: HextrailWidgetConfigKeys.tsUrl),
              let tsUrl = Self.validatedHttpsURL(rawTs),
              let token = keychain.readWidgetToken() else {
            return nil
        }
        let lanUrl = defaults
            .string(forKey: HextrailWidgetConfigKeys.lanUrl)
            .flatMap(Self.validatedHttpsURL)
        let spki = defaults.string(forKey: HextrailWidgetConfigKeys.spkiFp)
        let hostName = defaults.string(forKey: HextrailWidgetConfigKeys.hostName)

        return WidgetConfig(
            tsUrl: tsUrl,
            lanUrl: lanUrl,
            spkiFingerprint: spki,
            hostName: hostName,
            widgetToken: token
        )
    }

    public func loadCachedSummary() -> (summary: SummaryResponse, lastFetchedAt: Date)? {
        guard let defaults else { return nil }
        guard !defaults.bool(forKey: HextrailWidgetConfigKeys.authFailed) else { return nil }
        guard let rawJson = defaults.string(forKey: HextrailWidgetConfigKeys.lastSummaryJson),
              let data = rawJson.data(using: .utf8),
              let decoded = try? JSONDecoder().decode(SummaryResponse.self, from: data) else {
            return nil
        }
        let ms = defaults.double(forKey: HextrailWidgetConfigKeys.lastFetchedAtMs)
        guard ms > 0 else { return nil }
        return (decoded, Date(timeIntervalSince1970: ms / 1000.0))
    }

    public func loadETag() -> String? {
        defaults?.string(forKey: HextrailWidgetConfigKeys.etag)
    }

    public func saveSummary(_ summary: SummaryResponse, etag: String?, fetchedAt: Date) {
        guard let defaults else { return }
        if let data = try? JSONEncoder().encode(summary),
           let json = String(data: data, encoding: .utf8) {
            defaults.set(json, forKey: HextrailWidgetConfigKeys.lastSummaryJson)
        }
        if let etag, !etag.isEmpty {
            defaults.set(etag, forKey: HextrailWidgetConfigKeys.etag)
        }
        defaults.set(summary.host.name, forKey: HextrailWidgetConfigKeys.hostName)
        defaults.set(fetchedAt.timeIntervalSince1970 * 1000.0, forKey: HextrailWidgetConfigKeys.lastFetchedAtMs)
        defaults.set(false, forKey: HextrailWidgetConfigKeys.authFailed)
    }

    public func touchNotModified(etag: String?, fetchedAt: Date) {
        guard let defaults else { return }
        if let etag, !etag.isEmpty {
            defaults.set(etag, forKey: HextrailWidgetConfigKeys.etag)
        }
        defaults.set(fetchedAt.timeIntervalSince1970 * 1000.0, forKey: HextrailWidgetConfigKeys.lastFetchedAtMs)
        defaults.set(false, forKey: HextrailWidgetConfigKeys.authFailed)
    }

    /// Fail closed on 401/403: clear cached thread items & ETag and require re-pairing.
    public func markAuthFailed() {
        guard let defaults else { return }
        defaults.removeObject(forKey: HextrailWidgetConfigKeys.lastSummaryJson)
        defaults.removeObject(forKey: HextrailWidgetConfigKeys.etag)
        defaults.removeObject(forKey: HextrailWidgetConfigKeys.lastFetchedAtMs)
        defaults.set(true, forKey: HextrailWidgetConfigKeys.authFailed)
    }

    public func cachedHostName() -> String {
        defaults?.string(forKey: HextrailWidgetConfigKeys.hostName) ?? "Host"
    }

    private static func validatedHttpsURL(_ raw: String) -> URL? {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let url = URL(string: trimmed),
              url.scheme?.lowercased() == "https",
              url.host != nil else {
            return nil
        }
        return url
    }
}
