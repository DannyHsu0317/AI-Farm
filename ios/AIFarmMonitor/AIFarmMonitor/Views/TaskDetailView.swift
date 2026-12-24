// AI Farm Monitor · 任务详情
import SwiftUI

struct TaskDetailView: View {
    @EnvironmentObject var store: FarmStore
    let taskId: String
    var projectId: String? = nil

    @State private var detail: TaskDetail?
    @State private var loading: Bool = false
    @State private var errorText: String?

    var body: some View {
        ZStack {
            Theme.bg.ignoresSafeArea()
            ScrollView {
                VStack(spacing: 12) {
                    if let e = errorText, !e.isEmpty {
                        ErrorBanner(text: e, onRetry: { Task { await load(silent: false) } })
                    }
                    if let d = detail {
                        headerCard(d)
                        progressCard(d)
                        goalCard(d)
                        agentCard(d)
                        timeCard(d)
                        if d.status == "已完成" || d.status == "失败" || d.finalResult != nil || d.review != nil {
                            resultCard(d)
                        }
                        if let chain = d.handoffChain, !chain.isEmpty {
                            handoffCard(d, chain: chain)
                        }
                        if let hs = d.handoffs, !hs.isEmpty {
                            handoffEventsCard(hs)
                        }
                        if let logs = d.logs, !logs.isEmpty {
                            taskLogsCard(logs)
                        }
                        if let files = d.files, !files.isEmpty {
                            filesCard(d, files: files)
                        }
                        outputCard(d)
                    } else if loading {
                        VStack(spacing: 10) {
                            ProgressView()
                            Text("正在读取任务 \(taskId) 的详情…")
                                .font(.system(size: 13))
                                .foregroundStyle(Theme.subtext)
                        }
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 40)
                        .card()
                    } else if errorText == nil {
                        EmptyStateView(asset: "StatusIdle", title: "未找到任务 \(taskId)", message: "该任务可能已被移除，或任务编号不正确。")
                    }
                }
                .padding(.horizontal, 16)
                .padding(.top, 8)
                .padding(.bottom, 24)
            }
            .refreshable { await load(silent: false) }
        }
        .navigationTitle("任务 \(taskId)")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .navigationBarTrailing) {
                Button {
                    Task { await load(silent: false) }
                } label: {
                    Image(systemName: "arrow.clockwise")
                        .foregroundStyle(Theme.subtext)
                }
                .accessibilityLabel("刷新任务详情")
            }
        }
        .task {
            await load(silent: false)
        }
        .onChange(of: store.dataVersion) { _ in
            Task { await load(silent: true) }
        }
    }

    @MainActor
    private func load(silent: Bool) async {
        guard let api = store.api else { return }
        if !silent { loading = true }
        do {
            let d = try await api.taskDetail(id: taskId, projectId: projectId)
            detail = d
            errorText = nil
        } catch {
            let msg = (error as? APIError)?.localizedDescription ?? error.localizedDescription
            if detail == nil { errorText = msg }
        }
        loading = false
    }

    // MARK: 头部

    private func headerCard(_ d: TaskDetail) -> some View {
        let color = StatusStyle.taskColor(d.status)
        return VStack(alignment: .leading, spacing: 10) {
            HStack(alignment: .top, spacing: 10) {
                MascotView(asset: AssetMap.mascotForTask(d.status), size: 66)
                VStack(alignment: .leading, spacing: 5) {
                    HStack(spacing: 6) {
                        Text(d.id)
                            .font(.system(size: 13, weight: .bold, design: .monospaced))
                            .foregroundStyle(Theme.info)
                        StatusPill(text: d.status, color: color, icon: StatusStyle.taskIcon(d.status))
                        if let rv = d.review, !rv.isEmpty {
                            Pill(text: StatusStyle.reviewLabel(rv), color: StatusStyle.reviewColor(rv))
                        }
                    }
                    Text(d.title ?? "未命名任务")
                        .font(.system(size: 18, weight: .bold))
                        .foregroundStyle(Theme.text)
                        .fixedSize(horizontal: false, vertical: true)
                    if let pn = d.projectName, !pn.isEmpty {
                        Label(pn, systemImage: "folder.fill")
                            .font(.system(size: 12))
                            .foregroundStyle(Theme.subtext)
                    }
                }
                Spacer(minLength: 0)
            }
        }
        .card(padding: 16)
    }

    // MARK: 进度

    private func progressCard(_ d: TaskDetail) -> some View {
        let color = StatusStyle.taskColor(d.status)
        return VStack(alignment: .leading, spacing: 8) {
            HStack {
                Text("执行阶段")
                    .font(.system(size: 13, weight: .semibold))
                    .foregroundStyle(Theme.text)
                Spacer()
                Text("\(d.progress?.percent ?? 0)%")
                    .font(.system(size: 15, weight: .heavy, design: .rounded))
                    .foregroundStyle(color)
            }
            ProgressBar(percent: d.progress?.percent ?? 0, color: color, height: 10)
            HStack(spacing: 8) {
                Text(d.stage ?? d.progress?.label ?? "—")
                    .font(.system(size: 13, weight: .semibold))
                    .foregroundStyle(color)
                Spacer(minLength: 0)
                if d.status == "运行中" {
                    ElapsedText(startedAt: d.startedAt, prefix: "已运行 ")
                }
            }
            if let basis = d.progress?.basis, !basis.isEmpty {
                Text("说明：\(basis)。进度为按任务状态阶段推算的估算值，并非成员上报的精确百分比。")
                    .font(.system(size: 11.5))
                    .foregroundStyle(Theme.faint)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .card()
    }

    // MARK: 目标与要求

    private func goalCard(_ d: TaskDetail) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            SectionHeader(title: "任务目标与要求")
            KeyValueRow(key: "任务名称", value: Fmt.orDash(d.title))
            if let tt = d.taskType, !tt.isEmpty { KeyValueRow(key: "任务类型", value: tt) }
            if let pt = d.parentTaskId, !pt.isEmpty { KeyValueRow(key: "父任务", value: pt, mono: true) }
            if let deps = d.dependsOn, !deps.isEmpty { KeyValueRow(key: "依赖任务", value: deps.joined(separator: "、"), mono: true) }
            if let dev = d.device, !dev.isEmpty { KeyValueRow(key: "设备", value: dev) }
            if let input = d.input, !input.isEmpty {
                VStack(alignment: .leading, spacing: 4) {
                    Text("输入材料")
                        .font(.system(size: 13))
                        .foregroundStyle(Theme.subtext)
                    VStack(alignment: .leading, spacing: 4) {
                        ForEach(Array(input.enumerated()), id: \.offset) { _, item in
                            HStack(alignment: .top, spacing: 6) {
                                Text("•").foregroundStyle(Theme.faint)
                                Text(item)
                                    .font(.system(size: 13))
                                    .foregroundStyle(Theme.text)
                                    .fixedSize(horizontal: false, vertical: true)
                            }
                        }
                    }
                }
                .padding(.vertical, 4)
            }
            if let expect = d.expect, !expect.isEmpty {
                VStack(alignment: .leading, spacing: 4) {
                    Text("验收标准 / 期望")
                        .font(.system(size: 13))
                        .foregroundStyle(Theme.subtext)
                    Text(expect)
                        .font(.system(size: 13))
                        .foregroundStyle(Theme.text)
                        .fixedSize(horizontal: false, vertical: true)
                        .textSelection(.enabled)
                }
                .padding(.vertical, 4)
            }
            if let basis = d.basis, !basis.isEmpty {
                VStack(alignment: .leading, spacing: 4) {
                    Text("依据 / 背景")
                        .font(.system(size: 13))
                        .foregroundStyle(Theme.subtext)
                    Text(basis)
                        .font(.system(size: 13))
                        .foregroundStyle(Theme.text)
                        .fixedSize(horizontal: false, vertical: true)
                        .textSelection(.enabled)
                }
                .padding(.vertical, 4)
            }
        }
        .card()
    }

    // MARK: 负责成员

    private func agentCard(_ d: TaskDetail) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            SectionHeader(title: "负责成员")
            if let owner = d.owner, !owner.isEmpty {
                let a = store.agent(named: owner)
                NavigationLink {
                    AgentDetailView(agentName: owner)
                } label: {
                    HStack(spacing: 10) {
                        AvatarView(name: owner, avatar: a?.avatar, state: a?.agentState, size: 44)
                        VStack(alignment: .leading, spacing: 2) {
                            Text(owner)
                                .font(.system(size: 15, weight: .semibold))
                                .foregroundStyle(Theme.text)
                            Text(a.map { "\($0.displayState)\(($0.role?.isEmpty == false) ? " · " + ($0.role ?? "") : "")" } ?? "成员详情")
                                .font(.system(size: 12))
                                .foregroundStyle(Theme.subtext)
                        }
                        Spacer(minLength: 0)
                        Image(systemName: "chevron.right")
                            .font(.system(size: 12, weight: .semibold))
                            .foregroundStyle(Theme.faint)
                    }
                    .padding(10)
                    .background(RoundedRectangle(cornerRadius: 12, style: .continuous).fill(Theme.cardSoft))
                }
                .buttonStyle(.plain)
            } else {
                Text("未指定负责成员")
                    .font(.system(size: 13))
                    .foregroundStyle(Theme.subtext)
            }
        }
        .card()
    }

    // MARK: 时间线

    private func timeCard(_ d: TaskDetail) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            SectionHeader(title: "时间信息")
            KeyValueRow(key: "派发时间", value: Fmt.full(d.assignedAt))
            KeyValueRow(key: "开始时间", value: Fmt.full(d.startedAt))
            KeyValueRow(key: "最近更新", value: Fmt.full(d.updatedAt))
            KeyValueRow(key: "结束时间", value: Fmt.full(d.finishedAt))
            if let st = d.startedAt, st > 0 {
                HStack(alignment: .top, spacing: 10) {
                    Text("已耗时")
                        .font(.system(size: 13))
                        .foregroundStyle(Theme.subtext)
                        .frame(width: 88, alignment: .leading)
                    if d.status == "运行中" {
                        ElapsedText(startedAt: st, prefix: "")
                    } else {
                        let end = d.finishedAt ?? d.updatedAt ?? (Date().timeIntervalSince1970 * 1000)
                        Text(Fmt.duration(max(0, Int((end - st) / 1000))))
                            .font(.system(size: 13, weight: .medium, design: .monospaced))
                            .foregroundStyle(Theme.text)
                        Spacer(minLength: 0)
                    }
                }
                .padding(.vertical, 4)
            }
        }
        .card()
    }

    // MARK: 最终结果

    private func resultCard(_ d: TaskDetail) -> some View {
        let fr = d.finalResult
        let status = fr?.status ?? d.status
        let color = StatusStyle.taskColor(status)
        return VStack(alignment: .leading, spacing: 8) {
            SectionHeader(title: "最终结果")
            HStack(spacing: 8) {
                StatusPill(text: status, color: color, icon: StatusStyle.taskIcon(status))
                if let rv = fr?.review ?? d.review, !rv.isEmpty {
                    Pill(text: "审核：\(StatusStyle.reviewLabel(rv))", color: StatusStyle.reviewColor(rv))
                }
                Spacer(minLength: 0)
                if let ft = fr?.finishedAt ?? d.finishedAt {
                    Text(Fmt.short(ft))
                        .font(.system(size: 11.5))
                        .foregroundStyle(Theme.faint)
                }
            }
            if let op = fr?.outputPath ?? d.output, !op.isEmpty {
                KeyValueRow(key: "输出说明", value: op)
            }
            if let fr2 = d.failReason ?? fr?.failReason, !fr2.isEmpty {
                NoticeRow(icon: "exclamationmark.triangle.fill", color: Theme.bad, title: "失败原因", detail: fr2)
            }
            if let auth = fr?.authRecord ?? d.authRecord, !auth.isEmpty {
                VStack(alignment: .leading, spacing: 4) {
                    Text("授权记录")
                        .font(.system(size: 12, weight: .medium))
                        .foregroundStyle(Theme.subtext)
                    TextBlock(text: auth, mono: false)
                }
            }
            if let lr = fr?.latestResult, let content = lr.content, !content.isEmpty {
                VStack(alignment: .leading, spacing: 4) {
                    HStack(spacing: 6) {
                        Text("最新结果文件")
                            .font(.system(size: 12, weight: .medium))
                            .foregroundStyle(Theme.subtext)
                        if let name = lr.name, !name.isEmpty {
                            Text(name)
                                .font(.system(size: 11.5, weight: .semibold, design: .monospaced))
                                .foregroundStyle(Theme.info)
                                .lineLimit(1)
                        }
                        if lr.truncated == true {
                            Pill(text: "已截断", color: Theme.warn)
                        }
                    }
                    TextBlock(text: content, mono: true)
                }
            }
            if let rf = fr?.resultFiles, !rf.isEmpty {
                VStack(alignment: .leading, spacing: 4) {
                    Text("结果文件")
                        .font(.system(size: 12, weight: .medium))
                        .foregroundStyle(Theme.subtext)
                    ForEach(rf) { f in
                        fileLink(d, f)
                    }
                }
            }
            if let lg = fr?.log ?? d.log, !lg.isEmpty {
                VStack(alignment: .leading, spacing: 4) {
                    Text("结果日志")
                        .font(.system(size: 12, weight: .medium))
                        .foregroundStyle(Theme.subtext)
                    TextBlock(text: lg, mono: true, maxHeight: 180)
                }
            }
        }
        .card()
    }

    // MARK: 多 Agent 交接链

    private func handoffCard(_ d: TaskDetail, chain: [HandoffStep]) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            SectionHeader(title: "多 Agent 交接关系", subtitle: "按时间顺序：负责成员与派发 / 交接 / 回收 / 审核记录", trailing: "\(chain.count) 步")
            VStack(alignment: .leading, spacing: 0) {
                ForEach(Array(chain.enumerated()), id: \.element.id) { idx, step in
                    HStack(alignment: .top, spacing: 10) {
                        VStack(spacing: 0) {
                            Circle()
                                .fill(chainColor(step.type).opacity(0.9))
                                .frame(width: 10, height: 10)
                                .padding(.top, 4)
                            if idx < chain.count - 1 {
                                Rectangle()
                                    .fill(Theme.line)
                                    .frame(width: 2)
                                    .frame(minHeight: 28)
                            }
                        }
                        .frame(width: 12)
                        VStack(alignment: .leading, spacing: 3) {
                            HStack(spacing: 6) {
                                Text(step.type ?? "记录")
                                    .font(.system(size: 12.5, weight: .bold))
                                    .foregroundStyle(chainColor(step.type))
                                if let ag = step.agent, !ag.isEmpty {
                                    Text(ag)
                                        .font(.system(size: 12, weight: .semibold))
                                        .foregroundStyle(Theme.text)
                                }
                                Spacer(minLength: 0)
                                Text(Fmt.short(step.at))
                                    .font(.system(size: 11))
                                    .foregroundStyle(Theme.faint)
                            }
                            if let c = step.content, !c.isEmpty {
                                Text(c)
                                    .font(.system(size: 12.5))
                                    .foregroundStyle(Theme.subtext)
                                    .fixedSize(horizontal: false, vertical: true)
                            }
                        }
                        .padding(.bottom, idx < chain.count - 1 ? 12 : 0)
                    }
                }
            }
        }
        .card()
    }

    private func chainColor(_ type: String?) -> Color {
        let t = type ?? ""
        if t.contains("交接") { return Theme.purple }
        if t.contains("派发") { return Theme.info }
        if t.contains("失败") || t.contains("退回") { return Theme.bad }
        if t.contains("完成") || t.contains("审核") || t.contains("结果") { return Theme.ok }
        if t.contains("回收") { return Theme.warn }
        return Theme.muted
    }

    private func handoffEventsCard(_ events: [HandoffEvent]) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            SectionHeader(title: "交接记录", subtitle: "事件流中带交接字段的记录")
            ForEach(events) { e in
                HStack(alignment: .top, spacing: 8) {
                    Image(systemName: "arrow.left.arrow.right.circle.fill")
                        .font(.system(size: 12))
                        .foregroundStyle(Theme.purple)
                        .padding(.top, 2)
                    VStack(alignment: .leading, spacing: 2) {
                        HStack(spacing: 6) {
                            if let m = e.member, !m.isEmpty {
                                Text(m).font(.system(size: 12.5, weight: .semibold)).foregroundStyle(Theme.text)
                            }
                            if let t = e.type, !t.isEmpty {
                                Text(t).font(.system(size: 12)).foregroundStyle(Theme.purple)
                            }
                            Spacer(minLength: 0)
                            Text(Fmt.short(e.at)).font(.system(size: 11)).foregroundStyle(Theme.faint)
                        }
                        if let c = e.content, !c.isEmpty {
                            Text(c)
                                .font(.system(size: 12.5))
                                .foregroundStyle(Theme.subtext)
                                .fixedSize(horizontal: false, vertical: true)
                        }
                    }
                }
                .padding(10)
                .background(RoundedRectangle(cornerRadius: 10, style: .continuous).fill(Theme.purple.opacity(0.07)))
            }
        }
        .card()
    }

    // MARK: 任务日志

    private func taskLogsCard(_ logs: [TaskLogEvent]) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            SectionHeader(title: "任务日志", subtitle: "事件流中与该任务相关的记录", trailing: "\(logs.count) 条")
            ForEach(logs) { e in
                HStack(alignment: .top, spacing: 8) {
                    Circle()
                        .fill(StatusStyle.levelColor(e.level))
                        .frame(width: 6, height: 6)
                        .padding(.top, 5)
                    VStack(alignment: .leading, spacing: 2) {
                        HStack(spacing: 6) {
                            Text(Fmt.time(e.at))
                                .font(.system(size: 11, weight: .medium, design: .monospaced))
                                .foregroundStyle(Theme.faint)
                            if let t = e.type, !t.isEmpty {
                                Text(t).font(.system(size: 11.5, weight: .semibold)).foregroundStyle(StatusStyle.levelColor(e.level))
                            }
                            if let m = e.member, !m.isEmpty {
                                Text("@\(m)").font(.system(size: 11.5)).foregroundStyle(Theme.subtext)
                            }
                        }
                        Text(e.content ?? "")
                            .font(.system(size: 12.5))
                            .foregroundStyle(Theme.text)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    Spacer(minLength: 0)
                }
                .padding(.vertical, 3)
            }
        }
        .card()
    }

    // MARK: 文件

    private func filesCard(_ d: TaskDetail, files: [ProjectFile]) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            SectionHeader(title: "相关文件", subtitle: "来自项目输出 / 交接 / 待确认目录（只读）", trailing: "\(files.count) 个")
            ForEach(files) { f in
                fileLink(d, f)
            }
        }
        .card()
    }

    @ViewBuilder
    private func fileLink(_ d: TaskDetail, _ f: ProjectFile) -> some View {
        let pid = d.projectId ?? d.project?.id ?? ""
        if f.previewable == true && !pid.isEmpty {
            NavigationLink {
                FilePreviewView(projectId: pid, rel: f.rel, name: f.name)
            } label: {
                fileRow(f, chevron: true)
            }
            .buttonStyle(.plain)
        } else {
            fileRow(f, chevron: false)
        }
    }

    private func fileRow(_ f: ProjectFile, chevron: Bool) -> some View {
        HStack(spacing: 8) {
            Image(systemName: f.previewable == true ? "doc.text.fill" : "doc.fill")
                .font(.system(size: 14))
                .foregroundStyle(f.previewable == true ? Theme.info : Theme.faint)
            VStack(alignment: .leading, spacing: 2) {
                Text(f.name)
                    .font(.system(size: 12.5, weight: .semibold))
                    .foregroundStyle(Theme.text)
                    .lineLimit(1)
                HStack(spacing: 6) {
                    Text(f.rel)
                        .font(.system(size: 11, design: .monospaced))
                        .foregroundStyle(Theme.faint)
                        .lineLimit(1)
                    Text(Fmt.bytes(f.size))
                        .font(.system(size: 11))
                        .foregroundStyle(Theme.faint)
                }
                if let mb = f.matchedBy, !mb.isEmpty {
                    Text("匹配方式：\(mb)")
                        .font(.system(size: 10.5))
                        .foregroundStyle(Theme.faint)
                }
            }
            Spacer(minLength: 0)
            if f.previewable != true {
                Pill(text: "不可预览", color: Theme.muted)
            }
            if chevron {
                Image(systemName: "chevron.right")
                    .font(.system(size: 11, weight: .semibold))
                    .foregroundStyle(Theme.faint)
            }
        }
        .padding(9)
        .background(RoundedRectangle(cornerRadius: 10, style: .continuous).fill(Theme.cardSoft))
    }

    // MARK: 输出摘要

    @ViewBuilder
    private func outputCard(_ d: TaskDetail) -> some View {
        if let op = d.outputPreview, !op.isEmpty {
            VStack(alignment: .leading, spacing: 6) {
                SectionHeader(title: "输出摘要", trailing: d.outputTruncated == true ? "已截断" : nil)
                TextBlock(text: op, mono: false)
            }
            .card()
        }
    }
}
