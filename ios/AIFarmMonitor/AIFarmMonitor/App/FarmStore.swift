// AI Farm Monitor · 全局状态仓库
// 负责：配置读写、REST 拉取、WebSocket 实时事件合并、断线重连状态、实时日志缓冲
import Foundation
import SwiftUI

@MainActor
final class FarmStore: ObservableObject {
    // MARK: 配置
    @Published var baseURLString: String = ""
    @Published var allowInsecure: Bool = false
    @Published var token: String = ""
    @Published private(set) var isConfigured: Bool = false

    // MARK: 连接状态
    @Published var wsState: WebSocketClient.ConnectionState = .idle
    @Published var lastMessageAt: Date?
    @Published var lastSnapshotAt: Double?        // ms
    @Published var serverVersion: String?
    @Published var serverTls: Bool?
    @Published var protocolVersion: Int?
    @Published var serverSchemaVersion: Int?
    @Published var serverApiVersion: String?
    @Published var featureFlags: FeatureFlags?
    @Published var serverHeartbeatIntervalMs: Int = 15000
    @Published var offlineReason: String?

    // MARK: 业务数据（来自快照 / 事件 / REST）
    @Published var overview: Overview?
    @Published var agents: [Agent] = []
    @Published var agentCounts: AgentCounts?
    @Published var tasks: [FarmTask] = []
    @Published var taskCounts: TaskCounts?
    @Published var tasksTruncated: Bool = false
    @Published var system: SystemHealth?
    @Published var modelUsage: ModelUsageSummary?

    // MARK: 实时日志缓冲（最新在前，最多 300 条）
    @Published var liveLogs: [LogEntry] = []
    @Published var logSeq: Int = 0

    /// 业务数据版本号：快照、非日志事件、REST 刷新时自增，供详情页 / 结果页感知刷新
    @Published var dataVersion: Int = 0

    // MARK: 提示
    @Published var banner: String?
    @Published var tokenMissingNotice: String?
    @Published var authFailed: Bool = false
    @Published var refreshing: Bool = false
    @Published var lastRefreshAt: Date?
    @Published var now: Date = Date()

    private(set) var api: APIClient?
    private var ws: WebSocketClient?
    private var tickTimer: Timer?
    private var refreshTask: Task<Void, Never>?
    private var started = false
    private var foreground = true

    // MARK: 初始化

    init() {
        loadStoredConfig()
        startTicker()
        if isConfigured {
            connect()
        }
    }

    private func loadStoredConfig() {
        ConfigStore.migrateLegacyTokenIfNeeded()
        if let cfg = ConfigStore.loadConfig() {
            baseURLString = cfg.baseURLString
            allowInsecure = cfg.allowInsecure
        }
        token = ConfigStore.loadToken() ?? ""
        let trimmedToken = token.trimmingCharacters(in: .whitespacesAndNewlines)
        if let url = ConfigStore.normalizeBaseURL(baseURLString, allowInsecure: allowInsecure),
           !trimmedToken.isEmpty {
            api = APIClient(baseURL: url, token: trimmedToken)
            tokenMissingNotice = nil
            isConfigured = true
        } else {
            if !baseURLString.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && trimmedToken.isEmpty {
                tokenMissingNotice = "已读取服务器地址，但未在系统 Keychain 中找到访问令牌。请重新填写并保存令牌以恢复连接（令牌仅存 Keychain，不写入 UserDefaults）。"
            } else {
                tokenMissingNotice = nil
            }
            isConfigured = false
        }
    }

    private func startTicker() {
        let t = Timer(timeInterval: 1.0, repeats: true) { [weak self] _ in
            Task { @MainActor in
                guard let self = self else { return }
                self.now = Date()
                self.refreshElapsedIfNeeded()
            }
        }
        RunLoop.main.add(t, forMode: .common)
        tickTimer = t
    }

    /// 每秒校正一次当前任务的运行时长显示（快照里的 elapsedSec 只是快照时刻的值）
    @Published var elapsedTick: Int = 0
    private var lastElapsedTick = Date()
    private func refreshElapsedIfNeeded() {
        if now.timeIntervalSince(lastElapsedTick) >= 1.0 {
            lastElapsedTick = now
            elapsedTick &+= 1
        }
    }

