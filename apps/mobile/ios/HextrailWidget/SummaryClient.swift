import CryptoKit
import Foundation
import Security

/// Lightweight `GET /api/summary` client for the iOS WidgetKit extension.
///
/// Security properties:
/// - Uses only the scoped `status:read` Bearer token from the shared Keychain.
/// - Requires HTTPS (`https://`) endpoints and never sends an `Origin` header.
/// - Supports `ETag` / `If-None-Match` (`304 Not Modified`) to minimize battery & bandwidth.
/// - Caps accepted response payload size (`<= 2048` bytes; daemon enforces `< 1536` bytes).
/// - Fails closed on missing token or HTTP `401`/`403` (clears cached thread data).
public final class SummaryClient: Sendable {
    private static let maxSummaryBodyBytes = 2048
    private static let lanTimeoutSeconds: TimeInterval = 2.5
    private static let tailscaleTimeoutSeconds: TimeInterval = 7.0

    private let store: WidgetSharedStore

    public init(store: WidgetSharedStore = WidgetSharedStore()) {
        self.store = store
    }

    /// Fetches `/api/summary` (trying LAN briefly if configured, then Tailscale) and returns
    /// a `WidgetSnapshot` suitable for rendering in a WidgetKit timeline.
    public func fetchSnapshot(now: Date = Date()) async -> WidgetSnapshot {
        guard let config = store.loadConfig() else {
            return .unconfigured(hostName: store.cachedHostName())
        }

        let cached = store.loadCachedSummary()
        let etag = store.loadETag()
        let endpoints: [(url: URL, timeout: TimeInterval)] = buildEndpoints(config: config)

        var sawConnectionRefused = false

        for endpoint in endpoints {
            let outcome = await requestSummary(
                baseUrl: endpoint.url,
                token: config.widgetToken,
                spkiFingerprint: config.spkiFingerprint,
                etag: etag,
                timeout: endpoint.timeout,
                now: now
            )

            switch outcome {
            case let .fresh(summary, newEtag):
                store.saveSummary(summary, etag: newEtag, fetchedAt: now)
                return WidgetSnapshot(
                    summary: summary,
                    fallbackHostName: summary.host.name,
                    lastFetchedAt: now,
                    connectionRefused: false,
                    authRequired: false
                )

            case let .notModified(newEtag):
                store.touchNotModified(etag: newEtag, fetchedAt: now)
                if let cached {
                    return WidgetSnapshot(
                        summary: cached.summary,
                        fallbackHostName: cached.summary.host.name,
                        lastFetchedAt: now,
                        connectionRefused: false,
                        authRequired: false
                    )
                }
                // Edge case: 304 without local cache; retry next endpoint or fall back cleanly.
                continue

            case .unauthorized:
                // Fail closed immediately; do not fall back to another URL or show cached threads.
                store.markAuthFailed()
                return .unconfigured(hostName: config.hostName ?? store.cachedHostName())

            case .connectionRefused:
                sawConnectionRefused = true
                continue

            case .transientFailure:
                continue
            }
        }

        // All endpoints failed. Degrade to stale (2-15m) or Host Asleep (connection refused / >=15m).
        if sawConnectionRefused {
            return .hostAsleep(
                cached: cached?.summary,
                fallbackHostName: config.hostName ?? store.cachedHostName(),
                lastFetchedAt: cached?.lastFetchedAt
            )
        }

        if let cached {
            return WidgetSnapshot(
                summary: cached.summary,
                fallbackHostName: config.hostName ?? cached.summary.host.name,
                lastFetchedAt: cached.lastFetchedAt,
                connectionRefused: false,
                authRequired: false
            )
        }

        return .hostAsleep(
            cached: nil,
            fallbackHostName: config.hostName ?? store.cachedHostName(),
            lastFetchedAt: nil
        )
    }

    // MARK: - Private Request Logic

    private enum FetchOutcome {
        case fresh(SummaryResponse, String?)
        case notModified(String?)
        case unauthorized
        case connectionRefused
        case transientFailure
    }

    private func buildEndpoints(config: WidgetConfig) -> [(url: URL, timeout: TimeInterval)] {
        var list: [(URL, TimeInterval)] = []
        if let lanUrl = config.lanUrl {
            list.append((lanUrl, Self.lanTimeoutSeconds))
        }
        list.append((config.tsUrl, Self.tailscaleTimeoutSeconds))
        return list
    }

