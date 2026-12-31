// AI Farm Monitor · 云端遥控台（Agent/执行器、任务流、派任务、审批卡、Watchdog 告警）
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
    ("running", "执行中"),
    ("done_unverified", "待复核"),
    ("verified", "已复核"),
    ("done", "已完成"),
    ("failed", "失败"),
    ("cancelled", "已取消")
]

struct ConsoleView: View {
    @EnvironmentObject var store: FarmStore
    @Binding var showSettings: Bool

    @State private var statusFilter: String = ""
    @State private var showCreateSheet: Bool = false
    @State private var rejectTargetId: String? = nil
    @State private var showRejectConfirm: Bool = false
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
                VStack(spacing: 12) {
                    if !store.isCloudConfigured {
                        unconfiguredCard
                    } else {
                        headerCard
                        if let msg = store.cloudActionMessage, !msg.isEmpty {
                            NoticeRow(icon: "checkmark.circle.fill", color: Theme.ok, title: "操作反馈", detail: msg)
                        }
                        if let notice = store.cloudTokenMissingNotice, !notice.isEmpty {
                            NoticeRow(icon: "key.fill", color: Theme.warn, title: "缺少云端令牌", detail: notice)
                        }
                        if let err = store.cloudError, !err.isEmpty {
                            ErrorBanner(text: err, onRetry: { store.refreshCloudConsole(silent: false) })
                        }
                        if !visiblePendingApprovals.isEmpty {
                            approvalSection
                        }
                        if !visibleAlerts.isEmpty {
                            alertsSection
                        }
                        LiveActivityStatusCard()
                        executorsSection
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
        .navigationTitle("云端遥控台")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .navigationBarLeading) {
                Button {
                    showSettings = true
                } label: {
                    Image(systemName: "gearshape.fill")
                        .foregroundStyle(Theme.subtext)
                }
                .accessibilityLabel("设置")
            }
            ToolbarItemGroup(placement: .navigationBarTrailing) {
                if store.isCloudConfigured {
                    NavigationLink {
                        ScreenMonitorView()
                    } label: {
                        Image(systemName: "photo.on.rectangle.angled")
                            .foregroundStyle(Theme.info)
                    }
                    .accessibilityLabel("画面监测")
                    Button {
                        showCreateSheet = true
                    } label: {
                        HStack(spacing: 3) {
                            Image(systemName: "plus.circle.fill")
                            Text("派任务")
                                .font(.system(size: 13.5, weight: .bold))
                        }
                        .foregroundStyle(Theme.brandDeep)
                    }
                    .accessibilityLabel("派发云端任务")
                }
            }
        }
        .sheet(isPresented: $showCreateSheet) {
            CreateTaskSheet()
                .environmentObject(store)
        }
        .confirmationDialog("确定拒绝并取消该待审批任务？", isPresented: $showRejectConfirm, titleVisibility: .visible) {
            Button("拒绝并取消", role: .destructive) {
                if let tid = rejectTargetId {
                    busyId = tid
                    Task {
                        _ = await store.rejectCloudTask(id: tid)
                        busyId = nil
                        rejectTargetId = nil
                    }
                }
            }
            Button("返回", role: .cancel) {
                rejectTargetId = nil
            }
        }
        .onChange(of: store.pendingDeepLinkToConfirm) { jump in
            if jump {
                statusFilter = "pending_approval"
                store.pendingDeepLinkToConfirm = false
            }
        }
    }

    // MARK: 未配置引导

    private var unconfiguredCard: some View {
        VStack(spacing: 14) {
            MascotView(asset: "StatusConnecting", size: 88)
            Text("尚未配置云端遥控台")
                .font(.system(size: 18, weight: .bold))
                .foregroundStyle(Theme.text)
            Text("配置 HTTPS 云端队列地址与 Keychain 访问令牌后，即可查看执行器状态、派发任务、审批 pending_approval 任务并确认 Watchdog 告警。")
                .font(.system(size: 13))
                .foregroundStyle(Theme.subtext)
                .multilineTextAlignment(.center)
            Button {
                showSettings = true
            } label: {
                HStack(spacing: 6) {
                    Image(systemName: "key.fill")
                    Text("前往设置配置 HTTPS 连接")
                        .fontWeight(.bold)
                }
                .font(.system(size: 14.5))
                .foregroundStyle(Theme.onBrand)
                .frame(maxWidth: .infinity)
                .padding(.vertical, 12)
                .background(RoundedRectangle(cornerRadius: 12, style: .continuous).fill(Theme.brand))
            }
        }
        .padding(.vertical, 20)
        .card()
    }

    // MARK: 连接与状态头

    private var headerCard: some View {
        let modeText = store.cloudDispatchMode.isEmpty ? "未知" : store.cloudDispatchMode
        let modeColor = modeText == "auto" ? Theme.ok : Theme.warn
        return VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 8) {
                Pill(
                    text: store.cloudConnected ? "HTTPS 已连接" : "未连接",
                    color: store.cloudConnected ? Theme.ok : Theme.bad,
                    icon: store.cloudConnected ? "lock.shield.fill" : "exclamationmark.triangle.fill"
                )
                Pill(text: "调度：\(modeText)", color: modeColor)
                Spacer(minLength: 0)
                if store.cloudLoading {
                    ProgressView().scaleEffect(0.75)
                }
            }
            if let h = store.cloudHealth {
                Text("身份：\(h.memberId ?? "—")（\(h.accessRole ?? "—")）· 工作区：\(h.workspace ?? "—")")
                    .font(.system(size: 12, design: .monospaced))
                    .foregroundStyle(Theme.subtext)
            }
            HStack(spacing: 0) {
                consoleStat("待审批", "\(visiblePendingApprovals.count)", visiblePendingApprovals.isEmpty ? Theme.muted : Theme.warn)
                Divider().frame(height: 28).background(Theme.line)
                consoleStat("开放告警", "\(visibleAlerts.count)", visibleAlerts.isEmpty ? Theme.muted : Theme.bad)
                Divider().frame(height: 28).background(Theme.line)
                consoleStat("执行中", "\(store.cloudHealth?.queue?.running ?? 0)", Theme.info)
                Divider().frame(height: 28).background(Theme.line)
                consoleStat("队列总数", "\(store.cloudTasks.count)", Theme.text)
            }
            if let dt = store.cloudLastRefreshAt {
                Text("最近同步：\(Fmt.time(dt.timeIntervalSince1970 * 1000)) · 令牌已存入系统 Keychain")
                    .font(.system(size: 11))
                    .foregroundStyle(Theme.faint)
            }
        }
        .card(padding: 12)
    }

    private func consoleStat(_ title: String, _ value: String, _ color: Color) -> some View {
        return VStack(spacing: 2) {
            Text(value)
                .font(.system(size: 18, weight: .heavy, design: .rounded))
                .foregroundStyle(color)
            Text(title)
                .font(.system(size: 10.5, weight: .medium))
                .foregroundStyle(Theme.subtext)
        }
        .frame(maxWidth: .infinity)
    }

    // MARK: 审批卡（pending_approval）

    private var approvalSection: some View {
        VStack(alignment: .leading, spacing: 10) {
            SectionHeader(title: "待审批任务（pending_approval）", subtitle: "非白名单或待确认任务需管理员批准后才进入派发")
            ForEach(visiblePendingApprovals) { task in
                VStack(alignment: .leading, spacing: 8) {
                    HStack(spacing: 6) {
                        Text(task.id)
                            .font(.system(size: 12, weight: .bold, design: .monospaced))
                            .foregroundStyle(Theme.info)
                        Pill(text: task.workspace ?? "shared", color: Theme.purple)
                        Pill(text: "P\(task.effectivePriority)", color: Theme.warn)
                        Spacer(minLength: 0)
                    }
                    Text(task.title ?? "未命名任务")
                        .font(.system(size: 14.5, weight: .bold))
                        .foregroundStyle(Theme.text)
                    if let reason = task.routing?.effectiveBlockReason, !reason.isEmpty {
                        Text("拦截原因：\(reason)")
                            .font(.system(size: 12))
                            .foregroundStyle(Theme.subtext)
                    }
                    HStack(spacing: 8) {
                        Button {
                            busyId = task.id
                            Task {
                                _ = await store.approveCloudTask(id: task.id)
                                busyId = nil
                            }
                        } label: {
                            HStack(spacing: 4) {
                                Image(systemName: "checkmark.seal.fill")
                                Text("批准派发")
                            }
                            .font(.system(size: 13, weight: .bold))
                            .foregroundStyle(Theme.onBrand)
                            .frame(maxWidth: .infinity)
                            .padding(.vertical, 8)
                            .background(RoundedRectangle(cornerRadius: 10, style: .continuous).fill(Theme.ok))
                        }
                        .disabled(busyId == task.id)

                        Button {
                            rejectTargetId = task.id
                            showRejectConfirm = true
                        } label: {
                            HStack(spacing: 4) {
                                Image(systemName: "xmark.circle.fill")
                                Text("拒绝")
                            }
                            .font(.system(size: 13, weight: .bold))
                            .foregroundStyle(Theme.bad)
                            .frame(maxWidth: .infinity)
                            .padding(.vertical, 8)
                            .background(RoundedRectangle(cornerRadius: 10, style: .continuous).fill(Theme.bad.opacity(0.12)))
                            .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous).stroke(Theme.bad.opacity(0.3), lineWidth: 1))
                        }
                        .disabled(busyId == task.id)
                    }
                }
                .padding(11)
                .background(RoundedRectangle(cornerRadius: 12, style: .continuous).fill(Theme.warn.opacity(0.08)))
                .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).stroke(Theme.warn.opacity(0.35), lineWidth: 1))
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
            SectionHeader(title: "Watchdog 开放告警", subtitle: "含画面卡死、等待确认与租约异常；远程推送需 APNs 证书，当前为前台本地轮询通知")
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

    // MARK: 执行器 / Agent 状态

    private var executorsSection: some View {
        let items = store.cloudExecutors
        return VStack(alignment: .leading, spacing: 10) {
            SectionHeader(title: "执行器状态", subtitle: "云端队列活跃执行器与画面上报节点")
            if items.isEmpty {
                Text("当前无活跃执行器（真实状态，不伪造在线）")
                    .font(.system(size: 12.5))
                    .foregroundStyle(Theme.faint)
            } else {
                ForEach(items) { ex in
                    HStack(spacing: 10) {
                        Circle()
                            .fill(ex.isBusy ? Theme.info : (ex.isOnline ? Theme.ok : Theme.muted))
                            .frame(width: 9, height: 9)
                        VStack(alignment: .leading, spacing: 2) {
                            HStack(spacing: 6) {
                                Text(ex.name)
                                    .font(.system(size: 13.5, weight: .bold))
                                    .foregroundStyle(Theme.text)
                                Pill(text: ex.source, color: Theme.muted)
                            }
                            if let tid = ex.currentTaskId, !tid.isEmpty {
                                Text("当前任务：\(tid) \(ex.currentTaskTitle ?? "")")
                                    .font(.system(size: 11.5))
                                    .foregroundStyle(Theme.subtext)
                                    .lineLimit(1)
                            }
                        }
                        Spacer(minLength: 0)
                        Text(ex.stateLabel)
                            .font(.system(size: 11.5, weight: .semibold))
                            .foregroundStyle(ex.isBusy ? Theme.info : (ex.isOnline ? Theme.ok : Theme.muted))
                    }
                    .padding(.vertical, 4)
                }
            }
        }
        .card()
    }

    // MARK: 任务流（按 workspace 过滤）

    private var taskStreamSection: some View {
        VStack(alignment: .leading, spacing: 10) {
            SectionHeader(title: "云端任务流", subtitle: "按工作区与状态过滤，点击查看详情与结果")
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 8) {
                    ForEach(consoleWorkspaces, id: \.0) { ws in
                        Button {
                            store.cloudWorkspaceFilter = ws.0
                        } label: {
                            Text(ws.1)
                                .font(.system(size: 12.5, weight: store.cloudWorkspaceFilter == ws.0 ? .bold : .medium))
                                .foregroundStyle(store.cloudWorkspaceFilter == ws.0 ? Theme.onBrand : Theme.subtext)
                                .padding(.horizontal, 12)
                                .padding(.vertical, 6)
                                .background(Capsule().fill(store.cloudWorkspaceFilter == ws.0 ? Theme.brand : Theme.cardSoft))
                                .overlay(Capsule().stroke(store.cloudWorkspaceFilter == ws.0 ? Color.clear : Theme.line, lineWidth: 1))
                        }
                        .buttonStyle(.plain)
                    }
                }
            }
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 6) {
                    ForEach(consoleStatuses, id: \.0) { st in
                        Button {
                            statusFilter = st.0
                        } label: {
                            Text(st.1)
                                .font(.system(size: 12, weight: statusFilter == st.0 ? .bold : .medium))
                                .foregroundStyle(statusFilter == st.0 ? Theme.info : Theme.subtext)
                                .padding(.horizontal, 10)
                                .padding(.vertical, 5)
                                .background(Capsule().fill(statusFilter == st.0 ? Theme.info.opacity(0.14) : Theme.cardSoft))
                        }
                        .buttonStyle(.plain)
                    }
                }
            }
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
                Pill(text: st, color: color)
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
