import CryptoKit
import Foundation
import Security

// Foundation-only on purpose: this file has no Expo dependency, so it can be compiled and
// exercised on macOS without Xcode (see README.md).

enum PinnedTransportError: LocalizedError {
  case invalidFingerprint
  case invalidRequest(String)
  case spkiMismatch
  case network(String)

  var errorDescription: String? {
    switch self {
    case .invalidFingerprint: return "Invalid SPKI fingerprint"
    case let .invalidRequest(message): return message
    case .spkiMismatch: return "SPKI fingerprint mismatch"
    case let .network(message): return message
    }
  }

  var code: String {
    switch self {
    case .invalidFingerprint, .invalidRequest: return "ERR_INVALID_REQUEST"
    case .spkiMismatch: return "ERR_SPKI_MISMATCH"
    case .network: return "ERR_NETWORK"
    }
  }
}

struct PinnedResponse {
  let status: Int
  let headers: [String: String]
  let body: String
}

/// Trusts exactly one server key: the leaf whose DER SubjectPublicKeyInfo hashes to the
/// fingerprint received out of band in the pairing QR code. System CAs are not consulted.
struct SpkiPin {
  private let expected: [UInt8]

  init(_ fingerprint: String) throws {
    let pattern = "^sha256:[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$"
    guard fingerprint.range(of: pattern, options: .regularExpression) != nil else {
      throw PinnedTransportError.invalidFingerprint
    }
    expected = Array(fingerprint.utf8)
  }

  func matches(_ certificate: SecCertificate) -> Bool {
    guard let spki = Self.subjectPublicKeyInfo(SecCertificateCopyData(certificate) as Data) else {
      return false
    }
    let digest = Data(SHA256.hash(data: spki)).base64EncodedString()
      .replacingOccurrences(of: "+", with: "-")
      .replacingOccurrences(of: "/", with: "_")
      .replacingOccurrences(of: "=", with: "")
    let actual = Array("sha256:\(digest)".utf8)
    guard actual.count == expected.count else { return false }
    return zip(actual, expected).reduce(UInt8(0)) { $0 | ($1.0 ^ $1.1) } == 0
  }

  /// Checks the pin, then validity dates, with the pinned leaf as its own trust anchor.
  /// The hostname is not checked: the pin already identifies the host key itself.
  func evaluate(_ trust: SecTrust) -> (trusted: Bool, mismatch: Bool) {
    guard let chain = SecTrustCopyCertificateChain(trust) as? [SecCertificate],
          let leaf = chain.first, matches(leaf) else {
      return (false, true)
    }
    SecTrustSetPolicies(trust, SecPolicyCreateBasicX509())
    SecTrustSetAnchorCertificates(trust, [leaf] as CFArray)
    return (SecTrustEvaluateWithError(trust, nil), false)
  }

  /// Returns the raw SubjectPublicKeyInfo from an X.509 certificate, for any key type.
  static func subjectPublicKeyInfo(_ der: Data) -> Data? {
    let bytes = [UInt8](der)
    guard let certificate = element(bytes, at: 0), certificate.tag == 0x30,
          let tbs = element(bytes, at: certificate.content), tbs.tag == 0x30 else { return nil }
    var offset = tbs.content
    // Optional [0] version, then serialNumber, signature, issuer, validity, subject.
    if let version = element(bytes, at: offset), version.tag == 0xA0 { offset = version.end }
    for _ in 0..<5 {
      guard let field = element(bytes, at: offset) else { return nil }
      offset = field.end
    }
    guard let spki = element(bytes, at: offset), spki.tag == 0x30, spki.end <= tbs.end else { return nil }
    return Data(bytes[offset..<spki.end])
  }

  private static func element(_ bytes: [UInt8], at start: Int) -> (tag: UInt8, content: Int, end: Int)? {
    guard start >= 0, start + 2 <= bytes.count else { return nil }
    var content = start + 2
    var length = Int(bytes[start + 1])
    if length >= 0x80 {
      let count = length & 0x7F
      guard (1...4).contains(count), content + count <= bytes.count else { return nil }
      length = bytes[content..<(content + count)].reduce(0) { $0 << 8 | Int($1) }
      content += count
    }
    guard length <= bytes.count - content else { return nil }
    return (bytes[start], content, content + length)
  }
}

/// SPKI-pinned HTTPS requests and WebSockets for one paired host key.
final class PinnedSession: NSObject, URLSessionWebSocketDelegate {
  struct SocketHandlers {
    let onOpen: () -> Void
    let onMessage: (String) -> Void
    let onClose: (Int, String) -> Void
  }

  /// Lets a completion handler refer to its own task. Written once, before the task starts.
  private final class TaskRef: @unchecked Sendable {
    var id = 0
  }

  private let pin: SpkiPin
  private let lock = NSLock()
  private var mismatchedTasks = Set<Int>()
  private var sockets: [Int: SocketHandlers] = [:]
  private lazy var session: URLSession = {
    let config = URLSessionConfiguration.ephemeral
    config.requestCachePolicy = .reloadIgnoringLocalCacheData
    config.httpShouldSetCookies = false
    config.timeoutIntervalForRequest = 30
    return URLSession(configuration: config, delegate: self, delegateQueue: nil)
  }()

