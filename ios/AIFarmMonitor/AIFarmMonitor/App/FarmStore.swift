// AI Farm Monitor · 全局云端状态仓库
// 纯云端架构：直连 https://farm.dannyhsu.top（强制 HTTPS + Keychain Bearer 令牌），
// 负责云端任务流、审批、Watchdog 告警、画面监测、前台本地告警通知与灵动岛占位同步。
import Foundation
import SwiftUI

@MainActor
final class FarmStore: ObservableObject {
    // MARK: 云端遥控台配置与状态（HTTPS + Keychain）
    @Published var cloudURLString: String = ConfigStore.defaultCloudURL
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

    private(set) var cloudClient: CloudConsoleClient?
    private let alertNotifier = LocalAlertNotifier()
    private let liveActivityManager = LiveActivityManager()
    private var cloudPollTimer: Timer?
    private var cloudRefreshTask: Task<Void, Never>?
    private var foreground = true

    // MARK: 初始化

    init() {
        ConfigStore.purgeLegacyLocalMonitorStorage()
        loadStoredCloudConfig()
        localAlertNotificationsEnabled = alertNotifier.isEnabled
        liveActivityEnabled = liveActivityManager.isEnabled
        liveActivityStatusText = liveActivityManager.availabilityDescription()
        startCloudPollTimer()
        Task { @MainActor in
            await self.refreshLocalAlertAuthState()
        }
        if isCloudConfigured {
            refreshCloudConsole(silent: true)
        }
    }

    private func loadStoredCloudConfig() {
        if let cfg = ConfigStore.loadCloudConfig() {
            cloudURLString = cfg.baseURLString.isEmpty ? ConfigStore.defaultCloudURL : cfg.baseURLString
            cloudDefaultWorkspace = cfg.defaultWorkspace.isEmpty ? "engineering" : cfg.defaultWorkspace
        } else {
            cloudURLString = ConfigStore.defaultCloudURL
            cloudDefaultWorkspace = "engineering"
        }
        cloudToken = ConfigStore.loadCloudToken() ?? ""
        let trimmed = cloudToken.trimmingCharacters(in: .whitespacesAndNewlines)
        if let url = ConfigStore.normalizeCloudURL(cloudURLString), !trimmed.isEmpty {
            cloudClient = CloudConsoleClient(baseURL: url, token: trimmed)
            cloudTokenMissingNotice = nil
            isCloudConfigured = true
        } else {
            if ConfigStore.loadCloudConfig() != nil && trimmed.isEmpty {
                cloudTokenMissingNotice = "已读取云端遥控台地址，但未在系统 Keychain 中找到云端访问令牌，请重新填写并保存。"
            } else {
                cloudTokenMissingNotice = nil
            }
            cloudClient = nil
            isCloudConfigured = false
        }
    }

    // MARK: 配置保存与清除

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
        cloudURLString = ConfigStore.defaultCloudURL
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

    // MARK: 生命周期

    func appDidEnterBackground() {
        foreground = false
        cloudRefreshTask?.cancel()
    }

    func appWillEnterForeground() {
        foreground = true
        if isCloudConfigured {
            refreshCloudConsole(silent: true)
        }
    }

    // MARK: 云端遥控台同步与操作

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
                let screensResp = try? await client.listScreenshots(executorId: nil)
                if Task.isCancelled { return }
                self.cloudHealth = health
                self.cloudDispatchMode = health.dispatchMode ?? ""
                self.cloudTasks = tasksResp.tasks
                self.cloudAlerts = alertsResp.alerts
                self.cloudOpenAlertCount = alertsResp.openCount ?? alertsResp.alerts.count
                if let sc = screensResp {
                    self.cloudScreenExecutors = sc.executors ?? []
                    self.cloudScreenOcrMode = sc.ocrMode ?? ""
                    self.cloudScreenOcrAvailable = sc.ocrAvailable == true
                }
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

    func verifyCloudTask(id: String, verdict: CloudReviewVerdict) async throws -> CloudTaskItem {
        guard let client = cloudClient else { throw APIError.empty("尚未配置云端连接") }
        let response = try await client.verifyTask(id: id, verdict: verdict)
        guard let updated = response.task else { throw APIError.empty("复核后未收到任务状态，请刷新确认") }
        if let index = cloudTasks.firstIndex(where: { $0.id == id }) {
            cloudTasks[index] = updated
        }
        cloudActionMessage = verdict == .approve ? "已复核通过 \(id)" : "已将 \(id) 退回队列"
        cloudError = nil
        refreshCloudConsole(silent: true)
        return updated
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

    // MARK: 页面辅助

    var pendingApprovalTasks: [CloudTaskItem] {
        return cloudTasks.filter { $0.isPendingApproval }
    }

    var openCloudAlerts: [CloudAlertItem] {
        return cloudAlerts.filter { ($0.status ?? "open") == "open" }
    }

    var pendingReviewTasks: [CloudTaskItem] {
        cloudTasks.filter { $0.status == "done_unverified" }
    }

    var consoleBadgeCount: Int {
        pendingApprovalTasks.count + pendingReviewTasks.count + openCloudAlerts.count
    }

    /// 汇总云端队列活跃执行器与画面上报节点，如实展示在线、忙碌与当前任务
    var cloudExecutors: [CloudExecutorSummary] {
        var out: [CloudExecutorSummary] = []
        var activeByWorker: [String: CloudTaskItem] = [:]
        var seen: Set<String> = []
        for t in cloudTasks {
            if let wid = t.workerId, !wid.isEmpty, (t.status == "running" || t.status == "claimed") {
                if activeByWorker[wid] == nil {
                    activeByWorker[wid] = t
                }
            }
        }
        for wid in activeByWorker.keys.sorted() {
            if let task = activeByWorker[wid] {
                seen.insert(wid)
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
        let nowMs = Date().timeIntervalSince1970 * 1000.0
        for sc in cloudScreenExecutors where !seen.contains(sc.executorId) {
            seen.insert(sc.executorId)
            let isRecent = sc.latest?.isRecent(nowMs: nowMs) == true
            out.append(CloudExecutorSummary(
                id: "screen:\(sc.executorId)",
                name: sc.executorId,
                source: "画面上报",
                stateLabel: isRecent ? "近期上报画面（空闲）" : (sc.latest != nil ? "离线（仅历史截图）" : "未活跃"),
                isOnline: isRecent,
                isBusy: false,
                currentTaskId: nil,
                currentTaskTitle: nil,
                workspace: sc.workspace
            ))
        }
        return out
    }
}
