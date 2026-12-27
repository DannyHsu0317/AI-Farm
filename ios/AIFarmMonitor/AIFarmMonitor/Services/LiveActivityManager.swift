// AI Farm Monitor · Live Activity / 灵动岛生命周期管理器
// 说明：
//   - 无 APNs 证书时仅通过 App 前台轮询触发本地 Live Activity 更新作为占位；
//   - 灵动岛不能直接点确认（Apple 限制），点击后通过 aifarm://console/confirm 跳转控制台确认页。
import Foundation

#if canImport(ActivityKit)
import ActivityKit
#endif

@MainActor
final class LiveActivityManager {
    private let enabledKey = "aifarm.liveActivity.enabled"
    private var lastSnapshot: FarmLiveActivitySnapshot? = nil

    var isEnabled: Bool {
        return UserDefaults.standard.bool(forKey: enabledKey)
    }

    func setEnabled(_ enabled: Bool) {
        UserDefaults.standard.set(enabled, forKey: enabledKey)
        if !enabled {
            stopAll()
        }
    }

    func availabilityDescription() -> String {
        #if canImport(ActivityKit)
        if #available(iOS 16.2, *) {
            let info = ActivityAuthorizationInfo()
            return info.areActivitiesEnabled ? "系统支持并已允许 Live Activity" : "系统设置中已关闭实时活动"
        }
        return "需要 iOS 16.2+ 才能启用灵动岛"
        #else
        return "当前编译环境不含 ActivityKit（静态占位）"
        #endif
    }

    func sync(snapshot: FarmLiveActivitySnapshot, workspaceLabel: String = "AI Farm") -> Bool {
        guard isEnabled else { return false }
        if let prev = lastSnapshot,
           prev.runningCount == snapshot.runningCount,
           prev.pendingConfirmCount == snapshot.pendingConfirmCount,
           prev.alertCount == snapshot.alertCount,
           prev.activeTaskTitle == snapshot.activeTaskTitle,
           prev.statusSummary == snapshot.statusSummary {
            return true
        }
        lastSnapshot = snapshot

        #if canImport(ActivityKit)
        if #available(iOS 16.2, *) {
            let info = ActivityAuthorizationInfo()
            guard info.areActivitiesEnabled else { return false }
            let state = FarmLiveActivityAttributes.ContentState(from: snapshot)
            if let existing = Activity<FarmLiveActivityAttributes>.activities.first {
                Task {
                    await existing.update(using: state)
                }
                return true
            }
            let attrs = FarmLiveActivityAttributes(workspaceLabel: workspaceLabel)
            do {
                _ = try Activity<FarmLiveActivityAttributes>.request(
                    attributes: attrs,
                    contentState: state,
                    pushType: nil
                )
                return true
            } catch {
                return false
            }
        }
        #endif
        return false
    }

    func stopAll() {
        lastSnapshot = nil
        #if canImport(ActivityKit)
        if #available(iOS 16.2, *) {
            let activities = Activity<FarmLiveActivityAttributes>.activities
            for act in activities {
                Task {
                    await act.end(dismissalPolicy: .immediate)
                }
            }
        }
        #endif
    }
}