  init(fingerprint: String) throws {
    pin = try SpkiPin(fingerprint)
  }

  func invalidate() {
    session.invalidateAndCancel()
  }

  func request(
    url: String,
    method: String,
    headers: [String: String],
    body: String?,
    completion: @escaping (Result<PinnedResponse, PinnedTransportError>) -> Void
  ) throws -> URLSessionTask {
    var request = try Self.makeRequest(url: url, scheme: "https", headers: headers)
    request.httpMethod = method
    request.httpBody = body?.data(using: .utf8)

    let taskRef = TaskRef()
    let task = session.dataTask(with: request) { [weak self] data, response, error in
      let mismatch = self?.takeMismatch(taskRef.id) ?? false
      guard error == nil, let http = response as? HTTPURLResponse else {
        completion(.failure(mismatch ? .spkiMismatch : .network(error?.localizedDescription ?? "Request failed")))
        return
      }
      var headers: [String: String] = [:]
      for (name, value) in http.allHeaderFields {
        headers["\(name)"] = "\(value)"
      }
      completion(.success(PinnedResponse(
        status: http.statusCode,
        headers: headers,
        body: String(decoding: data ?? Data(), as: UTF8.self)
      )))
    }
    taskRef.id = task.taskIdentifier
    task.resume()
    return task
  }

  func openSocket(
    url: String,
    headers: [String: String],
    handlers: SocketHandlers
  ) throws -> URLSessionWebSocketTask {
    let task = session.webSocketTask(with: try Self.makeRequest(url: url, scheme: "wss", headers: headers))
    // Replay batches can exceed the 1 MiB default.
    task.maximumMessageSize = 16 * 1024 * 1024
    lock.withLock { sockets[task.taskIdentifier] = handlers }
    task.resume()
    receive(task)
    return task
  }

  private static func makeRequest(url: String, scheme: String, headers: [String: String]) throws -> URLRequest {
    guard let parsed = URL(string: url), parsed.scheme?.lowercased() == scheme, parsed.host != nil else {
      throw PinnedTransportError.invalidRequest("URL must use \(scheme)://")
    }
    var request = URLRequest(url: parsed)
    for (name, value) in headers {
      request.setValue(value, forHTTPHeaderField: name)
    }
    return request
  }

  private func receive(_ task: URLSessionWebSocketTask) {
    task.receive { [weak self, weak task] result in
      // Failures arrive again, with the close code, in didClose or didComplete.
      guard let self, let task, case let .success(message) = result else { return }
      if case let .string(text) = message {
        self.lock.withLock { self.sockets[task.taskIdentifier] }?.onMessage(text)
      }
      self.receive(task)
    }
  }

  private func takeMismatch(_ taskId: Int) -> Bool {
    lock.withLock { mismatchedTasks.remove(taskId) != nil }
  }

  // MARK: URLSessionDelegate

  func urlSession(
    _ session: URLSession,
    task: URLSessionTask,
    didReceive challenge: URLAuthenticationChallenge,
    completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void
  ) {
    guard challenge.protectionSpace.authenticationMethod == NSURLAuthenticationMethodServerTrust,
          let trust = challenge.protectionSpace.serverTrust else {
      completionHandler(.performDefaultHandling, nil)
      return
    }
    let verdict = pin.evaluate(trust)
    if verdict.trusted {
      completionHandler(.useCredential, URLCredential(trust: trust))
      return
    }
    if verdict.mismatch {
      lock.withLock { _ = mismatchedTasks.insert(task.taskIdentifier) }
    }
    completionHandler(.cancelAuthenticationChallenge, nil)
  }

  /// Never forward bearer tokens or DPoP proofs to another location.
  func urlSession(
    _ session: URLSession,
    task: URLSessionTask,
    willPerformHTTPRedirection response: HTTPURLResponse,
    newRequest request: URLRequest,
    completionHandler: @escaping (URLRequest?) -> Void
  ) {
    completionHandler(nil)
  }

  func urlSession(
    _ session: URLSession,
    webSocketTask: URLSessionWebSocketTask,
    didOpenWithProtocol protocol: String?
  ) {
    lock.withLock { sockets[webSocketTask.taskIdentifier] }?.onOpen()
  }

  func urlSession(
    _ session: URLSession,
    webSocketTask: URLSessionWebSocketTask,
    didCloseWith closeCode: URLSessionWebSocketTask.CloseCode,
    reason: Data?
  ) {
    let text = reason.map { String(decoding: $0, as: UTF8.self) } ?? ""
    lock.withLock { sockets.removeValue(forKey: webSocketTask.taskIdentifier) }?
      .onClose(closeCode.rawValue, text)
  }

  func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
    guard let handlers = lock.withLock({ sockets.removeValue(forKey: task.taskIdentifier) }) else { return }
    let reason: String
    if takeMismatch(task.taskIdentifier) {
      reason = "SPKI fingerprint mismatch"
    } else if let http = task.response as? HTTPURLResponse, http.statusCode != 101 {
      reason = "WebSocket upgrade failed with HTTP \(http.statusCode)"
    } else {
      reason = error?.localizedDescription ?? "Connection closed"
    }
    handlers.onClose(1006, reason)
  }
}
