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

    // MARK: 云端遥控台配置与状态（HTTPS + Keychain）
    @Published var cloudURLString: String = ""
    @Published var cloudDefaultWorkspace: String = "engineering"
    @Published var cloudToken: String = ""
    @Published private(set) var isCloudConfigured: Bool = false
    @Published var cloudTokenMissingNotice: String?
    @Published var cloudConnected: Bool = false
    @Published var cloudLoading: Bool = false
    @Published var cloudError: String?
    @Published var cloudHealth: CloudHealthResponse?
    @Published var cloudDispatchMode: String = ""
    @Published var cloudTasks: [CloudTaskItem] = []
    @Published var cloudAlerts: [CloudAlertItem] = []
    @Published var cloudOpenAlertCount: Int = 0
    @Published var cloudWorkspaceFilter: String = ""
    @Published var cloudLastRefreshAt: Date?
    @Published var cloudActionMessage: String?
    @Published var cloudScreenExecutors: [CloudScreenExecutor] = []
    @Published var cloudScreenOcrMode: String = ""
    @Published var cloudScreenOcrAvailable: Bool = false
    @Published var localAlertNotificationsEnabled: Bool = false
    @Published var localAlertAuthState: LocalNotificationAuthState = .notDetermined
    @Published var liveActivityEnabled: Bool = false
    @Published var liveActivityActive: Bool = false
    @Published var liveActivityStatusText: String = "未启用"
    @Published var pendingDeepLinkToConfirm: Bool = false

    private(set) var api: APIClient?
    private(set) var cloudClient: CloudConsoleClient?
    private let alertNotifier = LocalAlertNotifier()
    private let liveActivityManager = LiveActivityManager()
    private var ws: WebSocketClient?
    private var tickTimer: Timer?
    private var cloudPollTimer: Timer?
    private var refreshTask: Task<Void, Never>?
    private var cloudRefreshTask: Task<Void, Never>?
    private var started = false
    private var foreground = true

    // MARK: 初始化

    init() {
        loadStoredConfig()
        loadStoredCloudConfig()
        localAlertNotificationsEnabled = alertNotifier.isEnabled
        liveActivityEnabled = liveActivityManager.isEnabled
        liveActivityStatusText = liveActivityManager.availabilityDescription()
        startTicker()
        startCloudPollTimer()
        Task { @MainActor in
            await self.refreshLocalAlertAuthState()
        }
        if isConfigured {
            connect()
        }
        if isCloudConfigured {
            refreshCloudConsole(silent: true)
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

    private func loadStoredCloudConfig() {
        if let cfg = ConfigStore.loadCloudConfig() {
            cloudURLString = cfg.baseURLString
            cloudDefaultWorkspace = cfg.defaultWorkspace.isEmpty ? "engineering" : cfg.defaultWorkspace
        }
        cloudToken = ConfigStore.loadCloudToken() ?? ""
        let trimmed = cloudToken.trimmingCharacters(in: .whitespacesAndNewlines)
        if let url = ConfigStore.normalizeCloudURL(cloudURLString), !trimmed.isEmpty {
            cloudClient = CloudConsoleClient(baseURL: url, token: trimmed)
            cloudTokenMissingNotice = nil
            isCloudConfigured = true
        } else {
            if !cloudURLString.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && trimmed.isEmpty {
                cloudTokenMissingNotice = "已读取云端遥控台地址，但未在 Keychain 中找到云端访问令牌，请重新填写并保存。"
            } else {
                cloudTokenMissingNotice = nil
            }
            cloudClient = nil
            isCloudConfigured = false
        }
    }

    func saveCloudConfiguration(rawURL: String, rawToken: String, defaultWorkspace: String) -> String? {
        if let msg = ConfigStore.validateCloudURLMessage(rawURL) { return msg }
        guard let url = ConfigStore.normalizeCloudURL(rawURL) else {
            return "云端地址格式不正确，必须使用 HTTPS"
        }
        let tk = rawToken.trimmingCharacters(in: .whitespacesAndNewlines)
        if tk.isEmpty { return "请输入云端访问令牌（member 或 admin 令牌）" }
        if tk.count < 16 { return "云端访问令牌长度过短（需 >= 16 位）" }
        if tk.contains(where: { $0.isWhitespace }) { return "云端访问令牌不能包含空格或换行" }
        let wsVal = ["engineering", "accounting", "shared"].contains(defaultWorkspace) ? defaultWorkspace : "engineering"
        let cfg = CloudServerConfig(baseURLString: url.absoluteString, defaultWorkspace: wsVal, lastConnectedAt: nil)
        ConfigStore.saveCloudConfig(cfg)
        ConfigStore.saveCloudToken(tk)
        cloudURLString = url.absoluteString
        cloudDefaultWorkspace = wsVal
        cloudToken = tk
        cloudClient = CloudConsoleClient(baseURL: url, token: tk)
        isCloudConfigured = true
        cloudTokenMissingNotice = nil
        cloudError = nil
        cloudActionMessage = nil
        clearCloudData()
        refreshCloudConsole(silent: false)
        return nil
    }

    func clearCloudConfiguration() {
        cloudRefreshTask?.cancel()
        ConfigStore.clearCloud()
        cloudURLString = ""
        cloudDefaultWorkspace = "engineering"
        cloudToken = ""
        cloudClient = nil
        isCloudConfigured = false
        cloudTokenMissingNotice = nil
        clearCloudData()
    }

    private func clearCloudData() {
        cloudConnected = false
        cloudHealth = nil
        cloudDispatchMode = ""
        cloudTasks = []
        cloudAlerts = []
        cloudOpenAlertCount = 0
        cloudError = nil
        cloudLastRefreshAt = nil
        cloudActionMessage = nil
        cloudScreenExecutors = []
        cloudScreenOcrMode = ""
        cloudScreenOcrAvailable = false
        alertNotifier.resetSeed()
    }

    func refreshCloudConsole(silent: Bool = false) {
        guard let client = cloudClient else { return }
        if cloudLoading && silent { return }
        cloudLoading = true
        cloudRefreshTask?.cancel()
        cloudRefreshTask = Task { [weak self] in
            guard let self = self else { return }
            do {
                let health = try await client.healthz()
                let tasksResp = try await client.listTasks(workspace: nil, status: nil, limit: 100)
                let alertsResp = try await client.listAlerts(status: "open")
                if Task.isCancelled { return }
                self.cloudHealth = health
                self.cloudDispatchMode = health.dispatchMode ?? ""
                self.cloudTasks = tasksResp.tasks
                self.cloudAlerts = alertsResp.alerts
                self.cloudOpenAlertCount = alertsResp.openCount ?? alertsResp.alerts.count
                self.alertNotifier.notifyIfNeeded(openAlerts: alertsResp.alerts, authState: self.localAlertAuthState)
                self.cloudConnected = true
                self.cloudError = nil
                self.cloudLastRefreshAt = Date()
                self.cloudLoading = false
                self.syncLiveActivity()
                if var cfg = ConfigStore.loadCloudConfig() {
                    cfg.lastConnectedAt = Date().timeIntervalSince1970 * 1000
                    ConfigStore.saveCloudConfig(cfg)
                }
            } catch {
                if Task.isCancelled { return }
                self.cloudLoading = false
                self.cloudConnected = false
                if !silent || self.cloudTasks.isEmpty {
                    self.cloudError = (error as? APIError)?.localizedDescription ?? error.localizedDescription
                }
            }
        }
    }

    func createCloudTask(title: String, description: String, workspace: String, priority: Int) async -> String? {
        guard let client = cloudClient else { return "尚未配置云端遥控台（HTTPS）" }
        let cleanTitle = title.trimmingCharacters(in: .whitespacesAndNewlines)
        if cleanTitle.isEmpty { return "请输入任务标题" }
        do {
            let resp = try await client.createTask(
                title: cleanTitle,
                description: description.trimmingCharacters(in: .whitespacesAndNewlines),
                workspace: workspace,
                priority: priority
            )
            if let t = resp.task {
                cloudTasks.insert(t, at: 0)
                cloudActionMessage = "已提交任务 \(t.id)"
            } else {
                cloudActionMessage = "任务已提交"
            }
            cloudError = nil
            refreshCloudConsole(silent: true)
            return nil
        } catch {
            let msg = (error as? APIError)?.localizedDescription ?? error.localizedDescription
            cloudError = msg
            return msg
        }
    }

    func approveCloudTask(id: String) async -> String? {
        guard let client = cloudClient else { return "尚未配置云端遥控台" }
        do {
            let resp = try await client.approveTask(id: id)
            if let updated = resp.task, let idx = cloudTasks.firstIndex(where: { $0.id == id }) {
                cloudTasks[idx] = updated
            }
            cloudActionMessage = "已批准任务 \(id) 派发"
            cloudError = nil
            refreshCloudConsole(silent: true)
            return nil
        } catch {
            let msg = (error as? APIError)?.localizedDescription ?? error.localizedDescription
            cloudError = msg
            return msg
        }
    }

    func rejectCloudTask(id: String, reason: String = "rejected_from_ios_console") async -> String? {
        guard let client = cloudClient else { return "尚未配置云端遥控台" }
        do {
            let resp = try await client.rejectTask(id: id, reason: reason)
            if let updated = resp.task, let idx = cloudTasks.firstIndex(where: { $0.id == id }) {
                cloudTasks[idx] = updated
            }
            cloudActionMessage = "已拒绝并取消任务 \(id)"
            cloudError = nil
            refreshCloudConsole(silent: true)
            return nil
        } catch {
            let msg = (error as? APIError)?.localizedDescription ?? error.localizedDescription
            cloudError = msg
            return msg
        }
    }

    func ackCloudAlert(id: String, note: String = "") async -> String? {
        guard let client = cloudClient else { return "尚未配置云端遥控台" }
        do {
            _ = try await client.ackAlert(id: id, note: note)
            cloudAlerts.removeAll { $0.id == id }
            cloudOpenAlertCount = max(0, cloudOpenAlertCount - 1)
            cloudActionMessage = "已确认告警 \(id)"
            cloudError = nil
            refreshCloudConsole(silent: true)
            return nil
        } catch {
            let msg = (error as? APIError)?.localizedDescription ?? error.localizedDescription
            cloudError = msg
            return msg
        }
    }

    func fetchCloudTaskDetail(id: String) async throws -> CloudTaskItem {
        guard let client = cloudClient else { throw APIError.empty("尚未配置云端遥控台") }
        let resp = try await client.getTask(id: id)
        return resp.task
    }

    // MARK: 画面监测与本地轮询通知占位

    func refreshCloudScreens(executorId: String? = nil) async throws -> CloudScreensListResponse {
        guard let client = cloudClient else { throw APIError.empty("尚未配置云端遥控台") }
        let resp = try await client.listScreenshots(executorId: executorId)
        cloudScreenExecutors = resp.executors ?? []
        cloudScreenOcrMode = resp.ocrMode ?? ""
        cloudScreenOcrAvailable = resp.ocrAvailable == true
        return resp
    }

    func fetchCloudScreenshotData(executorId: String, imageId: String? = nil) async throws -> Data {
        guard let client = cloudClient else { throw APIError.empty("尚未配置云端遥控台") }
        return try await client.fetchScreenshotData(executorId: executorId, imageId: imageId)
    }

    func refreshLocalAlertAuthState() async {
        localAlertAuthState = await alertNotifier.refreshAuthorizationStatus()
    }

    func requestLocalAlertNotificationPermission() async {
        let status = await alertNotifier.requestPermission()
        localAlertAuthState = status
        if status.canDeliver {
            alertNotifier.setEnabled(true)
            localAlertNotificationsEnabled = true
        }
    }

    func setLocalAlertNotificationsEnabled(_ enabled: Bool) {
        alertNotifier.setEnabled(enabled)
        localAlertNotificationsEnabled = enabled
    }

    // MARK: 灵动岛 Live Activity 与深链

    var currentLiveActivitySnapshot: FarmLiveActivitySnapshot {
        let runningTasks = cloudTasks.filter { ($0.status ?? "") == "running" }
        let pending = pendingApprovalTasks.count
        let alerts = openCloudAlerts.count
        let runningCount = runningTasks.count
        let severity: String
        let summary: String
        if alerts > 0 {
            severity = "alert"
            summary = "告警 \(alerts) 条"
        } else if pending > 0 {
            severity = "pending"
            summary = "待确认 \(pending) 项"
        } else if runningCount > 0 {
            severity = "running"
            summary = "运行中 \(runningCount) 项"
        } else {
            severity = "idle"
            summary = "待机中"
        }
        let title = runningTasks.first?.title ?? pendingApprovalTasks.first?.title ?? openCloudAlerts.first?.message ?? "当前无运行中任务"
        return FarmLiveActivitySnapshot(
            runningCount: runningCount,
            pendingConfirmCount: pending,
            alertCount: alerts,
            activeTaskTitle: title,
            statusSummary: summary,
            severity: severity,
            updatedAt: Date().timeIntervalSince1970
        )
    }

    func setLiveActivityEnabled(_ enabled: Bool) {
        liveActivityManager.setEnabled(enabled)
        liveActivityEnabled = enabled
        if enabled {
            syncLiveActivity()
        } else {
            liveActivityActive = false
            liveActivityStatusText = "已关闭"
        }
    }

    func syncLiveActivity() {
        guard liveActivityEnabled else {
            liveActivityActive = false
            return
        }
        let ok = liveActivityManager.sync(snapshot: currentLiveActivitySnapshot, workspaceLabel: cloudDefaultWorkspace)
        liveActivityActive = ok
        liveActivityStatusText = ok ? "已同步（前台轮询占位，无 APNs）" : liveActivityManager.availabilityDescription()
    }

    func handleDeepLink(_ url: URL) {
        guard url.scheme?.lowercased() == "aifarm" else { return }
        pendingDeepLinkToConfirm = true
    }

    private func startCloudPollTimer() {
        let t = Timer(timeInterval: 30.0, repeats: true) { [weak self] _ in
            Task { @MainActor in
                guard let self = self else { return }
                if self.foreground && self.isCloudConfigured {
                    self.refreshCloudConsole(silent: true)
                }
            }
        }
        RunLoop.main.add(t, forMode: .common)
        cloudPollTimer = t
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
        if isConfigured {
            if ws == nil { connect() } else { ws?.reconnectNow() }
            refreshAll()
        }
        if isCloudConfigured {
            refreshCloudConsole(silent: true)
        }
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

    var hasAnyConfiguration: Bool {
        return isConfigured || isCloudConfigured
    }

    var pendingApprovalTasks: [CloudTaskItem] {
        return cloudTasks.filter { $0.isPendingApproval }
    }

    var openCloudAlerts: [CloudAlertItem] {
        return cloudAlerts.filter { ($0.status ?? "open") == "open" }
    }

    var consoleBadgeCount: Int {
        return pendingApprovalTasks.count + openCloudAlerts.count
    }

    /// 合并云端运行中/已领取执行器与监控端 Agent 状态，如实展示在线、忙碌与当前任务
    var cloudExecutors: [CloudExecutorSummary] {
        var out: [CloudExecutorSummary] = []
        var activeByWorker: [String: CloudTaskItem] = [:]
        for t in cloudTasks {
            if let wid = t.workerId, !wid.isEmpty, (t.status == "running" || t.status == "claimed") {
                if activeByWorker[wid] == nil {
                    activeByWorker[wid] = t
                }
            }
        }
        for wid in activeByWorker.keys.sorted() {
            if let task = activeByWorker[wid] {
                let busy = task.status == "running"
                out.append(CloudExecutorSummary(
                    id: "cloud:\(wid)",
                    name: wid,
                    source: "云端执行器",
                    stateLabel: busy ? "忙碌（执行中）" : "已领取待启动",
                    isOnline: true,
                    isBusy: true,
                    currentTaskId: task.id,
                    currentTaskTitle: task.title,
                    workspace: task.workspace
                ))
            }
        }
        for a in sortedAgents {
            let busy = a.agentState == "执行中"
            let online = a.agentState == "在线" || busy || a.agentState == "等待授权"
            out.append(CloudExecutorSummary(
                id: "monitor:\(a.agentId ?? a.name)",
                name: a.name,
                source: "桌面监控",
                stateLabel: a.displayState,
                isOnline: online,
                isBusy: busy,
                currentTaskId: a.currentTask?.id,
                currentTaskTitle: a.currentTask?.title,
                workspace: nil
            ))
        }
        return out
    }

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