    // MARK: 配置保存

    /// 校验并保存配置，然后建立连接。返回 nil 表示成功，否则返回给用户看的错误文案。
    func saveConfiguration(rawURL: String, rawToken: String, allowInsecure insecure: Bool) -> String? {
        if let msg = ConfigStore.validateMessage(raw: rawURL, allowInsecure: insecure) { return msg }
        guard let url = ConfigStore.normalizeBaseURL(rawURL, allowInsecure: insecure) else {
            return "服务器地址格式不正确"
        }
        let tk = rawToken.trimmingCharacters(in: .whitespacesAndNewlines)
        if tk.isEmpty { return "请输入访问令牌（在 Windows 上运行 node src/monitor/server.js --print-token 获取）" }
        if tk.count < 16 { return "访问令牌长度不正确，应为 48 位十六进制字符串" }
        if tk.contains(where: { $0.isWhitespace }) { return "访问令牌不能包含空格或换行" }

        let cfg = ServerConfig(baseURLString: url.absoluteString, allowInsecure: insecure, lastConnectedAt: nil)
        ConfigStore.saveConfig(cfg)
        ConfigStore.saveToken(tk)

        baseURLString = url.absoluteString
        allowInsecure = insecure
        token = tk
        api = APIClient(baseURL: url, token: tk)
        isConfigured = true
        authFailed = false
        tokenMissingNotice = nil
        banner = nil
        offlineReason = nil
        clearData()
        connect()
        return nil
    }

    func clearConfiguration() {
        ws?.disconnect()
        ws = nil
        ConfigStore.clear()
        baseURLString = ""
        token = ""
        allowInsecure = false
        isConfigured = false
        wsState = .idle
        api = nil
        authFailed = false
        tokenMissingNotice = nil
        banner = nil
        offlineReason = nil
        serverVersion = nil
        serverTls = nil
        protocolVersion = nil
        clearData()
    }

    private func clearData() {
        overview = nil
        agents = []
        agentCounts = nil
        tasks = []
        taskCounts = nil
        tasksTruncated = false
        system = nil
        modelUsage = nil
        liveLogs = []
        lastSnapshotAt = nil
        lastRefreshAt = nil
        lastMessageAt = nil
        serverSchemaVersion = nil
        serverApiVersion = nil
        featureFlags = nil
    }

    // MARK: 连接管理

    func connect() {
        guard let api = api else { return }
        if ws == nil {
            let client = WebSocketClient(baseURL: api.baseURL, token: api.token)
            client.onMessage = { [weak self] text in
                Task { @MainActor in self?.handleWSMessage(text) }
            }
            client.onStateChange = { [weak self] state in
                Task { @MainActor in self?.handleWSState(state) }
            }
            client.onFailure = { [weak self] reason in
                Task { @MainActor in self?.handleWSFailure(reason) }
            }
            ws = client
        }
        ws?.connect()
        refreshAll()
    }

    func reconnectNow() {
        authFailed = false
        banner = nil
        ws?.reconnectNow()
        refreshAll()
    }

    func disconnect() {
        ws?.disconnect()
        wsState = .idle
    }

    func appDidEnterBackground() {
        foreground = false
        ws?.disconnect()
        wsState = .idle
    }

    func appWillEnterForeground() {
        foreground = true
        guard isConfigured else { return }
        if ws == nil { connect() } else { ws?.reconnectNow() }
        refreshAll()
    }

    private func handleWSState(_ state: WebSocketClient.ConnectionState) {
        wsState = state
        switch state {
        case .online:
            authFailed = false
            offlineReason = nil
            if let b = banner, b.contains("连接") || b.contains("重连") || b.contains("离线") { banner = nil }
            // 重连成功后主动补一次 REST，避免快照到达前的空白
            refreshAll(silent: true)
        case .unauthorized:
            authFailed = true
            banner = "访问令牌无效或已失效，请到设置中重新填写"
        default:
            break
        }
    }

    private func handleWSFailure(_ reason: String?) {
        if let r = reason, !r.isEmpty { offlineReason = r }
        if case .unauthorized = wsState { return }
        if let r = reason, !r.isEmpty {
            banner = "实时连接中断：\(r)"
        }
    }

