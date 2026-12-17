import ExpoModulesCore
import Foundation
import Security
#if canImport(WidgetKit)
import WidgetKit
#endif

private enum HextrailWidgetBridgeKeys {
  static let appGroupId = "group.dev.hextrail.mobile"
  static let keychainService = "dev.hextrail.mobile.widget"
  static let keychainTokenAccount = "hextrail.widget.token.v1"
  static let keychainAccessGroupInfoPlistKey = "HextrailWidgetKeychainAccessGroup"

  static let prefix = "hextrail.widget."
  static let tsUrl = "hextrail.widget.tsUrl"
  static let lanUrl = "hextrail.widget.lanUrl"
  static let hostName = "hextrail.widget.hostName"
  static let spkiFp = "hextrail.widget.spkiFp"
  static let etag = "hextrail.widget.etag"
  static let lastSummaryJson = "hextrail.widget.lastSummaryJson"
  static let lastFetchedAtMs = "hextrail.widget.lastFetchedAtMs"
  static let authFailed = "hextrail.widget.authFailed"
}

private enum HextrailWidgetBridgeError: LocalizedError {
  case invalidTsUrl
  case invalidLanUrl
  case invalidHostName
  case invalidSpkiFingerprint
  case invalidWidgetToken
  case appGroupUnavailable
  case keychainFailure(OSStatus)

  var errorDescription: String? {
    switch self {
    case .invalidTsUrl:
      return "Invalid tsUrl: expected a valid https:// URL without embedded credentials."
    case .invalidLanUrl:
      return "Invalid lanUrl: expected null or a valid https:// URL without embedded credentials."
    case .invalidHostName:
      return "Invalid hostName: must be a non-empty string."
    case .invalidSpkiFingerprint:
      return "Invalid spkiFp: expected canonical sha256:<base64url> SPKI fingerprint."
    case .invalidWidgetToken:
      return "Invalid widgetToken: must be a non-empty string."
    case .appGroupUnavailable:
      return "App Group UserDefaults unavailable for group.dev.hextrail.mobile."
    case let .keychainFailure(status):
      return "Keychain operation failed with OSStatus \(status)."
    }
  }
}

public final class HextrailWidgetBridgeModule: Module {
  public func definition() -> ModuleDefinition {
    Name("HextrailWidgetBridge")

    AsyncFunction("syncWidgetConfig") { (tsUrl: String, lanUrl: String?, hostName: String, spkiFp: String, widgetToken: String) in
      guard let validTsUrl = Self.validatedHttpsURL(tsUrl) else {
        throw HextrailWidgetBridgeError.invalidTsUrl
      }

      let validLanUrl: String?
      if let lanUrl {
        guard let parsedLanUrl = Self.validatedHttpsURL(lanUrl) else {
          throw HextrailWidgetBridgeError.invalidLanUrl
        }
        validLanUrl = parsedLanUrl
      } else {
        validLanUrl = nil
      }

      let validHostName = hostName.trimmingCharacters(in: .whitespacesAndNewlines)
      guard !validHostName.isEmpty else {
        throw HextrailWidgetBridgeError.invalidHostName
      }

      let validSpkiFp = spkiFp.trimmingCharacters(in: .whitespacesAndNewlines)
      guard Self.isValidSpkiFingerprint(validSpkiFp) else {
        throw HextrailWidgetBridgeError.invalidSpkiFingerprint
      }

      let validToken = widgetToken.trimmingCharacters(in: .whitespacesAndNewlines)
      guard !validToken.isEmpty else {
        throw HextrailWidgetBridgeError.invalidWidgetToken
      }

      let defaults = try Self.requireAppGroupDefaults()
      let accessGroup = Self.resolvedKeychainAccessGroup()

      try Self.writeWidgetToken(validToken, accessGroup: accessGroup)

      defaults.set(validTsUrl, forKey: HextrailWidgetBridgeKeys.tsUrl)
      if let validLanUrl {
        defaults.set(validLanUrl, forKey: HextrailWidgetBridgeKeys.lanUrl)
      } else {
        defaults.removeObject(forKey: HextrailWidgetBridgeKeys.lanUrl)
      }
      defaults.set(validHostName, forKey: HextrailWidgetBridgeKeys.hostName)
      defaults.set(validSpkiFp, forKey: HextrailWidgetBridgeKeys.spkiFp)
      defaults.set(false, forKey: HextrailWidgetBridgeKeys.authFailed)

      defaults.removeObject(forKey: HextrailWidgetBridgeKeys.lastSummaryJson)
      defaults.removeObject(forKey: HextrailWidgetBridgeKeys.etag)
      defaults.removeObject(forKey: HextrailWidgetBridgeKeys.lastFetchedAtMs)
    }

    AsyncFunction("clearWidgetConfig") {
      let accessGroup = Self.resolvedKeychainAccessGroup()
      try Self.deleteWidgetToken(accessGroup: accessGroup)

      let defaults = try Self.requireAppGroupDefaults()
      let explicitKeys = [
        HextrailWidgetBridgeKeys.tsUrl,
        HextrailWidgetBridgeKeys.lanUrl,
        HextrailWidgetBridgeKeys.hostName,
        HextrailWidgetBridgeKeys.spkiFp,
        HextrailWidgetBridgeKeys.etag,
        HextrailWidgetBridgeKeys.lastSummaryJson,
        HextrailWidgetBridgeKeys.lastFetchedAtMs,
        HextrailWidgetBridgeKeys.authFailed,
      ]
      for key in explicitKeys {
        defaults.removeObject(forKey: key)
      }
      for key in defaults.dictionaryRepresentation().keys where key.hasPrefix(HextrailWidgetBridgeKeys.prefix) {
        defaults.removeObject(forKey: key)
      }
    }

    AsyncFunction("reloadWidgets") {
      #if canImport(WidgetKit)
      WidgetCenter.shared.reloadAllTimelines()
      #endif
    }
  }

