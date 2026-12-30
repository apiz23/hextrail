import ExpoModulesCore
import Foundation

private let openEvent = "onSocketOpen"
private let messageEvent = "onSocketMessage"
private let closeEvent = "onSocketClose"

public final class HextrailPinnedTransportModule: Module {
  private let lock = NSLock()
  private var sessions: [String: PinnedSession] = [:]
  private var requests: [String: URLSessionTask] = [:]
  private var sockets: [String: URLSessionWebSocketTask] = [:]

  public func definition() -> ModuleDefinition {
    Name("HextrailPinnedTransport")

    Events(openEvent, messageEvent, closeEvent)

    AsyncFunction("request") { (requestId: String, url: String, method: String, headers: [String: String], body: String?, spkiFp: String, promise: Promise) in
      do {
        let task = try self.session(for: spkiFp).request(url: url, method: method, headers: headers, body: body) { [weak self] result in
          self?.lock.withLock { _ = self?.requests.removeValue(forKey: requestId) }
          switch result {
          case let .success(response):
            promise.resolve([
              "status": response.status,
              "headers": response.headers,
              "body": response.body
            ] as [String: Any])
          case let .failure(error):
            promise.reject(error.code, error.localizedDescription)
          }
        }
        self.lock.withLock {
          // A request that already finished must not be stored again.
          if task.state != .completed { self.requests[requestId] = task }
        }
      } catch let error as PinnedTransportError {
        promise.reject(error.code, error.localizedDescription)
      }
    }

    Function("cancelRequest") { (requestId: String) in
      self.lock.withLock { self.requests.removeValue(forKey: requestId) }?.cancel()
    }

    Function("openSocket") { (socketId: String, url: String, headers: [String: String], spkiFp: String) in
      let handlers = PinnedSession.SocketHandlers(
        onOpen: { [weak self] in
          self?.sendEvent(openEvent, ["socketId": socketId])
        },
        onMessage: { [weak self] text in
          self?.sendEvent(messageEvent, ["socketId": socketId, "data": text])
        },
        onClose: { [weak self] code, reason in
          self?.lock.withLock { _ = self?.sockets.removeValue(forKey: socketId) }
          self?.sendEvent(closeEvent, ["socketId": socketId, "code": code, "reason": reason])
        }
      )
      let task = try self.session(for: spkiFp).openSocket(url: url, headers: headers, handlers: handlers)
      self.lock.withLock { self.sockets[socketId] = task }
    }

    Function("sendSocket") { (socketId: String, data: String) -> Bool in
      guard let task = self.lock.withLock({ self.sockets[socketId] }) else { return false }
      task.send(.string(data)) { _ in }
      return true
    }

    Function("closeSocket") { (socketId: String, code: Int, reason: String) in
      self.lock.withLock { self.sockets[socketId] }?
        .cancel(with: .init(rawValue: code) ?? .normalClosure, reason: reason.data(using: .utf8))
    }

    OnDestroy {
      self.lock.withLock {
        self.sessions.values.forEach { $0.invalidate() }
        self.sessions.removeAll()
        self.requests.removeAll()
        self.sockets.removeAll()
      }
    }
  }

  private func session(for spkiFp: String) throws -> PinnedSession {
    try lock.withLock {
      if let existing = sessions[spkiFp] { return existing }
      let created = try PinnedSession(fingerprint: spkiFp)
      sessions[spkiFp] = created
      return created
    }
  }
}