    // MARK: WebSocket 消息

    private struct Envelope: Decodable {
        let type: String
        let protocolVersion: Int?
        let seq: Int?
        let ts: Double?
        let echo: Double?
        let event: String?
        let action: String?
        let message: String?
        enum CodingKeys: String, CodingKey {
            case type, seq, ts, echo, event, action, message
            case protocolVersion = "protocol"
        }
    }

    private struct DataEnvelope: Decodable {
        let data: Data?
    }

    private func rawData(from dict: [String: Any]) -> Data? {
        guard let d = dict["data"] else { return nil }
        if d is NSNull { return nil }
        return try? JSONSerialization.data(withJSONObject: d, options: [])
    }

    private func handleWSMessage(_ text: String) {
        guard let data = text.data(using: .utf8) else { return }
        guard let dict = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else { return }
        guard let env = try? JSONDecoder().decode(Envelope.self, from: data) else { return }
        lastMessageAt = Date()

        switch env.type {
        case "hello":
            protocolVersion = env.protocolVersion
            if let v = dict["version"] as? String { serverVersion = v }
            if let t = dict["tls"] as? Bool { serverTls = t }
            if let hb = dict["heartbeatIntervalMs"] as? Int { serverHeartbeatIntervalMs = hb }
            if let sv = dict["schemaVersion"] as? Int { serverSchemaVersion = sv }
            if let av = dict["apiVersion"] as? String { serverApiVersion = av }
            if let ff = dict["featureFlags"], JSONSerialization.isValidJSONObject(ff),
               let ffData = try? JSONSerialization.data(withJSONObject: ff, options: []),
               let flags = try? JSONDecoder().decode(FeatureFlags.self, from: ffData) {
                featureFlags = flags
            }
            if let p = env.protocolVersion, p != 1 {
                banner = "服务端协议版本（\(p)）与客户端（1）不一致，部分功能可能不可用"
            }
        case "snapshot":
            if let d = rawData(from: dict), let snap = try? JSONDecoder().decode(SnapshotData.self, from: d) {
                applySnapshot(snap)
            }
        case "heartbeat":
            break
        case "pong":
            break
        case "event":
            guard let d = rawData(from: dict) else { return }
            applyEvent(event: env.event ?? "", action: env.action, data: d)
        case "error":
            if let m = env.message { banner = "服务端提示：\(m)" }
        default:
            break
        }
    }

    private func applySnapshot(_ snap: SnapshotData) {
        overview = snap.overview
        agents = snap.agents
        agentCounts = snap.agentCounts ?? snap.overview.agents
        tasks = snap.tasks.items
        taskCounts = snap.tasks.counts ?? snap.overview.tasks
        tasksTruncated = snap.tasks.truncated ?? false
        system = snap.system
        modelUsage = snap.overview.modelUsage ?? snap.system.modelUsage
        lastSnapshotAt = Date().timeIntervalSince1970 * 1000
        lastRefreshAt = Date()
        dataVersion &+= 1
        if let stale = snap.overview.stale, stale {
            // 数据过期时保留原始时间，由页面明确提示，不伪装成实时
        }
    }

    private func applyEvent(event: String, action: String?, data: Data) {
        let decoder = JSONDecoder()
        switch event {
        case "overview":
            if let o = try? decoder.decode(Overview.self, from: data) {
                overview = o
                agentCounts = o.agents
                taskCounts = o.tasks
                if let u = o.modelUsage { modelUsage = u }
            }
        case "agent":
            if let a = try? decoder.decode(Agent.self, from: data) {
                if action == "deleted" {
                    agents.removeAll { $0.name == a.name }
                } else if let idx = agents.firstIndex(where: { $0.name == a.name }) {
                    agents[idx] = a
                } else {
                    agents.append(a)
                }
                agents.sort { ($0.agentId ?? $0.name) < ($1.agentId ?? $1.name) }
            }
        case "task":
            if let t = try? decoder.decode(FarmTask.self, from: data) {
                if action == "deleted" {
                    tasks.removeAll { $0.id == t.id }
                } else if let idx = tasks.firstIndex(where: { $0.id == t.id }) {
                    tasks[idx] = t
                } else {
                    tasks.insert(t, at: 0)
                }
            }
        case "log":
            if let e = try? decoder.decode(LogEntry.self, from: data) {
                appendLiveLog(e)
            }
        case "system":
            if let s = try? decoder.decode(SystemHealth.self, from: data) {
                system = s
            }
        default:
            break
        }
        if event != "log" { dataVersion &+= 1 }
    }

