// AI Farm Monitor · 云端遥控台 HTTPS API 客户端
// 仅接受 HTTPS，令牌仅经 Authorization: Bearer 请求头传递，绝不写入 URL 查询参数或日志。
import Foundation

actor CloudConsoleClient {
    let baseURL: URL
    private let token: String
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

    private func makeURL(path: String, query: [String: String?] = [:]) -> URL? {
        guard var comps = URLComponents(url: baseURL, resolvingAgainstBaseURL: false),
              comps.scheme?.lowercased() == "https" else {
            return nil
        }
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

    private func decodeErrorBody(_ data: Data) -> String? {
        if let body = try? JSONDecoder().decode(ErrorBody.self, from: data), let e = body.error, !e.isEmpty {
            return e
        }
        let text = String(data: data, encoding: .utf8)?.trimmingCharacters(in: .whitespacesAndNewlines)
        if let t = text, !t.isEmpty, t.count < 300, !t.hasPrefix("<") { return t }
        return nil
    }

    private func send<T: Decodable>(
        method: String,
        path: String,
        query: [String: String?] = [:],
        bodyData: Data? = nil,
        as type: T.Type
    ) async throws -> T {
        guard let url = makeURL(path: path, query: query) else {
            throw APIError.tls("云端遥控台仅允许 HTTPS 地址")
        }
        var req = URLRequest(url: url)
        req.httpMethod = method
        req.timeoutInterval = 15
        req.setValue("Bearer " + token, forHTTPHeaderField: "Authorization")
        req.setValue("AIFarmConsole-iOS", forHTTPHeaderField: "User-Agent")
        req.setValue("no-store", forHTTPHeaderField: "Cache-Control")
        if let bodyData = bodyData {
            req.httpBody = bodyData
            req.setValue("application/json; charset=utf-8", forHTTPHeaderField: "Content-Type")
        }

        let data: Data
        let response: URLResponse
        do {
            let (d, r) = try await session.data(for: req)
            data = d
            response = r
        } catch let error as URLError {
            throw APIError.mapURLError(error)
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
                throw APIError.decoding(APIError.describeDecoding(error))
            }
        case 400:
            throw APIError.server(400, decodeErrorBody(data) ?? "请求参数不正确")
        case 401:
            throw APIError.unauthorized(decodeErrorBody(data) ?? "云端访问令牌无效或已失效")
        case 403:
            throw APIError.forbidden(decodeErrorBody(data) ?? "当前令牌无权执行此操作")
        case 404:
            throw APIError.notFound(decodeErrorBody(data) ?? "任务或告警不存在")
        case 409:
            throw APIError.server(409, decodeErrorBody(data) ?? "当前状态不允许此操作")
        case 429:
            throw APIError.rateLimited(decodeErrorBody(data) ?? "请求过于频繁或已达队列配额上限")
        default:
            throw APIError.server(http.statusCode, decodeErrorBody(data) ?? "未知错误")
        }
    }

    private func encodeSegment(_ raw: String) -> String {
        return raw.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? raw
    }

    // MARK: 云端队列接口

    func healthz() async throws -> CloudHealthResponse {
        return try await send(method: "GET", path: "/healthz", as: CloudHealthResponse.self)
    }

    func listTasks(workspace: String? = nil, status: String? = nil, limit: Int = 100) async throws -> CloudTasksResponse {
        var query: [String: String?] = [
            "limit": String(max(1, min(500, limit))),
            "detail": "1"
        ]
        if let ws = workspace, !ws.isEmpty { query["workspace"] = ws }
        if let st = status, !st.isEmpty { query["status"] = st }
        return try await send(method: "GET", path: "/api/tasks", query: query, as: CloudTasksResponse.self)
    }

    func getTask(id: String) async throws -> CloudTaskDetailResponse {
        let seg = encodeSegment(id)
        return try await send(method: "GET", path: "/api/tasks/\(seg)", as: CloudTaskDetailResponse.self)
    }

    func createTask(title: String, description: String, workspace: String, priority: Int) async throws -> CloudActionResponse {
        let reqObj = CloudCreateTaskRequest(
            title: title,
            workspace: workspace,
            priority: max(1, min(5, priority)),
            payload: CloudCreateTaskPayload(description: description)
        )
        let data = try JSONEncoder().encode(reqObj)
        return try await send(method: "POST", path: "/api/tasks", bodyData: data, as: CloudActionResponse.self)
    }

    func approveTask(id: String) async throws -> CloudActionResponse {
        let seg = encodeSegment(id)
        let data = try JSONEncoder().encode(["forceActionable": false])
        return try await send(method: "POST", path: "/api/tasks/\(seg)/approve", bodyData: data, as: CloudActionResponse.self)
    }

    func verifyTask(id: String, verdict: CloudReviewVerdict) async throws -> CloudActionResponse {
        let seg = encodeSegment(id)
        let data = try JSONEncoder().encode(["verdict": verdict.rawValue])
        return try await send(method: "POST", path: "/api/tasks/\(seg)/verify", bodyData: data, as: CloudActionResponse.self)
    }

    func rejectTask(id: String, reason: String = "rejected_from_ios_console") async throws -> CloudActionResponse {
        let seg = encodeSegment(id)
        let data = try JSONEncoder().encode(["reason": reason])
        return try await send(method: "POST", path: "/api/tasks/\(seg)/cancel", bodyData: data, as: CloudActionResponse.self)
    }

    func listAlerts(status: String? = "open") async throws -> CloudAlertsResponse {
        var query: [String: String?] = [:]
        if let st = status, !st.isEmpty { query["status"] = st }
        return try await send(method: "GET", path: "/api/alerts", query: query, as: CloudAlertsResponse.self)
    }

    func ackAlert(id: String, note: String = "") async throws -> CloudAlertAckResponse {
        let seg = encodeSegment(id)
        let data = try JSONEncoder().encode(["note": note])
        return try await send(method: "POST", path: "/api/alerts/\(seg)/ack", bodyData: data, as: CloudAlertAckResponse.self)
    }

    // MARK: 画面监测接口（HTTPS + Bearer，不缓存）

    func listScreenshots(executorId: String? = nil) async throws -> CloudScreensListResponse {
        var query: [String: String?] = [:]
        if let ex = executorId, !ex.isEmpty { query["executorId"] = ex }
        return try await send(method: "GET", path: "/api/screenshots", query: query, as: CloudScreensListResponse.self)
    }

    func fetchScreenshotData(executorId: String, imageId: String? = nil) async throws -> Data {
        let execSeg = encodeSegment(executorId)
        let imgSeg = encodeSegment((imageId?.isEmpty == false ? imageId : "latest") ?? "latest")
        guard let url = makeURL(path: "/api/screenshots/\(execSeg)/\(imgSeg)") else {
            throw APIError.tls("云端画面监测仅允许 HTTPS 地址")
        }
        var req = URLRequest(url: url)
        req.httpMethod = "GET"
        req.timeoutInterval = 20
        req.setValue("Bearer " + token, forHTTPHeaderField: "Authorization")
        req.setValue("image/jpeg", forHTTPHeaderField: "Accept")
        req.setValue("AIFarmConsole-iOS", forHTTPHeaderField: "User-Agent")
        req.setValue("no-store", forHTTPHeaderField: "Cache-Control")

        let data: Data
        let response: URLResponse
        do {
            let (d, r) = try await session.data(for: req)
            data = d
            response = r
        } catch let error as URLError {
            throw APIError.mapURLError(error)
        } catch {
            throw APIError.network(error.localizedDescription)
        }

        guard let http = response as? HTTPURLResponse else {
            throw APIError.network("未收到有效的 HTTP 响应")
        }
        switch http.statusCode {
        case 200...299:
            guard data.count >= 4, data.count <= 550_000 else {
                throw APIError.decoding("截图数据大小异常")
            }
            let bytes = [UInt8](data.prefix(3))
            guard bytes[0] == 0xFF && bytes[1] == 0xD8 && bytes[2] == 0xFF else {
                throw APIError.decoding("返回内容不是有效的 JPEG 图片")
            }
            return data
        case 400:
            throw APIError.server(400, decodeErrorBody(data) ?? "请求参数不正确")
        case 401:
            throw APIError.unauthorized(decodeErrorBody(data) ?? "云端访问令牌无效或已失效")
        case 403:
            throw APIError.forbidden(decodeErrorBody(data) ?? "当前令牌无权查看该执行器画面")
        case 404:
            throw APIError.notFound(decodeErrorBody(data) ?? "画面截图不存在或已过期清理")
        case 429:
            throw APIError.rateLimited(decodeErrorBody(data) ?? "请求过于频繁")
        default:
            throw APIError.server(http.statusCode, decodeErrorBody(data) ?? "未知错误")
        }
    }
}
