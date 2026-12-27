// AI Farm Monitor · 本地告警通知占位服务（仅前台轮询本地通知）
// 说明：后台远程推送需要 Apple Developer APNs 证书与服务端推送中转，本版本暂未接入 APNs，
// 仅在 App 处于前台轮询发现新的开放 Watchdog 告警时发送系统本地通知（UNUserNotificationCenter）。
import Foundation
import UserNotifications

enum LocalNotificationAuthState: String {
    case notDetermined
    case authorized
    case denied
    case provisional
    case ephemeral
    case unknown

    var displayLabel: String {
        switch self {
        case .notDetermined: return "未请求权限"
        case .authorized: return "已授权"
        case .denied: return "已在系统设置中关闭"
        case .provisional: return "临时授权"
        case .ephemeral: return "临时（Ephemeral）"
        case .unknown: return "未知"
        }
    }

    var canDeliver: Bool {
        switch self {
        case .authorized, .provisional, .ephemeral: return true
        default: return false
        }
    }
}

@MainActor
final class LocalAlertNotifier {
    private let enabledKey = "aifarm.localAlertNotifications.enabled"
    private var knownAlertIDs: Set<String> = []
    private var hasSeeded: Bool = false

    var isEnabled: Bool {
        return UserDefaults.standard.bool(forKey: enabledKey)
    }

    func setEnabled(_ enabled: Bool) {
        UserDefaults.standard.set(enabled, forKey: enabledKey)
    }

    func refreshAuthorizationStatus() async -> LocalNotificationAuthState {
        let settings = await UNUserNotificationCenter.current().notificationSettings()
        switch settings.authorizationStatus {
        case .notDetermined: return .notDetermined
        case .authorized: return .authorized
        case .denied: return .denied
        case .provisional: return .provisional
        case .ephemeral: return .ephemeral
        @unknown default: return .unknown
        }
    }

    func requestPermission() async -> LocalNotificationAuthState {
        do {
            _ = try await UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound, .badge])
        } catch {
            return await refreshAuthorizationStatus()
        }
        return await refreshAuthorizationStatus()
    }

    func resetSeed() {
        knownAlertIDs.removeAll()
        hasSeeded = false
    }

    func notifyIfNeeded(openAlerts: [CloudAlertItem], authState: LocalNotificationAuthState) {
        let currentIDs = Set(openAlerts.map { $0.id })
        if !hasSeeded {
            knownAlertIDs = currentIDs
            hasSeeded = true
            return
        }
        let fresh = openAlerts.filter { !knownAlertIDs.contains($0.id) }
        knownAlertIDs.formUnion(currentIDs)
        guard isEnabled, authState.canDeliver, !fresh.isEmpty else { return }

        for alert in fresh.prefix(3) {
            let content = UNMutableNotificationContent()
            content.title = Self.titleForKind(alert.kind)
            content.body = alert.message ?? alert.taskId.map { "任务 \($0) 触发告警" } ?? "请打开控制台查看详情"
            content.sound = .default
            let req = UNNotificationRequest(
                identifier: "aifarm-alert-\(alert.id)",
                content: content,
                trigger: UNTimeIntervalNotificationTrigger(timeInterval: 1, repeats: false)
            )
            UNUserNotificationCenter.current().add(req, withCompletionHandler: nil)
        }
    }

    private static func titleForKind(_ kind: String?) -> String {
        switch kind ?? "" {
        case "screen_stalled": return "AI Farm · 画面疑似卡死"
        case "screen_waiting_confirm": return "AI Farm · 疑似等待人工确认"
        case "heartbeat_timeout": return "AI Farm · 执行器心跳超时"
        case "lease_expired": return "AI Farm · 任务租约过期"
        case "worker_abnormal_exit": return "AI Farm · 执行器异常退出"
        case "max_attempts_exceeded": return "AI Farm · 任务重试耗尽"
        default: return "AI Farm · Watchdog 告警"
        }
    }
}
