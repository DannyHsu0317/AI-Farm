// AI Farm Monitor · 云端任务详情与结果查看
import SwiftUI
import UIKit

struct CloudTaskDetailView: View {
    @EnvironmentObject var store: FarmStore
    let initialTask: CloudTaskItem

    @State private var task: CloudTaskItem?
    @State private var loading: Bool = false
    @State private var errorText: String?
    @State private var copiedHint: Bool = false
    @State private var showRejectConfirm: Bool = false
    @State private var acting: Bool = false
    @State private var showReviewConfirm = false
    @State private var reviewVerdict: CloudReviewVerdict = .approve

    private var current: CloudTaskItem {
        return task ?? initialTask
    }

    private var canReviewResult: Bool {
        let role = store.cloudHealth?.accessRole
        return current.status == "done_unverified" && (role == "admin" || role == "member")
    }

    var body: some View {
        ZStack {
            Theme.bg.ignoresSafeArea()
            ScrollView {
                VStack(spacing: 12) {
                    if let err = errorText, !err.isEmpty {
                        ErrorBanner(text: err, onRetry: { Task { await reload() } })
                    }
                    summaryCard
                    if current.isPendingApproval && store.cloudHealth?.accessRole == "admin" {
                        approvalBar
                    }
                    if let routing = current.routing {
                        routingCard(routing)
                    }
                    if let flag = current.watchdogFlag {
                        watchdogCard(flag)
                    }
                    if let desc = current.description, !desc.isEmpty {
                        textCard(title: "任务描述", body: desc, copyable: false)
                    }
                    if let res = current.resultText, !res.isEmpty {
                        textCard(title: "执行结果", body: res, copyable: true)
                    }
                    if canReviewResult {
                        reviewActions
                    }
                    if current.workerId?.isEmpty == false || current.routing?.targetExecutor?.isEmpty == false {
                        screenEntryCard
                    }
                    if let errMsg = current.error, !errMsg.isEmpty {
                        textCard(title: "失败原因", body: errMsg, copyable: false)
                    }
                    timeCard
                }
                .padding(.horizontal, 16)
                .padding(.top, 8)
                .padding(.bottom, 24)
            }
            .refreshable { await reload() }
        }
        .navigationTitle("任务 \(current.id)")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .navigationBarTrailing) {
                Button {
                    Task { await reload() }
                } label: {
                    if loading {
                        ProgressView().scaleEffect(0.75)
                    } else {
                        Image(systemName: "arrow.clockwise")
                            .foregroundStyle(Theme.subtext)
                    }
                }
            }
        }
        .task {
            await reload()
        }
        .confirmationDialog("确定拒绝并取消该待审批任务？", isPresented: $showRejectConfirm, titleVisibility: .visible) {
            Button("拒绝并取消", role: .destructive) {
                acting = true
                Task {
                    _ = await store.rejectCloudTask(id: current.id)
                    await reload()
                    acting = false
                }
            }
            Button("取消", role: .cancel) {}
        }
    }

    private var reviewActions: some View {
        VStack(alignment: .leading, spacing: 12) {
            SectionHeader(title: "复核执行结果")
            Button {
                reviewVerdict = .approve
                showReviewConfirm = true
            } label: {
                Label("复核通过", systemImage: "checkmark.circle")
                    .foregroundStyle(Theme.onAccent)
                    .frame(maxWidth: .infinity, minHeight: 44)
            }
            .buttonStyle(.borderedProminent)
            .tint(Theme.accentFill)

            Button {
                reviewVerdict = .reject
                showReviewConfirm = true
            } label: {
                Label("退回队列", systemImage: "arrow.uturn.backward")
                    .frame(maxWidth: .infinity, minHeight: 44)
            }
            .buttonStyle(.bordered)
        }
        .disabled(acting || loading)
        .card()
        .confirmationDialog(
            reviewVerdict == .approve ? "确认复核通过？" : "确认退回队列？",
            isPresented: $showReviewConfirm,
            titleVisibility: .visible
        ) {
            if reviewVerdict == .approve {
                Button("确认通过") { Task { await review(.approve) } }
            } else {
                Button("确认退回队列", role: .destructive) { Task { await review(.reject) } }
            }
            Button("取消", role: .cancel) {}
        } message: {
            if reviewVerdict == .reject {
                Text("任务退回后可被执行器重新领取。")
            }
        }
    }

    private func review(_ verdict: CloudReviewVerdict) async {
        guard !acting else { return }
        acting = true
        defer { acting = false }
        do {
            task = try await store.verifyCloudTask(id: current.id, verdict: verdict)
            errorText = nil
        } catch {
            errorText = error.localizedDescription
        }
    }

    private var summaryCard: some View {
        let st = current.isPendingApproval ? "pending_approval" : (current.status ?? "unknown")
        return VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 6) {
                Text(current.id)
                    .font(.system(size: 13, weight: .bold, design: .monospaced))
                    .foregroundStyle(Theme.info)
                Pill(text: st == "done_unverified" ? "待复核" : (st == "verified" ? "已复核" : st), color: (st == "done" || st == "verified") ? Theme.ok : (st == "failed" ? Theme.bad : Theme.warn))
                Pill(text: current.workspace ?? "shared", color: Theme.purple)
                Pill(text: "P\(current.effectivePriority)", color: Theme.info)
            }
            Text(current.title ?? "未命名任务")
                .font(.system(size: 17, weight: .bold))
                .foregroundStyle(Theme.text)
                .fixedSize(horizontal: false, vertical: true)
            KeyValueRow(key: "创建者", value: Fmt.orDash(current.createdBy))
            KeyValueRow(key: "执行器", value: Fmt.orDash(current.workerId))
            KeyValueRow(key: "尝试次数", value: "\(current.attempts ?? 0)")
            if let tier = current.tier ?? current.modelTier, !tier.isEmpty {
                KeyValueRow(key: "模型档位", value: tier)
            }
        }
        .card()
    }

    private var screenEntryCard: some View {
        return NavigationLink {
            ScreenMonitorView(initialExecutorId: current.workerId ?? current.routing?.targetExecutor)
        } label: {
            HStack(spacing: 10) {
                Image(systemName: "photo.on.rectangle.angled")
                    .font(.system(size: 18, weight: .semibold))
                    .foregroundStyle(Theme.info)
                    .frame(width: 34, height: 34)
                    .background(RoundedRectangle(cornerRadius: 9, style: .continuous).fill(Theme.info.opacity(0.12)))
                VStack(alignment: .leading, spacing: 2) {
                    Text("画面")
                        .font(.system(size: 14.5, weight: .bold))
                        .foregroundStyle(Theme.text)
                    Text("查看执行器最新截图、更新时间与最近 20 张历史")
                        .font(.system(size: 12))
                        .foregroundStyle(Theme.subtext)
                }
                Spacer(minLength: 0)
                Image(systemName: "chevron.right")
                    .font(.system(size: 13, weight: .semibold))
                    .foregroundStyle(Theme.faint)
            }
            .card(padding: 12)
        }
        .buttonStyle(.plain)
    }

    private var approvalBar: some View {
        HStack(spacing: 10) {
            Button {
                acting = true
                Task {
                    _ = await store.approveCloudTask(id: current.id)
                    await reload()
                    acting = false
                }
            } label: {
                HStack(spacing: 5) {
                    Image(systemName: "checkmark.seal.fill")
                    Text("批准派发")
                }
                .font(.system(size: 14, weight: .bold))
                .foregroundStyle(Theme.onOk)
                .frame(maxWidth: .infinity)
                .padding(.vertical, 10)
                .background(RoundedRectangle(cornerRadius: 11, style: .continuous).fill(Theme.okFill))
            }
            .disabled(acting)

            Button {
                showRejectConfirm = true
            } label: {
                HStack(spacing: 5) {
                    Image(systemName: "xmark.circle.fill")
                    Text("拒绝取消")
                }
                .font(.system(size: 14, weight: .bold))
                .foregroundStyle(Theme.bad)
                .frame(maxWidth: .infinity)
                .padding(.vertical, 10)
                .background(RoundedRectangle(cornerRadius: 11, style: .continuous).fill(Theme.bad.opacity(0.12)))
                .overlay(RoundedRectangle(cornerRadius: 11, style: .continuous).stroke(Theme.bad.opacity(0.35), lineWidth: 1))
            }
            .disabled(acting)
        }
        .card(padding: 12)
    }

    private func routingCard(_ r: CloudRoutingInfo) -> some View {
        return VStack(alignment: .leading, spacing: 6) {
            SectionHeader(title: "路由判定")
            KeyValueRow(key: "模式", value: Fmt.orDash(r.mode))
            KeyValueRow(key: "状态", value: Fmt.orDash(r.status))
            KeyValueRow(key: "目标执行器", value: Fmt.orDash(r.targetExecutor))
            if let tid = current.effectiveTicketId {
                KeyValueRow(key: "工单编号", value: tid)
            }
            if let reason = r.effectiveBlockReason, !reason.isEmpty {
                KeyValueRow(key: "拦截原因", value: reason)
            }
            if let by = r.approvedBy, !by.isEmpty {
                KeyValueRow(key: "批准人", value: by)
            }
        }
        .card()
    }

    private func watchdogCard(_ flag: CloudWatchdogFlag) -> some View {
        return VStack(alignment: .leading, spacing: 6) {
            SectionHeader(title: "Watchdog 异常标记")
            KeyValueRow(key: "类型", value: Fmt.orDash(flag.kind), valueColor: Theme.bad)
            if let reason = flag.effectiveReason, !reason.isEmpty {
                KeyValueRow(key: "原因", value: reason)
            }
            if flag.flaggedAt != nil {
                KeyValueRow(key: "标记时间", value: Fmt.full(flag.flaggedAt))
            }
            if let requiresHuman = flag.requiresHumanAction {
                KeyValueRow(
                    key: "需人工处理",
                    value: requiresHuman ? "是（待人工）" : "否",
                    valueColor: requiresHuman ? Theme.bad : Theme.subtext
                )
            } else {
                KeyValueRow(key: "需人工处理", value: "未知", valueColor: Theme.subtext)
            }
            if let blocked = flag.autoRerunBlocked {
                KeyValueRow(
                    key: "禁止自动重跑",
                    value: blocked ? "是" : "否",
                    valueColor: blocked ? Theme.warn : Theme.subtext
                )
            }
        }
        .card()
    }

    private func textCard(title: String, body: String, copyable: Bool) -> some View {
        return VStack(alignment: .leading, spacing: 8) {
            HStack {
                SectionHeader(title: title)
                Spacer()
                if copyable {
                    Button {
                        UIPasteboard.general.string = body
                        copiedHint = true
                    } label: {
                        Text(copiedHint ? "已复制" : "复制")
                            .font(.system(size: 12, weight: .semibold))
                            .foregroundStyle(Theme.info)
                    }
                }
            }
            Text(body)
                .font(.system(size: 13, design: .monospaced))
                .foregroundStyle(Theme.text)
                .textSelection(.enabled)
                .fixedSize(horizontal: false, vertical: true)
        }
        .card()
    }

    private var timeCard: some View {
        return VStack(alignment: .leading, spacing: 6) {
            SectionHeader(title: "时间戳")
            KeyValueRow(key: "创建", value: Fmt.full(current.createdAt))
            KeyValueRow(key: "开始", value: Fmt.full(current.startedAt))
            KeyValueRow(key: "完成", value: Fmt.full(current.finishedAt))
            KeyValueRow(key: "更新", value: Fmt.full(current.updatedAt))
        }
        .card()
    }

    @MainActor
    private func reload() async {
        loading = true
        do {
            let fresh = try await store.fetchCloudTaskDetail(id: initialTask.id)
            task = fresh
            errorText = nil
        } catch {
            errorText = (error as? APIError)?.localizedDescription ?? error.localizedDescription
        }
        loading = false
    }
}
