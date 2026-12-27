// AI Farm Monitor · 灵动岛 Live Activity 视图与设置卡片
// 重要说明：
//   1. 苹果系统限制：灵动岛上不支持直接执行业务确认/批准操作；点击灵动岛通过
//      aifarm://console/confirm 深链跳回 App 控制台待确认页；
//   2. 当前无 APNs 证书，Live Activity 由前台 30 秒轮询占位更新，需配合 macOS Xcode
//      添加 Widget Extension Target 后方可真机运行灵动岛。
import SwiftUI

#if canImport(WidgetKit) && canImport(ActivityKit)
import WidgetKit
import ActivityKit

@available(iOS 16.2, *)
struct FarmLiveActivityWidget: Widget {
    var body: some WidgetConfiguration {
        ActivityConfiguration(for: FarmLiveActivityAttributes.self) { context in
            let st = context.state
            VStack(alignment: .leading, spacing: 6) {
                HStack(spacing: 8) {
                    Circle()
                        .fill(statusDotColor(st.severity))
                        .frame(width: 8, height: 8)
                    Text(st.statusSummary)
                        .font(.system(size: 13, weight: .bold))
                    Spacer()
                    Text("运行 \(st.runningCount) · 待确认 \(st.pendingConfirmCount) · 告警 \(st.alertCount)")
                        .font(.system(size: 11, weight: .medium, design: .monospaced))
                }
                Text(st.activeTaskTitle)
                    .font(.system(size: 12))
                    .lineLimit(1)
                Text("点击前往控制台确认（灵动岛不支持直接批准）")
                    .font(.system(size: 10))
                    .foregroundStyle(.secondary)
            }
            .padding(12)
            .widgetURL(URL(string: "aifarm://console/confirm"))
        } dynamicIsland: { context in
            let st = context.state
            return DynamicIsland {
                DynamicIslandExpandedRegion(.leading) {
                    HStack(spacing: 4) {
                        Circle()
                            .fill(statusDotColor(st.severity))
                            .frame(width: 8, height: 8)
                        Text(st.statusSummary)
                            .font(.system(size: 12, weight: .bold))
                    }
                }
                DynamicIslandExpandedRegion(.trailing) {
                    Text("跑\(st.runningCount)/待\(st.pendingConfirmCount)/警\(st.alertCount)")
                        .font(.system(size: 11, weight: .semibold, design: .monospaced))
                }
                DynamicIslandExpandedRegion(.center) {
                    Text(st.activeTaskTitle)
                        .font(.system(size: 12.5, weight: .semibold))
                        .lineLimit(1)
                }
                DynamicIslandExpandedRegion(.bottom) {
                    Text("点击跳转控制台确认页（苹果限制：岛上不能直接点确认）")
                        .font(.system(size: 10.5))
                        .foregroundStyle(.secondary)
                }
            } compactLeading: {
                Circle()
                    .fill(statusDotColor(st.severity))
                    .frame(width: 8, height: 8)
            } compactTrailing: {
                Text(st.alertCount > 0 ? "!\(st.alertCount)" : "\(st.runningCount)/\(st.pendingConfirmCount)")
                    .font(.system(size: 11, weight: .bold, design: .monospaced))
                    .foregroundStyle(statusDotColor(st.severity))
            } minimal: {
                Image(systemName: st.alertCount > 0 ? "exclamationmark.triangle.fill" : "cpu")
                    .font(.system(size: 11))
                    .foregroundStyle(statusDotColor(st.severity))
            }
            .widgetURL(URL(string: "aifarm://console/confirm"))
        }
    }

    private func statusDotColor(_ severity: String) -> Color {
        switch severity {
        case "alert": return Color.red
        case "pending": return Color.orange
        case "running": return Color.blue
        default: return Color.green
        }
    }
}
#endif

// MARK: - App 内灵动岛状态预览与开关卡片（Console / Settings 通用）

struct LiveActivityStatusCard: View {
    @EnvironmentObject var store: FarmStore

    var body: some View {
        let snap = store.currentLiveActivitySnapshot
        return VStack(alignment: .leading, spacing: 10) {
            SectionHeader(title: "灵动岛实时状态（Live Activity）", subtitle: "胶囊显示运行 / 待确认 / 告警；点击跳转控制台确认页")
            HStack(spacing: 10) {
                Circle()
                    .fill(capsuleColor(snap.severity))
                    .frame(width: 9, height: 9)
                VStack(alignment: .leading, spacing: 2) {
                    Text("运行 \(snap.runningCount) · 待确认 \(snap.pendingConfirmCount) · 告警 \(snap.alertCount)")
                        .font(.system(size: 12.5, weight: .bold, design: .monospaced))
                        .foregroundStyle(Color.white)
                    Text(snap.activeTaskTitle)
                        .font(.system(size: 11))
                        .foregroundStyle(Color.white.opacity(0.8))
                        .lineLimit(1)
                }
                Spacer(minLength: 0)
                Image(systemName: "arrow.up.right.circle.fill")
                    .font(.system(size: 14))
                    .foregroundStyle(Color.white.opacity(0.85))
            }
            .padding(.horizontal, 14)
            .padding(.vertical, 10)
            .background(Capsule().fill(Color.black.opacity(0.9)))

            Toggle(isOn: Binding(
                get: { store.liveActivityEnabled },
                set: { store.setLiveActivityEnabled($0) }
            )) {
                Text("启用前台轮询灵动岛状态")
                    .font(.system(size: 14, weight: .medium))
                    .foregroundStyle(Theme.text)
            }
            .tint(Theme.brandDeep)

            KeyValueRow(key: "运行状态", value: store.liveActivityStatusText,
                        valueColor: store.liveActivityActive ? Theme.ok : Theme.subtext)
            Text("限制说明：① 苹果系统限制灵动岛上不能直接点击确认，轻点胶囊将跳转本应用控制台待确认页；② 无 APNs 证书时仅通过前台 30 秒轮询占位更新，真机后台实时推送需 APNs 证书与 Widget Extension Target。")
                .font(.system(size: 11.5))
                .foregroundStyle(Theme.faint)
                .fixedSize(horizontal: false, vertical: true)
        }
        .card()
    }

    private func capsuleColor(_ severity: String) -> Color {
        switch severity {
        case "alert": return Theme.bad
        case "pending": return Theme.warn
        case "running": return Theme.info
        default: return Theme.ok
        }
    }
}
