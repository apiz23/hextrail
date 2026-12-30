import Foundation

public enum LiveActivityThresholds {
    public static let staleAfterSeconds: TimeInterval = 2 * 60     // 2 minutes
    public static let asleepAfterSeconds: TimeInterval = 15 * 60   // 15 minutes
}

public enum LiveActivityFreshness: Equatable, Sendable {
    case fresh
    case stale
    case asleep
}

public enum LiveActivityTone: Equatable, Sendable {
    case warning
    case running
    case error
    case idle
    case muted
}

public struct LiveActivityHero: Equatable, Sendable {
    public let text: String
    public let tone: LiveActivityTone
    public let showPausedIndicator: Bool
    public let allowRunningAnimation: Bool

    public init(
        text: String,
        tone: LiveActivityTone,
        showPausedIndicator: Bool,
        allowRunningAnimation: Bool
    ) {
        self.text = text
        self.tone = tone
        self.showPausedIndicator = showPausedIndicator
        self.allowRunningAnimation = allowRunningAnimation
    }
}

public enum LiveActivityDeepLinks {
    public static let urlScheme = "t3app"
    public static let threadsURL = URL(string: "\(urlScheme)://threads")!
    public static let pairURL = URL(string: "\(urlScheme)://pair")!
}

@available(iOS 16.2, *)
public extension HextrailLiveActivityAttributes.ContentState {
    func freshness(at now: Date = Date()) -> LiveActivityFreshness {
        if !hostOnline {
            return .asleep
        }
        let age = max(0, now.timeIntervalSince(updatedAt))
        if age >= LiveActivityThresholds.asleepAfterSeconds {
            return .asleep
        }
        if stale || age >= LiveActivityThresholds.staleAfterSeconds {
            return .stale
        }
        return .fresh
    }

    func hero(at now: Date = Date()) -> LiveActivityHero {
        let state = freshness(at: now)
        switch state {
        case .asleep:
            return LiveActivityHero(
                text: "HOST ASLEEP",
                tone: .muted,
                showPausedIndicator: false,
                allowRunningAnimation: false
            )
        case .fresh, .stale:
            let isStale = (state == .stale)
            if waitingApproval > 0 {
                return LiveActivityHero(
                    text: "\(waitingApproval) NEEDS APPROVAL",
                    tone: isStale ? .muted : .warning,
                    showPausedIndicator: isStale,
                    allowRunningAnimation: false
                )
            }
            if running > 0 {
                return LiveActivityHero(
                    text: "\(running) RUNNING",
                    tone: isStale ? .muted : .running,
                    showPausedIndicator: isStale,
                    allowRunningAnimation: !isStale
                )
            }
            if error > 0 {
                let label = error == 1 ? "1 ERROR" : "\(error) ERRORS"
                return LiveActivityHero(
                    text: label,
                    tone: isStale ? .muted : .error,
                    showPausedIndicator: isStale,
                    allowRunningAnimation: false
                )
            }
            return LiveActivityHero(
                text: "ALL IDLE",
                tone: isStale ? .muted : .idle,
                showPausedIndicator: isStale,
                allowRunningAnimation: false
            )
        }
    }

    func compactSummaryLabel(at now: Date = Date()) -> String {
        if freshness(at: now) == .asleep {
            return "ZZZ"
        }
        if waitingApproval > 0 {
            return "\(waitingApproval) APR"
        }
        if running > 0 {
            return "\(running) RUN"
        }
        if error > 0 {
            return "\(error) ERR"
        }
        return "IDLE"
    }

    func compactSymbolName(at now: Date = Date()) -> String {
        switch freshness(at: now) {
        case .asleep:
            return "moon.zzz.fill"
        case .stale:
            return "pause.fill"
        case .fresh:
            if waitingApproval > 0 {
                return "exclamationmark.circle.fill"
            }
            if running > 0 {
                return "bolt.fill"
            }
            if error > 0 {
                return "xmark.octagon.fill"
            }
            return "checkmark.circle.fill"
        }
    }

    func lastSeenText(at now: Date = Date()) -> String {
        let ageSeconds = max(0, Int(now.timeIntervalSince(updatedAt)))
        let state = freshness(at: now)
        if ageSeconds < 60 && state == .fresh {
            return "Just now"
        }
        let minutes = max(1, ageSeconds / 60)
        if state == .fresh {
            return "\(minutes)m ago"
        }
        if minutes < 60 {
            return "Last seen \(minutes)m ago"
        }
        let hours = minutes / 60
        return "Last seen \(hours)h ago"
    }

    var primaryDeepLink: URL {
        LiveActivityDeepLinks.threadsURL
    }
}
