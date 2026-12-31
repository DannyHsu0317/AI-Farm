// AI Farm Monitor · 云端任务与待处理事项
import SwiftUI

private let consoleWorkspaces: [(String, String)] = [
    ("", "全部工作区"),
    ("engineering", "engineering"),
    ("accounting", "accounting"),
    ("shared", "shared")
]

private let consoleStatuses: [(String, String)] = [
    ("", "全部"),
    ("pending_approval", "待审批"),
    ("pending", "排队"),
    ("claimed", "已领取"),
    ("running", "执行中"),
    ("done_unverified", "待复核"),
    ("verified", "已复核"),
    ("done", "已完成"),
    ("failed", "失败"),
    ("cancelled", "已取消")
]

enum ConsoleScope: Hashable {
    case tasks
    case attention
}

struct ConsoleView: View {
    @EnvironmentObject var store: FarmStore
    @Binding var scope: ConsoleScope

    @State private var statusFilter: String = ""
    @State private var showCreateSheet: Bool = false
    @State private var busyId: String? = nil

    private var filteredTasks: [CloudTaskItem] {
        return store.cloudTasks.filter { t in
            if !store.cloudWorkspaceFilter.isEmpty && (t.workspace ?? "shared") != store.cloudWorkspaceFilter {
                return false
            }
            if !statusFilter.isEmpty {
                if statusFilter == "pending_approval" {
                    if !t.isPendingApproval { return false }
                } else if (t.status ?? "") != statusFilter {
                    return false
                }
            }
            return true
        }
    }

    private var visiblePendingApprovals: [CloudTaskItem] {
        return store.pendingApprovalTasks.filter { t in
            if !store.cloudWorkspaceFilter.isEmpty && (t.workspace ?? "shared") != store.cloudWorkspaceFilter {
                return false
            }
            return true
        }
    }

    private var visiblePendingReviews: [CloudTaskItem] {
        store.pendingReviewTasks.filter { task in
            store.cloudWorkspaceFilter.isEmpty || (task.workspace ?? "shared") == store.cloudWorkspaceFilter
        }
    }

    private var visibleAlerts: [CloudAlertItem] {
        return store.openCloudAlerts.filter { a in
            if !store.cloudWorkspaceFilter.isEmpty && (a.workspace ?? "shared") != store.cloudWorkspaceFilter {
                return false
            }
            return true
        }
    }