    private func requestSummary(
        baseUrl: URL,
        token: String,
        spkiFingerprint: String?,
        etag: String?,
        timeout: TimeInterval,
        now: Date
    ) async -> FetchOutcome {
        guard let summaryUrl = makeSummaryURL(from: baseUrl) else {
            return .transientFailure
        }

        var request = URLRequest(url: summaryUrl, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: timeout)
        request.httpMethod = "GET"
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        if let etag, !etag.isEmpty {
            request.setValue(etag, forHTTPHeaderField: "If-None-Match")
        }
        // Explicitly ensure no Origin header is sent (agentd rejects requests with Origin).
        request.setValue(nil, forHTTPHeaderField: "Origin")

        let sessionConfig = URLSessionConfiguration.ephemeral
        sessionConfig.timeoutIntervalForRequest = timeout
        sessionConfig.timeoutIntervalForResource = timeout
        sessionConfig.waitsForConnectivity = false
        sessionConfig.httpShouldSetCookies = false
        sessionConfig.httpCookieAcceptPolicy = .never

        let delegate = SpkiPinningSessionDelegate(expectedSpkiFingerprint: spkiFingerprint)
        let session = URLSession(configuration: sessionConfig, delegate: delegate, delegateQueue: nil)
        defer { session.finishTasksAndInvalidate() }

        do {
            let (data, response) = try await session.data(for: request)
            guard let http = response as? HTTPURLResponse else {
                return .transientFailure
            }

            let responseEtag = http.value(forHTTPHeaderField: "ETag")

            switch http.statusCode {
            case 200:
                guard data.count <= Self.maxSummaryBodyBytes else {
                    return .transientFailure
                }
                guard let decoded = try? JSONDecoder().decode(SummaryResponse.self, from: data) else {
                    return .transientFailure
                }
                return .fresh(decoded, responseEtag)

            case 304:
                return .notModified(responseEtag)

            case 401, 403:
                return .unauthorized

            default:
                return .transientFailure
            }
        } catch let error as URLError {
            switch error.code {
            case .cannotConnectToHost, .networkConnectionLost, .notConnectedToInternet, .cannotFindHost, .dnsLookupFailed:
                return .connectionRefused
            default:
                return .transientFailure
            }
        } catch {
            return .transientFailure
        }
    }

    private func makeSummaryURL(from baseUrl: URL) -> URL? {
        var components = URLComponents(url: baseUrl, resolvingAgainstBaseURL: false)
        guard components?.scheme?.lowercased() == "https" else {
            return nil
        }
        let basePath = (components?.path ?? "").trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        components?.path = basePath.isEmpty ? "/api/summary" : "/\(basePath)/api/summary"
        components?.query = nil
        components?.fragment = nil
        return components?.url
    }
}

// MARK: - SPKI Pinning Session Delegate

/// Verifies the server leaf certificate's DER SubjectPublicKeyInfo SHA-256 fingerprint
/// (`sha256:<base64url>`) when configured from QR pairing.
///
/// Follow-up note: verify against live `agentd start --tls` self-signed ECDSA P-256 certs
/// once native Expo prebuild is enabled. Fails closed on any fingerprint mismatch.
private final class SpkiPinningSessionDelegate: NSObject, URLSessionDelegate, Sendable {
    // ASN.1 DER SubjectPublicKeyInfo header for ECDSA P-256 uncompressed public keys (65 bytes)
    // matching `agentd tls init` (`@hextrail/crypto` `generateTlsMaterial`).
    private static let ecP256SpkiHeader: [UInt8] = [
        0x30, 0x59, 0x30, 0x13, 0x06, 0x07, 0x2A, 0x86,
        0x48, 0xCE, 0x3D, 0x02, 0x01, 0x06, 0x08, 0x2A,
        0x86, 0x48, 0xCE, 0x3D, 0x03, 0x01, 0x07, 0x03,
        0x42, 0x00,
    ]

    private let expectedFingerprint: String?

    init(expectedSpkiFingerprint: String?) {
        let normalized = expectedSpkiFingerprint?
            .trimmingCharacters(in: .whitespacesAndNewlines)
        self.expectedFingerprint = (normalized?.hasPrefix("sha256:") == true) ? normalized : nil
    }

    func urlSession(
        _ session: URLSession,
        didReceive challenge: URLAuthenticationChallenge,
        completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void
    ) {
        guard challenge.protectionSpace.authenticationMethod == NSURLAuthenticationMethodServerTrust,
              let trust = challenge.protectionSpace.serverTrust else {
            completionHandler(.performDefaultHandling, nil)
            return
        }

        guard let expectedFingerprint else {
            // No SPKI pin configured: rely on strict system TLS validation (fail closed on self-signed).
            completionHandler(.performDefaultHandling, nil)
            return
        }

        guard let leafSpkiHash = computeLeafEcP256SpkiFingerprint(trust: trust),
              constantTimeEquals(leafSpkiHash, expectedFingerprint) else {
            completionHandler(.cancelAuthenticationChallenge, nil)
            return
        }

        completionHandler(.useCredential, URLCredential(trust: trust))
    }

    private func computeLeafEcP256SpkiFingerprint(trust: SecTrust) -> String? {
        guard let chain = SecTrustCopyCertificateChain(trust) as? [SecCertificate],
              let leaf = chain.first,
              let publicKey = SecCertificateCopyKey(leaf),
              let rawKeyData = SecKeyCopyExternalRepresentation(publicKey, nil) as Data?,
              rawKeyData.count == 65,
              rawKeyData.first == 0x04 else {
            return nil
        }

        var spkiDer = Data(Self.ecP256SpkiHeader)
        spkiDer.append(rawKeyData)
        let digest = SHA256.hash(data: spkiDer)
        let b64url = Data(digest)
            .base64EncodedString()
            .replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
        return "sha256:\(b64url)"
    }

    private func constantTimeEquals(_ a: String, _ b: String) -> Bool {
        let lhs = Array(a.utf8)
        let rhs = Array(b.utf8)
        guard lhs.count == rhs.count else { return false }
        var diff: UInt8 = 0
        for i in 0..<lhs.count {
            diff |= lhs[i] ^ rhs[i]
        }
        return diff == 0
    }
}