    private func appendLiveLog(_ entry: LogEntry) {
        if liveLogs.contains(where: { $0.id == entry.id }) { return }
        liveLogs.insert(entry, at: 0)
        if liveLogs.count > 300 { liveLogs.removeLast(liveLogs.count - 300) }
        logSeq &+= 1
    }

    // MARK: REST 拉取

    func refreshAll(silent: Bool = false) {
        guard let api = api else { return }
        if refreshing { return }
        refreshing = true
        refreshTask?.cancel()
        refreshTask = Task { [weak self] in
            guard let self = self else { return }
            do {
                let o = try await api.overview()
                let a = try await api.agents()
                let t = try await api.tasks(page: 1, pageSize: 100)
                let s = try await api.system()
                if Task.isCancelled { return }
                self.overview = o
                self.agents = a.items
                self.agentCounts = a.counts
                self.tasks = t.items
                self.taskCounts = t.counts ?? o.tasks
                self.tasksTruncated = t.total > t.items.count
                self.system = s
                self.modelUsage = o.modelUsage ?? s.modelUsage
                if let usageResp = try? await api.fetchUsage() {
                    self.modelUsage = usageResp.summary
                }
                self.authFailed = false
                self.lastRefreshAt = Date()
                self.dataVersion &+= 1
                if !silent, let b = self.banner, b.hasPrefix("刷新失败") { self.banner = nil }
                self.markConnectedAt()
                self.refreshing = false
            } catch {
                if Task.isCancelled { return }
                self.refreshing = false
                self.handleRESTError(error, silent: silent)
            }
        }
    }

    private func markConnectedAt() {
        if var cfg = ConfigStore.loadConfig() {
            cfg.lastConnectedAt = Date().timeIntervalSince1970 * 1000
            ConfigStore.saveConfig(cfg)
        }
    }

    private func handleRESTError(_ error: Error, silent: Bool) {
        if let apiErr = error as? APIError {
            switch apiErr {
            case .unauthorized(let m):
                authFailed = true
                banner = m
            case .tls(let m):
                banner = m
            case .network(let m):
                if !silent || overview == nil { banner = "刷新失败：\(m)" }
            case .rateLimited(let m):
                banner = m
            default:
                if !silent { banner = "刷新失败：\(apiErr.localizedDescription)" }
            }
        } else {
            if !silent { banner = "刷新失败：\(error.localizedDescription)" }
        }
    }

    // MARK: 页面辅助

    var isLive: Bool { wsState.isOnline }

    var dataStale: Bool { overview?.stale ?? false }

    var dataUpdatedAt: Double? { overview?.dataUpdatedAt ?? system?.dataUpdatedAt }

    var dataAgeSec: Int? {
        if let d = dataUpdatedAt, d > 0 {
            let age = Int((Date().timeIntervalSince1970 * 1000 - d) / 1000)
            return max(0, age)
        }
        return overview?.dataAgeSec
    }

    func agent(named name: String) -> Agent? {
        agents.first { $0.name == name }
    }

    /// 任务列表（来自快照或 REST 分页）
    func tasks(status: String? = nil, agent: String? = nil, keyword: String? = nil) -> [FarmTask] {
        tasks.filter { t in
            if let s = status, !s.isEmpty, t.status != s { return false }
            if let a = agent, !a.isEmpty, t.owner != a { return false }
            if let k = keyword?.trimmingCharacters(in: .whitespacesAndNewlines), !k.isEmpty {
                let hay = [t.id, t.title ?? "", t.device ?? "", t.owner ?? ""].joined(separator: " ").lowercased()
                if !hay.contains(k.lowercased()) { return false }
            }
            return true
        }
    }

    var sortedAgents: [Agent] {
        agents.sorted { ($0.agentId ?? $0.name) < ($1.agentId ?? $1.name) }
    }

    func dismissBanner() {
        banner = nil
    }
}