  private static func requireAppGroupDefaults() throws -> UserDefaults {
    guard let defaults = UserDefaults(suiteName: HextrailWidgetBridgeKeys.appGroupId) else {
      throw HextrailWidgetBridgeError.appGroupUnavailable
    }
    return defaults
  }

  private static func validatedHttpsURL(_ raw: String) -> String? {
    let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmed.isEmpty,
          let components = URLComponents(string: trimmed),
          components.scheme?.lowercased() == "https",
          let host = components.host,
          !host.isEmpty,
          components.user == nil,
          components.password == nil,
          components.url != nil else {
      return nil
    }
    return trimmed
  }

  private static func isValidSpkiFingerprint(_ value: String) -> Bool {
    guard value.hasPrefix("sha256:") else { return false }
    let bytes = Array(value.dropFirst("sha256:".count).utf8)
    guard bytes.count == 43 else { return false }
    let canonicalLast: Set<UInt8> = Set("AEIMQUYcgkosw048".utf8)
    guard canonicalLast.contains(bytes[42]) else { return false }
    return bytes.allSatisfy { byte in
      (byte >= UInt8(ascii: "A") && byte <= UInt8(ascii: "Z")) ||
        (byte >= UInt8(ascii: "a") && byte <= UInt8(ascii: "z")) ||
        (byte >= UInt8(ascii: "0") && byte <= UInt8(ascii: "9")) ||
        byte == UInt8(ascii: "_") || byte == UInt8(ascii: "-")
    }
  }

  private static func resolvedKeychainAccessGroup() -> String? {
    guard let raw = Bundle.main.object(forInfoDictionaryKey: HextrailWidgetBridgeKeys.keychainAccessGroupInfoPlistKey) as? String else {
      return nil
    }
    let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmed.isEmpty, !trimmed.contains("$(") else {
      return nil
    }
    return trimmed
  }

  private static func baseKeychainQuery(accessGroup: String?) -> [String: Any] {
    var query: [String: Any] = [
      kSecClass as String: kSecClassGenericPassword,
      kSecAttrService as String: HextrailWidgetBridgeKeys.keychainService,
      kSecAttrAccount as String: HextrailWidgetBridgeKeys.keychainTokenAccount,
    ]
    if let accessGroup {
      query[kSecAttrAccessGroup as String] = accessGroup
    }
    return query
  }

  private static func writeWidgetToken(_ token: String, accessGroup: String?) throws {
    guard let tokenData = token.data(using: .utf8) else {
      throw HextrailWidgetBridgeError.invalidWidgetToken
    }

    let query = baseKeychainQuery(accessGroup: accessGroup)
    let updateAttributes: [String: Any] = [
      kSecValueData as String: tokenData,
      kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
    ]

    let updateStatus = SecItemUpdate(query as CFDictionary, updateAttributes as CFDictionary)
    if updateStatus == errSecSuccess {
      return
    }
    if updateStatus != errSecItemNotFound {
      throw HextrailWidgetBridgeError.keychainFailure(updateStatus)
    }

    var addQuery = query
    addQuery[kSecValueData as String] = tokenData
    addQuery[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
    let addStatus = SecItemAdd(addQuery as CFDictionary, nil)
    guard addStatus == errSecSuccess else {
      throw HextrailWidgetBridgeError.keychainFailure(addStatus)
    }
  }

  private static func deleteWidgetToken(accessGroup: String?) throws {
    let query = baseKeychainQuery(accessGroup: accessGroup)
    let status = SecItemDelete(query as CFDictionary)
    guard status == errSecSuccess || status == errSecItemNotFound else {
      throw HextrailWidgetBridgeError.keychainFailure(status)
    }
  }
}
