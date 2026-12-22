// AI Farm Monitor · 服务器配置与令牌存储
// 服务器地址存 UserDefaults；访问令牌存 Keychain（不落明文 plist）
import Foundation
import Security

struct ServerConfig: Codable, Equatable {
    var baseURLString: String
    var allowInsecure: Bool
    var lastConnectedAt: Double?
}

enum ConfigStore {
    private static let configKey = "aifarm.server.config.v1"
    private static let tokenService = "com.aifarm.monitor"
    private static let tokenAccount = "monitor-token"

    // MARK: 服务器地址

    static func loadConfig() -> ServerConfig? {
        guard let data = UserDefaults.standard.data(forKey: configKey) else { return nil }
        return try? JSONDecoder().decode(ServerConfig.self, from: data)
    }

    static func saveConfig(_ config: ServerConfig) {
        if let data = try? JSONEncoder().encode(config) {
            UserDefaults.standard.set(data, forKey: configKey)
        }
    }

    // MARK: 访问令牌（Keychain）

    static func saveToken(_ token: String) {
        guard let data = token.data(using: .utf8) else { return }
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: tokenService,
            kSecAttrAccount as String: tokenAccount
        ]
        SecItemDelete(query as CFDictionary)
        var add = query
        add[kSecValueData as String] = data
        add[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        SecItemAdd(add as CFDictionary, nil)
    }

    static func loadToken() -> String? {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: tokenService,
            kSecAttrAccount as String: tokenAccount,
            kSecReturnData as String: true,
            kSecMatchLimit as String: kSecMatchLimitOne
        ]
        var item: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &item)
        guard status == errSecSuccess, let data = item as? Data else { return nil }
        return String(data: data, encoding: .utf8)
    }

    static func deleteToken() {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: tokenService,
            kSecAttrAccount as String: tokenAccount
        ]
        SecItemDelete(query as CFDictionary)
    }

    static func clear() {
        UserDefaults.standard.removeObject(forKey: configKey)
        deleteToken()
    }

    // MARK: 地址规范化与校验

    /// 把用户输入整理成合法 URL：
    /// - 未写协议时按 allowInsecure 补 https:// 或 http://
    /// - 非 https 且未明确允许明文 → 返回 nil（不把明文伪装成加密）
    static func normalizeBaseURL(_ raw: String, allowInsecure: Bool) -> URL? {
        var s = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        while s.hasSuffix("/") { s.removeLast() }
        if s.isEmpty { return nil }
        if !s.contains("://") {
            s = (allowInsecure ? "http://" : "https://") + s
        }
        guard let comps = URLComponents(string: s),
              let scheme = comps.scheme?.lowercased(),
              let host = comps.host, !host.isEmpty else { return nil }
        if scheme != "https" {
            if !(allowInsecure && scheme == "http") { return nil }
        }
        return comps.url
    }

    /// 给用户看的地址校验错误说明
    static func validateMessage(raw: String, allowInsecure: Bool) -> String? {
        let s = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        if s.isEmpty { return "请输入服务器地址，例如 https://<TAILSCALE_IP>:8443" }
        if normalizeBaseURL(s, allowInsecure: allowInsecure) == nil {
            return allowInsecure ? "地址格式不正确，请输入 IP 或主机名（可带端口）" : "默认要求 HTTPS 地址（https://…）。如确需明文调试，请打开下方「允许明文 HTTP」开关"
        }
        return nil
    }
}
