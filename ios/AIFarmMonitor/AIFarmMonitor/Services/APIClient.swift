// AI Farm Monitor · 只读 API 客户端
// 所有请求均为 GET，令牌放在 Authorization: Bearer <token>。
// 不实现任何绕过 TLS 校验的逻辑：服务器证书必须被 iOS 系统信任（安装 server.cer 并在「证书信任设置」中开启完全信任）。
import Foundation

enum APIError: LocalizedError, Equatable {
    case badURL
    case unauthorized(String)
    case forbidden(String)
    case notFound(String)
    case rateLimited(String)
    case server(Int, String)
    case network(String)
    case tls(String)
    case decoding(String)
    case empty(String)

    var errorDescription: String? {
        switch self {
        case .badURL: return "服务器地址格式不正确"
        case .unauthorized(let m): return m
        case .forbidden(let m): return m
        case .notFound(let m): return m
        case .rateLimited(let m): return m
        case .server(let code, let m): return "服务端错误（\(code)）：\(m)"
        case .network(let m): return m
        case .tls(let m): return m
        case .decoding(let m): return "数据解析失败：\(m)"
        case .empty(let m): return m
        }
    }

    var isUnauthorized: Bool {
        if case .unauthorized = self { return true }
        return false
    }

    var isTLSProblem: Bool {
        if case .tls = self { return true }
        return false
    }
}

final class APIClient {
    let baseURL: URL
    let token: String
    private let session: URLSession

    init(baseURL: URL, token: String) {
        self.baseURL = baseURL
        self.token = token
        let cfg = URLSessionConfiguration.ephemeral
        cfg.timeoutIntervalForRequest = 15
        cfg.timeoutIntervalForResource = 30
        cfg.requestCachePolicy = .reloadIgnoringLocalAndRemoteCacheData
        cfg.httpAdditionalHeaders = ["Accept": "application/json"]
        self.session = URLSession(configuration: cfg)
    }

    // MARK: 地址构造

    func makeURL(path: String, query: [String: String?] = [:]) -> URL? {
        guard var comps = URLComponents(url: baseURL, resolvingAgainstBaseURL: false) else { return nil }
        var basePath = comps.path
        while basePath.hasSuffix("/") { basePath.removeLast() }
        comps.path = basePath + path
        var items: [URLQueryItem] = []
        for key in query.keys.sorted() {
            if let v = query[key] ?? nil, !v.isEmpty {
                items.append(URLQueryItem(name: key, value: v))
            }
        }
        comps.queryItems = items.isEmpty ? nil : items
        return comps.url
    }

    // MARK: 通用 GET

    private func request(_ url: URL) -> URLRequest {
        var req = URLRequest(url: url)
        req.httpMethod = "GET"
        req.timeoutInterval = 15
        req.setValue("Bearer " + token, forHTTPHeaderField: "Authorization")
        req.setValue("AIFarmMonitor-iOS", forHTTPHeaderField: "User-Agent")
        req.setValue("no-store", forHTTPHeaderField: "Cache-Control")
        return req
    }

    private func decodeErrorBody(_ data: Data) -> String? {
        if let body = try? JSONDecoder().decode(ErrorBody.self, from: data), let e = body.error, !e.isEmpty {
            return e
        }
        let text = String(data: data, encoding: .utf8)?.trimmingCharacters(in: .whitespacesAndNewlines)
        if let t = text, !t.isEmpty, t.count < 300, !t.hasPrefix("<") { return t }
        return nil
    }

    func get<T: Decodable>(_ path: String, query: [String: String?] = [:], as type: T.Type) async throws -> T {
        guard let url = makeURL(path: path, query: query) else { throw APIError.badURL }
        return try await fetch(url, as: type)
    }

    /// v1 版本化 API（响应带 apiVersion / schemaVersion / featureFlags）
    func getV1<T: Decodable>(_ path: String, query: [String: String?] = [:], as type: T.Type) async throws -> T {
        guard let url = makeURL(path: "/api/v1/monitor" + path, query: query) else { throw APIError.badURL }
        return try await fetch(url, as: type)
    }

