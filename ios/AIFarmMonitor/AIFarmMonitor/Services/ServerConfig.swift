// AI Farm Monitor · 云端配置与令牌存储（纯云端 HTTPS）
// 云端地址存 UserDefaults；访问令牌仅存系统 Keychain（不落明文 plist）。
import Foundation
import Security

struct CloudServerConfig: Codable, Equatable {
    var baseURLString: String
    var defaultWorkspace: String
    var lastConnectedAt: Double?
}

enum ConfigStore {
    static let defaultCloudURL = "https://farm.dannyhsu.top"

    private static let cloudConfigKey = "aifarm.cloud.config.v1"
    private static let tokenService = "com.aifarm.monitor"
    private static let cloudTokenAccount = "cloud-console-token"

    // 历史遗留的本地只读监控配置键（启动时自动清理）
    private static let legacyLocalConfigKey = "aifarm.server.config.v1"
    private static let legacyLocalTokenAccount = "monitor-token"
    private static let legacyPlainTokenKeys = [
        "aifarm.monitor.token",
        "aifarm.server.token",
        "aifarm.server.token.v1",
        "monitorToken",
        "token"
    ]

    // MARK: 清理历史本地只读监控遗留项

    static func purgeLegacyLocalMonitorStorage() {
        let defaults = UserDefaults.standard
        defaults.removeObject(forKey: legacyLocalConfigKey)
        for key in legacyPlainTokenKeys {
            defaults.removeObject(forKey: key)
        }
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: tokenService,
            kSecAttrAccount as String: legacyLocalTokenAccount
        ]
        SecItemDelete(query as CFDictionary)
    }

    // MARK: 云端遥控台配置（HTTPS 强制 + Keychain 存储令牌）

    static func loadCloudConfig() -> CloudServerConfig? {
        guard let data = UserDefaults.standard.data(forKey: cloudConfigKey) else { return nil }
        return try? JSONDecoder().decode(CloudServerConfig.self, from: data)
    }

    static func saveCloudConfig(_ config: CloudServerConfig) {
        if let data = try? JSONEncoder().encode(config) {
            UserDefaults.standard.set(data, forKey: cloudConfigKey)
        }
    }

    static func saveCloudToken(_ token: String) {
        guard let data = token.data(using: .utf8) else { return }
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: tokenService,
            kSecAttrAccount as String: cloudTokenAccount
        ]
        SecItemDelete(query as CFDictionary)
        var add = query
        add[kSecValueData as String] = data
        add[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        SecItemAdd(add as CFDictionary, nil)
    }

    static func loadCloudToken() -> String? {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: tokenService,
            kSecAttrAccount as String: cloudTokenAccount,
            kSecReturnData as String: true,
            kSecMatchLimit as String: kSecMatchLimitOne
        ]
        var item: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &item)
        guard status == errSecSuccess, let data = item as? Data else { return nil }
        return String(data: data, encoding: .utf8)
    }

    static func deleteCloudToken() {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: tokenService,
            kSecAttrAccount as String: cloudTokenAccount
        ]
        SecItemDelete(query as CFDictionary)
    }

    static func clearCloud() {
        UserDefaults.standard.removeObject(forKey: cloudConfigKey)
        deleteCloudToken()
    }

    // MARK: 地址校验（严格 HTTPS）

    private static func normalizeHost(_ rawHost: String) -> String {
        var h = rawHost.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        if h.hasPrefix("[") && h.hasSuffix("]") {
            h.removeFirst()
            h.removeLast()
        }
        while h.hasSuffix(".") { h.removeLast() }
        return h
    }

    private static func parseIPv4(_ host: String) -> (Int, Int, Int, Int)? {
        let parts = host.split(separator: ".", omittingEmptySubsequences: false)
        guard parts.count == 4 else { return nil }
        var octets: [Int] = []
        for p in parts {
            guard !p.isEmpty, let v = Int(p), v >= 0 && v <= 255 else { return nil }
            octets.append(v)
        }
        return (octets[0], octets[1], octets[2], octets[3])
    }

    private static func containsWhitespaceOrControl(_ s: String) -> Bool {
        return s.unicodeScalars.contains { scalar in
            CharacterSet.whitespacesAndNewlines.contains(scalar) ||
            CharacterSet.controlCharacters.contains(scalar)
        }
    }

    private static func isDisallowedExternalHost(_ host: String) -> Bool {
        let h = normalizeHost(host)
        if h.isEmpty { return true }
        if h == "localhost" || h.hasSuffix(".local") || h == "0.0.0.0" || h == "::1" { return true }
        if h.hasPrefix("fc") || h.hasPrefix("fd") || h.hasPrefix("fe80:") { return true }
        if let ip = parseIPv4(h) {
            if ip.0 == 0 || ip.0 == 127 || ip.0 == 10 { return true }
            if ip.0 == 172 && (ip.1 >= 16 && ip.1 <= 31) { return true }
            if ip.0 == 192 && ip.1 == 168 { return true }
            if ip.0 == 100 && (ip.1 >= 64 && ip.1 <= 127) { return true }
            if ip.0 == 169 && ip.1 == 254 { return true }
        }
        return false
    }

    /// 云端地址严格要求 HTTPS（拒绝明文 HTTP、userinfo、fragment、空白与控制字符）
    static func normalizeCloudURL(_ raw: String) -> URL? {
        var s = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        while s.hasSuffix("/") { s.removeLast() }
        if s.isEmpty || containsWhitespaceOrControl(s) { return nil }
        if !s.contains("://") {
            s = "https://" + s
        }
        guard let comps = URLComponents(string: s),
              let scheme = comps.scheme?.lowercased(),
              scheme == "https",
              let host = comps.host, !host.isEmpty else { return nil }
        if comps.user != nil || comps.password != nil || comps.fragment != nil { return nil }
        return comps.url
    }

    static func validateCloudURLMessage(_ raw: String) -> String? {
        let s = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        if s.isEmpty { return "请输入云端服务器地址，例如 \(defaultCloudURL)" }
        if containsWhitespaceOrControl(s) { return "云端地址不能包含空格或控制字符" }
        if normalizeCloudURL(s) == nil {
            return "云端遥控台强制使用 HTTPS（https://…），拒绝明文 HTTP、账号密码与 # 片段"
        }
        return nil
    }

    /// 外部链接校验（与桌面端 net-guard 口径对齐）：
    /// 必须 https、无 userinfo/fragment、无空白/控制字符，并拒绝回环/私网/链路本地/保留/元数据地址
    static func validateExternalWebURL(_ raw: String) -> URL? {
        let s = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        if s.isEmpty || containsWhitespaceOrControl(s) { return nil }
        guard let comps = URLComponents(string: s),
              let scheme = comps.scheme?.lowercased(),
              scheme == "https",
              let host = comps.host, !host.isEmpty else { return nil }
        if comps.user != nil || comps.password != nil || comps.fragment != nil { return nil }
        if isDisallowedExternalHost(host) { return nil }
        return comps.url
    }
}
