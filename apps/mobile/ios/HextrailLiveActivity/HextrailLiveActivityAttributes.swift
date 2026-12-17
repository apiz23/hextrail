import ActivityKit
import Foundation

/// ActivityKit attributes for Hextrail's **monitor-only** Live Activity.
///
/// Lock-screen security contract:
/// - Contains ONLY a sanitized host display label and aggregate status counts.
/// - Never stores or displays thread titles, code snippets, filesystem paths,
///   raw shell commands, repository/branch names, raw prompts, or auth tokens.
@available(iOS 16.2, *)
public struct HextrailLiveActivityAttributes: ActivityAttributes {
    public struct ContentState: Codable, Hashable, Sendable {
        public var waitingApproval: Int
        public var running: Int
        public var error: Int
        public var idle: Int
        public var hostOnline: Bool
        public var updatedAt: Date
        public var stale: Bool

        public init(
            waitingApproval: Int,
            running: Int,
            error: Int,
            idle: Int,
            hostOnline: Bool,
            updatedAt: Date,
            stale: Bool = false
        ) {
            self.waitingApproval = max(0, waitingApproval)
            self.running = max(0, running)
            self.error = max(0, error)
            self.idle = max(0, idle)
            self.hostOnline = hostOnline
            self.updatedAt = updatedAt
            self.stale = stale
        }
    }

    /// Lock-screen-safe host display label (for example `ocgt-mbp`).
    public let hostName: String

    public init(hostName: String) {
        self.hostName = LiveActivitySanitizer.sanitizeHostName(hostName)
    }
}

public enum LiveActivitySanitizer {
    /// Removes control characters/newlines and caps length so host labels remain lock-screen safe.
    public static func sanitizeHostName(_ raw: String, maxLength: Int = 32) -> String {
        let cleaned = raw
            .replacingOccurrences(of: "\r", with: " ")
            .replacingOccurrences(of: "\n", with: " ")
            .replacingOccurrences(of: "\t", with: " ")
            .trimmingCharacters(in: .whitespacesAndNewlines)

        guard !cleaned.isEmpty else {
            return "Host"
        }
        guard cleaned.count > maxLength, maxLength > 1 else {
            return cleaned
        }
        let endIndex = cleaned.index(cleaned.startIndex, offsetBy: maxLength - 1)
        return String(cleaned[..<endIndex]) + "…"
    }
}