    private func fetch<T: Decodable>(_ url: URL, as type: T.Type) async throws -> T {
        let data: Data
        let response: URLResponse
        do {
            let (d, r) = try await session.data(for: request(url))
            data = d
            response = r
        } catch let error as URLError {
            throw Self.mapURLError(error)
        } catch {
            throw APIError.network(error.localizedDescription)
        }
        guard let http = response as? HTTPURLResponse else {
            throw APIError.network("未收到有效的 HTTP 响应")
        }
        switch http.statusCode {
        case 200...299:
            do {
                return try JSONDecoder().decode(T.self, from: data)
            } catch {
                throw APIError.decoding(Self.describeDecoding(error))
            }
        case 400:
            throw APIError.server(400, decodeErrorBody(data) ?? "请求参数不正确")
        case 401:
            throw APIError.unauthorized(decodeErrorBody(data) ?? "未授权：访问令牌错误或已失效")
        case 403:
            throw APIError.forbidden(decodeErrorBody(data) ?? "只读接口拒绝访问该资源")
        case 404:
            throw APIError.notFound(decodeErrorBody(data) ?? "接口或资源不存在")
        case 429:
            throw APIError.rateLimited(decodeErrorBody(data) ?? "鉴权失败次数过多，请稍后再试")
        default:
            throw APIError.server(http.statusCode, decodeErrorBody(data) ?? "未知错误")
        }
    }

    // MARK: 错误翻译

    static func mapURLError(_ error: URLError) -> APIError {
        switch error.code {
        case .notConnectedToInternet:
            return .network("手机未连接网络，请检查 Wi-Fi 或 Tailscale 是否开启")
        case .timedOut:
            return .network("连接超时：Windows 主机未响应（请确认电脑开机、Tailscale 在线、监控服务已启动）")
        case .cannotFindHost, .dnsLookupFailed:
            return .network("找不到服务器：请检查服务器地址是否正确")
        case .cannotConnectToHost:
            return .network("无法连接到服务器：服务可能未启动，或被防火墙拦截")
        case .networkConnectionLost:
            return .network("网络连接中断，正在重试")
        case .appTransportSecurityRequiresSecureConnection:
            return .tls("系统禁止明文连接：请使用 https:// 地址，或到设置中显式允许明文调试")
        case .serverCertificateUntrusted,
             .serverCertificateHasBadDate,
             .serverCertificateNotYetValid,
             .serverCertificateHasUnknownRoot:
            return .tls("服务器证书未受信任：请先在 iPhone 上安装 server.cer，并在「设置 → 通用 → 关于本机 → 证书信任设置」中开启完全信任")
        case .clientCertificateRejected, .clientCertificateRequired:
            return .tls("客户端证书被拒绝")
        case .secureConnectionFailed:
            return .tls("TLS 握手失败：证书无效、域名/IP 不匹配，或服务端未启用 TLS")
        case .cancelled:
            return .network("请求已取消")
        case .badURL, .unsupportedURL:
            return .badURL
        default:
            return .network("网络错误（\(error.errorCode)）：\(error.localizedDescription)")
        }
    }

    static func describeDecoding(_ error: Error) -> String {
        if let e = error as? DecodingError {
            switch e {
            case .keyNotFound(let key, _): return "缺少字段 \(key.stringValue)"
            case .typeMismatch(_, let ctx): return "字段类型不匹配（\(ctx.codingPath.map { $0.stringValue }.joined(separator: "."))）"
            case .valueNotFound(_, let ctx): return "字段为空（\(ctx.codingPath.map { $0.stringValue }.joined(separator: "."))）"
            case .dataCorrupted(let ctx): return "数据损坏（\(ctx.debugDescription)）"
            @unknown default: break
            }
        }
        return error.localizedDescription
    }

    // MARK: 业务接口

    func overview() async throws -> Overview {
        try await get("/api/monitor/overview", as: Overview.self)
    }

    func agents() async throws -> AgentsResponse {
        try await get("/api/monitor/agents", as: AgentsResponse.self)
    }

