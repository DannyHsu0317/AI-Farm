// AI Farm Monitor · iOS 灵动岛与 Live Activity 数据模型
// 限制说明：
//   1. 苹果系统限制灵动岛上不支持直接执行业务确认/批准操作；点击灵动岛通过
//      aifarm://console/confirm 深链跳回 App 控制台待确认页；
//   2. 在无 Apple Developer APNs 证书与服务端推送中转前，本模型由前台轮询占位更新。
import Foundation

#if canImport(ActivityKit)
import ActivityKit
#endif

struct FarmLiveActivitySnapshot: Codable, Equatable, Hashable {
    var runningCount: Int
    var pendingConfirmCount: Int
    var alertCount: Int
    var activeTaskTitle: String
    var statusSummary: String
    var severity: String // idle | running | pending | alert
    var updatedAt: Double

    static let empty = FarmLiveActivitySnapshot(
        runningCount: 0,
        pendingConfirmCount: 0,
        alertCount: 0,
        activeTaskTitle: "当前无运行中任务",
        statusSummary: "待机中",
        severity: "idle",
        updatedAt: 0
    )
}

#if canImport(ActivityKit)
@available(iOS 16.2, *)
struct FarmLiveActivityAttributes: ActivityAttributes {
    public struct ContentState: Codable, Hashable {
        var runningCount: Int
        var pendingConfirmCount: Int
        var alertCount: Int
        var activeTaskTitle: String
        var statusSummary: String
        var severity: String
        var updatedAt: Double

        init(from snapshot: FarmLiveActivitySnapshot) {
            self.runningCount = snapshot.runningCount
            self.pendingConfirmCount = snapshot.pendingConfirmCount
            self.alertCount = snapshot.alertCount
            self.activeTaskTitle = snapshot.activeTaskTitle
            self.statusSummary = snapshot.statusSummary
            self.severity = snapshot.severity
            self.updatedAt = snapshot.updatedAt
        }
    }

    var workspaceLabel: String
}
#endif