    var body: some View {
        ZStack {
            Theme.bg.ignoresSafeArea()
            ScrollView {
                LazyVStack(spacing: 12) {
                    connectionStatus
                    if let msg = store.cloudActionMessage, !msg.isEmpty {
                        NoticeRow(icon: "checkmark.circle.fill", color: Theme.ok, title: "操作反馈", detail: msg)
                    }
                    if let err = store.cloudError, !err.isEmpty {
                        ErrorBanner(text: err, onRetry: { store.refreshCloudConsole(silent: false) })
                    }
                    scopePicker
                    filters
                    if scope == .attention {
                        attentionSection
                    } else {
                        taskStreamSection
                    }
                }
                .padding(.horizontal, 16)
                .padding(.top, 8)
                .padding(.bottom, 24)
            }
            .refreshable {
                store.refreshCloudConsole(silent: false)
                try? await Task.sleep(nanoseconds: 700_000_000)
            }
        }
        .navigationTitle("云端任务")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .navigationBarTrailing) {
                Button {
                    showCreateSheet = true
                } label: {
                    Label("派任务", systemImage: "plus")
                        .foregroundStyle(Theme.brandDeep)
                }
                .accessibilityLabel("派发云端任务")
            }
        }
        .sheet(isPresented: $showCreateSheet) {
            CreateTaskSheet()
                .environmentObject(store)
        }
    }

    private var connectionStatus: some View {
        HStack {
            Label(
                store.cloudConnected ? "已连接云端" : (store.cloudLoading ? "正在同步" : "云端未连接"),
                systemImage: store.cloudConnected ? "checkmark.circle" : "antenna.radiowaves.left.and.right"
            )
            .foregroundStyle(store.cloudConnected ? Theme.ok : Theme.subtext)
            Spacer()
            if let refreshed = store.cloudLastRefreshAt {
                Text(Fmt.time(refreshed.timeIntervalSince1970 * 1000))
                    .accessibilityLabel("最近同步")
                    .foregroundStyle(Theme.subtext)
            }
        }
        .font(.subheadline)
        .padding(.vertical, 4)
    }

    private var scopePicker: some View {
        let count = visiblePendingApprovals.count + visiblePendingReviews.count + visibleAlerts.count
        return Picker("任务视图", selection: $scope) {
            Text("全部任务").tag(ConsoleScope.tasks)
            Text(count == 0 ? "待处理" : "待处理 \(count)").tag(ConsoleScope.attention)
        }
        .pickerStyle(.segmented)
    }

    private var filters: some View {
        HStack {
            Menu {
                Picker("工作区", selection: $store.cloudWorkspaceFilter) {
                    ForEach(consoleWorkspaces, id: \.0) { option in
                        Text(option.1).tag(option.0)
                    }
                }
            } label: {
                Label(
                    consoleWorkspaces.first { $0.0 == store.cloudWorkspaceFilter }?.1 ?? "全部工作区",
                    systemImage: "line.3.horizontal.decrease.circle"
                )
            }
            if scope == .tasks {
                Menu {
                    Picker("任务状态", selection: $statusFilter) {
                        ForEach(consoleStatuses, id: \.0) { option in
                            Text(option.1).tag(option.0)
                        }
                    }
                } label: {
                    Text(statusFilter.isEmpty ? "全部状态" : (consoleStatuses.first { $0.0 == statusFilter }?.1 ?? statusFilter))
                }
            }
            Spacer(minLength: 0)
        }
        .font(.subheadline)
        .tint(Theme.brandDeep)
        .frame(minHeight: 44)
    }

    @ViewBuilder
    private var attentionSection: some View {
        if visiblePendingApprovals.isEmpty && visiblePendingReviews.isEmpty && visibleAlerts.isEmpty {
            EmptyStateView(asset: "StatusIdle", title: "暂无待处理事项", message: "待审批、待复核任务和告警会显示在这里")
                .card()
        }
        if !visiblePendingApprovals.isEmpty {
            attentionTasks("待审批", tasks: visiblePendingApprovals)
        }
        if !visiblePendingReviews.isEmpty {
            attentionTasks("待复核", tasks: visiblePendingReviews)
        }
        if !visibleAlerts.isEmpty {
            alertsSection
        }
    }

    private func attentionTasks(_ title: String, tasks: [CloudTaskItem]) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            SectionHeader(title: title)
            ForEach(tasks) { task in
                NavigationLink {
                    CloudTaskDetailView(initialTask: task)
                } label: {
                    VStack(alignment: .leading, spacing: 4) {
                        cloudTaskRow(task)
                        if let reason = task.routing?.effectiveBlockReason, !reason.isEmpty {
                            Text("拦截原因：\(reason)")
                                .font(.footnote)
                                .foregroundStyle(Theme.subtext)
                        }
                    }
                }
                .buttonStyle(.plain)
            }
        }
        .card()
    }

    // MARK: Watchdog 告警

    private func alertVisualMeta(for kind: String?) -> (label: String, icon: String, color: Color) {
        switch kind ?? "" {
        case "screen_stalled":
            return ("画面疑似卡死", "exclamationmark.octagon.fill", Theme.bad)
        case "screen_waiting_confirm":
            return ("疑似等待人工确认", "hand.raised.fill", Theme.warn)
        case "heartbeat_timeout":
            return ("心跳超时", "heart.slash.fill", Theme.bad)
        case "lease_expired":
            return ("租约过期", "clock.badge.exclamationmark.fill", Theme.bad)
        case "worker_abnormal_exit":
            return ("执行器异常退出", "xmark.octagon.fill", Theme.bad)
        case "max_attempts_exceeded":
            return ("重试耗尽", "arrow.triangle.2.circlepath.circle.fill", Theme.bad)
        default:
            return (kind ?? "alert", "bell.badge.fill", Theme.bad)
        }
    }

    private var alertsSection: some View {
        return VStack(alignment: .leading, spacing: 10) {
            SectionHeader(title: "待确认告警")
            HStack(spacing: 8) {
                Image(systemName: store.localAlertAuthState.canDeliver ? "bell.badge.fill" : "bell.slash")
                    .font(.system(size: 12))
                    .foregroundStyle(store.localAlertAuthState.canDeliver ? Theme.ok : Theme.subtext)
                Text("本地通知：\(store.localAlertAuthState.displayLabel)")
                    .font(.system(size: 11.5))
                    .foregroundStyle(Theme.subtext)
                Spacer(minLength: 0)
                if !store.localAlertAuthState.canDeliver {
                    Button {
                        Task { await store.requestLocalAlertNotificationPermission() }
                    } label: {
                        Text("请求权限")
                            .font(.system(size: 11.5, weight: .bold))
                            .foregroundStyle(Theme.info)
                    }
                }
            }
            ForEach(visibleAlerts) { alert in
                let meta = alertVisualMeta(for: alert.kind)
                VStack(alignment: .leading, spacing: 6) {
                    HStack(spacing: 6) {
                        Pill(text: meta.label, color: meta.color, icon: meta.icon)
                        if let ws = alert.workspace, !ws.isEmpty {
                            Pill(text: ws, color: Theme.purple)
                        }
                        if let tid = alert.taskId, !tid.isEmpty {
                            Text(tid)
                                .font(.system(size: 11.5, weight: .bold, design: .monospaced))
                                .foregroundStyle(Theme.info)
                        }
                        Spacer(minLength: 0)
                        Button {
                            busyId = alert.id
                            Task {
                                _ = await store.ackCloudAlert(id: alert.id, note: "iOS 遥控台已确认")
                                busyId = nil
                            }
                        } label: {
                            Text("确认")
                                .font(.system(size: 12, weight: .bold))
                                .foregroundStyle(Theme.info)
                                .padding(.horizontal, 10)
                                .padding(.vertical, 5)
                                .background(Capsule().fill(Theme.info.opacity(0.14)))
                        }
                        .disabled(busyId == alert.id)
                    }
                    if let msg = alert.message, !msg.isEmpty {
                        Text(msg)
                            .font(.system(size: 12.5))
                            .foregroundStyle(Theme.text)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    Text("\(Fmt.short(alert.createdAt))\(alert.autoRerunBlocked == true ? " · 已禁止自动重跑" : "")")
                        .font(.system(size: 11))
                        .foregroundStyle(Theme.faint)
                }
                .padding(10)
                .background(RoundedRectangle(cornerRadius: 12, style: .continuous).fill(meta.color.opacity(0.08)))
                .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).stroke(meta.color.opacity(0.32), lineWidth: 1))
            }
        }
        .card()
    }

    // MARK: 任务流（按 workspace 过滤）

    private var taskStreamSection: some View {
        VStack(alignment: .leading, spacing: 10) {
            if filteredTasks.isEmpty {
                EmptyStateView(asset: "StatusIdle", title: "没有匹配的云端任务", message: "可点击右上角「派任务」新建或切换筛选条件")
            } else {
                ForEach(filteredTasks) { t in
                    NavigationLink {
                        CloudTaskDetailView(initialTask: t)
                    } label: {
                        cloudTaskRow(t)
                    }
                    .buttonStyle(.plain)
                }
            }
        }
        .card()
    }

    private func cloudTaskRow(_ t: CloudTaskItem) -> some View {
        let st = t.isPendingApproval ? "pending_approval" : (t.status ?? "unknown")
        let color = cloudStatusColor(st)
        return VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 6) {
                Text(t.id)
                    .font(.system(size: 12, weight: .bold, design: .monospaced))
                    .foregroundStyle(Theme.info)
                Pill(text: consoleStatuses.first { $0.0 == st }?.1 ?? st, color: color)
                Pill(text: t.workspace ?? "shared", color: Theme.purple)
                Spacer(minLength: 0)
                Text("P\(t.effectivePriority)")
                    .font(.system(size: 11, weight: .bold))
                    .foregroundStyle(Theme.subtext)
            }
            Text(t.title ?? "未命名任务")
                .font(.system(size: 14, weight: .semibold))
                .foregroundStyle(Theme.text)
                .lineLimit(2)
            HStack {
                Text(t.workerId.map { "执行器：\($0)" } ?? "未领取")
                    .font(.system(size: 11.5))
                    .foregroundStyle(Theme.faint)
                Spacer(minLength: 0)
                Text(Fmt.short(t.updatedAt ?? t.createdAt))
                    .font(.system(size: 11.5))
                    .foregroundStyle(Theme.faint)
            }
        }
        .padding(11)
        .background(RoundedRectangle(cornerRadius: 12, style: .continuous).fill(Theme.cardSoft))
        .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).stroke(Theme.line, lineWidth: 1))
    }

    private func cloudStatusColor(_ status: String) -> Color {
        switch status {
        case "done", "verified": return Theme.ok
        case "running", "claimed": return Theme.info
        case "pending_approval", "done_unverified": return Theme.warn
        case "failed": return Theme.bad
        case "cancelled": return Theme.muted
        default: return Theme.purple
        }
    }
}
