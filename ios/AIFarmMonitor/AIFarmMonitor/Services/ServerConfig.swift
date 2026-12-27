// AI Farm Monitor · 服务器配置与令牌存储
// 服务器地址存 UserDefaults；访问令牌存 Keychain（不落明文 plist）
import Foundation
import Security

struct ServerConfig: Codable, Equatable {
    var baseURLString: String
    var allowInsecure: Bool
    var lastConnectedAt: Double?
}

struct CloudServerConfig: Codable, Equatable {
    var baseURLString: String
    var defaultWorkspace: String
    var lastConnectedAt: Double?
}

enum ConfigStore {
    private static let configKey = "aifarm.server.config.v1"
    private static let cloudConfigKey = "aifarm.cloud.config.v1"
    private static let tokenService = "com.aifarm.monitor"
    private static let tokenAccount = "monitor-token"
    private static let cloudTokenAccount = "cloud-console-token"
    private static let legacyTokenKeys = [
        "aifarm.monitor.token",
        "aifarm.server.token",
        "aifarm.server.token.v1",
        "monitorToken",
        "token"
    ]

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

    /// 迁移旧版本可能遗留在 UserDefaults 中的明文令牌到 Keychain，并立即清除 UserDefaults 明文项
    static func migrateLegacyTokenIfNeeded() {
        let defaults = UserDefaults.standard
        var migrated = false
        let existingKeychainToken = loadToken()?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        var hasKeychainToken = !existingKeychainToken.isEmpty

        for key in legacyTokenKeys {
            guard let legacyValue = defaults.string(forKey: key) else { continue }
            let trimmed = legacyValue.trimmingCharacters(in: .whitespacesAndNewlines)
            if !hasKeychainToken && !trimmed.isEmpty {
                saveToken(trimmed)
                hasKeychainToken = true
                migrated = true
            }
            defaults.removeObject(forKey: key)
        }

        // 检查旧版 config JSON 中是否混入过明文 token 字段
        if let data = defaults.data(forKey: configKey),
           var obj = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
           let rawToken = obj["token"] as? String {
            let trimmed = rawToken.trimmingCharacters(in: .whitespacesAndNewlines)
            if !hasKeychainToken && !trimmed.isEmpty {
                saveToken(trimmed)
                migrated = true
            }
            obj.removeValue(forKey: "token")
            if let cleaned = try? JSONSerialization.data(withJSONObject: obj, options: []) {
                defaults.set(cleaned, forKey: configKey)
            }
        }
        _ = migrated
    }

    static func clear() {
        UserDefaults.standard.removeObject(forKey: configKey)
        for key in legacyTokenKeys {
            UserDefaults.standard.removeObject(forKey: key)
        }
        deleteToken()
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

    /// 遥控台地址严格要求 HTTPS（拒绝明文 HTTP、userinfo、fragment、空白与控制字符）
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
        if s.isEmpty { return "请输入云端队列地址，例如 https://<YOUR_DOMAIN>" }
        if containsWhitespaceOrControl(s) { return "云端地址不能包含空格或控制字符" }
        if normalizeCloudURL(s) == nil {
            return "云端遥控台默认并强制使用 HTTPS（https://…），拒绝明文 HTTP、账号密码与 # 片段"
        }
        return nil
    }

    // MARK: 主机与地址校验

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

    /// 仅本机 / 局域网 / Tailscale CGNAT 主机允许在开启调试开关时使用明文 HTTP；
    /// 排除 169.254.0.0/16（链路本地/云元数据）。
    static func isLocalOrLanHost(_ host: String) -> Bool {
        let h = normalizeHost(host)
        if h.isEmpty { return false }
        if h == "localhost" || h.hasSuffix(".local") || h == "::1" { return true }
        if let ip = parseIPv4(h) {
            if ip.0 == 127 { return true }
            if ip.0 == 10 { return true }
            if ip.0 == 172 && (ip.1 >= 16 && ip.1 <= 31) { return true }
            if ip.0 == 192 && ip.1 == 168 { return true }
            if ip.0 == 100 && (ip.1 >= 64 && ip.1 <= 127) { return true }
        }
        return false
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

    /// 把用户输入整理成合法 URL：
    /// - 拒绝空白/控制字符、userinfo、fragment
    /// - 未写协议时按 allowInsecure 补 https:// 或 http://
    /// - 非 https 时仅当 allowInsecure == true 且 host 为本机/局域网/Tailscale CGNAT 时放行
    static func normalizeBaseURL(_ raw: String, allowInsecure: Bool) -> URL? {
        var s = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        while s.hasSuffix("/") { s.removeLast() }
        if s.isEmpty || containsWhitespaceOrControl(s) { return nil }
        if !s.contains("://") {
            s = (allowInsecure ? "http://" : "https://") + s
        }
        guard let comps = URLComponents(string: s),
              let scheme = comps.scheme?.lowercased(),
              let host = comps.host, !host.isEmpty else { return nil }
        if comps.user != nil || comps.password != nil || comps.fragment != nil { return nil }
        if scheme != "https" {
            if !(allowInsecure && scheme == "http" && isLocalOrLanHost(host)) { return nil }
        }
        return comps.url
    }

    /// 外部链接校验（与桌面端 net-guard 口径对齐）：
    /// 必须 https、无 userinfo/fragment、无空白/控制字符，并拒绝回环/私网/链路本地/CGNAT/保留/元数据地址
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

    /// 给用户看的地址校验错误说明
    static func validateMessage(raw: String, allowInsecure: Bool) -> String? {
        let s = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        if s.isEmpty { return "请输入服务器地址，例如 https://<TAILSCALE_IP>:8443" }
        if containsWhitespaceOrControl(s) { return "地址不能包含空格或控制字符" }
        if normalizeBaseURL(s, allowInsecure: allowInsecure) == nil {
            if allowInsecure {
                return "地址格式不正确：仅本机/局域网地址允许明文 HTTP，远程地址必须使用 HTTPS，且不能包含账号密码或 # 片段"
            }
            return "默认要求 HTTPS 地址（https://…），且不能包含账号密码或 # 片段。如确需本机或局域网明文调试，请打开下方「允许明文 HTTP」开关"
        }
        return nil
    }
}