    func tasks(status: String? = nil, agent: String? = nil, projectId: String? = nil, q: String? = nil,
               page: Int = 1, pageSize: Int = 20, sort: String? = nil) async throws -> TasksResponse {
        var query: [String: String?] = [
            "page": String(page),
            "pageSize": String(pageSize)
        ]
        if let s = status, !s.isEmpty { query["status"] = s }
        if let a = agent, !a.isEmpty { query["agent"] = a }
        if let p = projectId, !p.isEmpty { query["projectId"] = p }
        if let k = q, !k.isEmpty { query["q"] = k }
        if let o = sort, !o.isEmpty { query["sort"] = o }
        return try await get("/api/monitor/tasks", query: query, as: TasksResponse.self)
    }

    func taskDetail(id: String, projectId: String? = nil) async throws -> TaskDetail {
        let encoded = id.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? id
        var query: [String: String?] = [:]
        if let pid = projectId, !pid.isEmpty { query["projectId"] = pid }
        return try await get("/api/monitor/tasks/\(encoded)", query: query, as: TaskDetail.self)
    }

    func logs(agent: String? = nil, taskId: String? = nil, level: String? = nil, category: String? = nil,
              limit: Int = 50, before: Double? = nil, since: Double? = nil) async throws -> LogsResponse {
        var query: [String: String?] = ["limit": String(limit)]
        if let a = agent, !a.isEmpty { query["agent"] = a }
        if let t = taskId, !t.isEmpty { query["taskId"] = t }
        if let l = level, !l.isEmpty { query["level"] = l }
        if let c = category, !c.isEmpty { query["category"] = c }
        if let b = before { query["before"] = String(b) }
        if let s = since { query["since"] = String(s) }
        return try await get("/api/monitor/logs", query: query, as: LogsResponse.self)
    }

    func history(agent: String? = nil, taskId: String? = nil, type: String? = nil,
                 page: Int = 1, pageSize: Int = 30) async throws -> HistoryResponse {
        var query: [String: String?] = [
            "page": String(page),
            "pageSize": String(pageSize)
        ]
        if let a = agent, !a.isEmpty { query["agent"] = a }
        if let t = taskId, !t.isEmpty { query["taskId"] = t }
        if let y = type, !y.isEmpty { query["type"] = y }
        return try await get("/api/monitor/history", query: query, as: HistoryResponse.self)
    }

    func system() async throws -> SystemHealth {
        try await get("/api/monitor/system", as: SystemHealth.self)
    }

    func results(status: String? = nil, agent: String? = nil, q: String? = nil,
                 page: Int = 1, pageSize: Int = 15) async throws -> ResultsResponse {
        var query: [String: String?] = [
            "page": String(page),
            "pageSize": String(pageSize)
        ]
        if let s = status, !s.isEmpty { query["status"] = s }
        if let a = agent, !a.isEmpty { query["agent"] = a }
        if let k = q, !k.isEmpty { query["q"] = k }
        return try await get("/api/monitor/results", query: query, as: ResultsResponse.self)
    }

    func filePreview(projectId: String, rel: String) async throws -> FilePreview {
        try await get("/api/monitor/file", query: ["projectId": projectId, "rel": rel], as: FilePreview.self)
    }

    func fetchUsage() async throws -> ModelUsageResponse {
        try await get("/api/monitor/usage", as: ModelUsageResponse.self)
    }

    // MARK: v1 接口（AI Farm 2.0）

    /// 单个成员的统一 Adapter 视图（schemaVersion = 2，三态状态分离）
    func agentDetailV1(id: String) async throws -> AgentAdapter {
        let encoded = id.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? id
        return try await getV1("/agents/\(encoded)", as: AgentAdapter.self)
    }

    /// 成员能力集合（capabilities / tools / permissionScope 等）
    func capabilities(id: String) async throws -> CapabilitiesResponse {
        let encoded = id.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? id
        return try await getV1("/agents/\(encoded)/capabilities", as: CapabilitiesResponse.self)
    }
}
