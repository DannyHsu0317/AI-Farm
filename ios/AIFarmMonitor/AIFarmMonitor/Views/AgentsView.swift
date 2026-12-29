// AI Farm Monitor · Agent 成员列表与详情
import SwiftUI

private let agentFilters: [(String, String)] = [
    ("", "全部"), ("在线", "在线"), ("执行中", "执行中"), ("等待授权", "等待授权"), ("异常", "异常"), ("未连接", "未连接")
]

struct AgentsView: View {
    @EnvironmentObject var store: FarmStore
    @State private var filter: String = ""
    @State private var keyword: String = ""

    private var counts: AgentCounts? { store.agentCounts ?? store.overview?.agents }

    private var filtered: [Agent] {
        store.sortedAgents.filter { a in
            if !filter.isEmpty {
                if filter == "异常" {
                    if !(a.agentState == "异常" || a.agentState == "执行失败") { return false }
                } else if a.agentState != filter {
                    return false
                }
            }
            let k = keyword.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
            if !k.isEmpty {
                let hay = [a.name, a.type ?? "", a.role ?? "", a.duty ?? ""].joined(separator: " ").lowercased()
                if !hay.contains(k) { return false }
            }
            return true
        }
    }

    var body: some View {
        ZStack {
            Theme.bg.ignoresSafeArea()
            ScrollView {
                VStack(spacing: 12) {
                    if let b = store.banner, !b.isEmpty {
                        ErrorBanner(text: b, onRetry: { store.reconnectNow() }, onDismiss: { store.dismissBanner() })
                    }
                    summaryCard
                    filterBar
                    if filtered.isEmpty {
                        EmptyStateView(asset: "StatusIdle", title: "没有符合条件的成员", message: "换个筛选条件或清空搜索关键字再试")
                    } else {
                        ForEach(filtered) { a in
                            NavigationLink {
                                AgentDetailView(agentName: a.name)
                            } label: {
                                AgentRow(agent: a)
                            }
                            .buttonStyle(.plain)
                        }
                    }
                    if store.agents.isEmpty {
                        EmptyStateView(asset: "StatusConnecting", title: "尚未获取到成员数据", message: "下拉刷新或检查与 Windows 主机的连接")
                    }
                }
                .padding(.horizontal, 16)
                .padding(.top, 8)
                .padding(.bottom, 24)
            }
            .refreshable {
                store.refreshAll()
                try? await Task.sleep(nanoseconds: 800_000_000)
            }
        }
        .navigationTitle("Agent 成员")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .navigationBarTrailing) {
                ConnectionPill(state: store.wsState)
            }
        }
        .searchable(text: $keyword, placement: .navigationBarDrawer(displayMode: .automatic), prompt: "搜索成员名称 / 职责")
    }

    private var summaryCard: some View {
        let c = counts ?? AgentCounts(total: 0, online: 0, executing: 0, waitingAuth: 0, unconnected: 0, error: 0, disabled: 0)
        return HStack(spacing: 0) {
            miniStat("在线", "\(c.online)", Theme.ok)
            Divider().frame(height: 30).background(Theme.line)
            miniStat("执行中", "\(c.executing)", Theme.info)
            Divider().frame(height: 30).background(Theme.line)
            miniStat("等待授权", "\(c.waitingAuth)", Theme.warn)
            Divider().frame(height: 30).background(Theme.line)
            miniStat("异常", "\(c.error)", Theme.bad)
            Divider().frame(height: 30).background(Theme.line)
            miniStat("未连接", "\(c.unconnected)", Theme.muted)
        }
        .card(padding: 12)
    }

    private func miniStat(_ title: String, _ value: String, _ color: Color) -> some View {
        VStack(spacing: 3) {
            Text(value)
                .font(.system(size: 19, weight: .heavy, design: .rounded))
                .foregroundStyle(color)
            Text(title)
                .font(.system(size: 10.5, weight: .medium))
                .foregroundStyle(Theme.subtext)
                .lineLimit(1)
                .minimumScaleFactor(0.7)
        }
        .frame(maxWidth: .infinity)
    }

    private var filterBar: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) {
                ForEach(agentFilters, id: \.0) { item in
                    Button {
                        filter = item.0
                    } label: {
                        Text(item.1)
                            .font(.system(size: 13, weight: filter == item.0 ? .bold : .medium))
                            .foregroundStyle(filter == item.0 ? Theme.onBrand : Theme.subtext)
                            .padding(.horizontal, 13)
                            .padding(.vertical, 7)
                            .background(Capsule().fill(filter == item.0 ? Theme.brand : Theme.card))
                            .overlay(Capsule().stroke(filter == item.0 ? Color.clear : Theme.line, lineWidth: 1))
                    }
                    .buttonStyle(.plain)
                }
            }
            .padding(.vertical, 1)
        }
    }
}

// MARK: - 成员行卡片

struct AgentRow: View {
    let agent: Agent

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(alignment: .top, spacing: 12) {
                AvatarView(name: agent.name, avatar: agent.avatar, state: agent.agentState, size: 56)
                VStack(alignment: .leading, spacing: 4) {
                    HStack(spacing: 6) {
                        Text(agent.name)
                            .font(.system(size: 16, weight: .bold))
                            .foregroundStyle(Theme.text)
                            .lineLimit(1)
                        if let t = agent.type, !t.isEmpty {
                            Pill(text: t, color: Theme.purple)
                        }
                    }
                    if let role = agent.role, !role.isEmpty {
                        Text(role + (agent.duty.map { " · " + $0 } ?? ""))
                            .font(.system(size: 12))
                            .foregroundStyle(Theme.subtext)
                            .lineLimit(2)
                    }
                    HStack(spacing: 6) {
                        StatusPill(text: agent.displayState, color: StatusStyle.agentColor(agent.agentState), icon: StatusStyle.agentIcon(agent.agentState))
                        if agent.enabled == false {
                            Pill(text: "已停用", color: Theme.muted)
                        }
                    }
                    .padding(.top, 1)
                    if let dims = agent.statusDimensions {
                        HStack(spacing: 5) {
                            dimPill("配置", dims.config)
                            dimPill("连接", dims.connection)
                            dimPill("执行", dims.execution)
                        }
                        .padding(.top, 2)
                    }
                }
                Spacer(minLength: 0)
                Image(systemName: "chevron.right")
                    .font(.system(size: 12, weight: .semibold))
                    .foregroundStyle(Theme.faint)
                    .padding(.top, 6)
            }

            Divider().background(Theme.line)

            VStack(alignment: .leading, spacing: 6) {
                if let ct = agent.currentTask {
                    infoLine(icon: "play.circle.fill", color: Theme.info, title: "当前任务",
                             value: "\(ct.id) · \(ct.title ?? "未命名任务")")
                } else {
                    infoLine(icon: "tray.fill", color: Theme.faint, title: "当前任务", value: "无")
                }
                infoLine(icon: "heartbeat", color: heartbeatColor, title: "最近心跳", value: heartbeatText)
                if let lc = agent.lastCompletedTask {
                    infoLine(icon: "checkmark.seal.fill", color: Theme.ok, title: "最近完成",
                             value: "\(lc.id) · \(lc.title ?? "未命名任务")（\(Fmt.short(lc.finishedAt))）")
                } else {
                    infoLine(icon: "checkmark.seal", color: Theme.faint, title: "最近完成", value: "暂无已完成任务")
                }
                if let le = agent.lastError {
                    infoLine(icon: "exclamationmark.triangle.fill", color: Theme.bad, title: "最近错误",
                             value: "\(le.taskId) · \(le.failReason ?? "执行失败")")
                }
            }
        }
        .card()
    }

    private var heartbeatColor: Color {
        if agent.heartbeatStale == true { return Theme.warn }
        if agent.lastHeartbeat != nil { return Theme.ok }
        return Theme.faint
    }

    private var heartbeatText: String {
        guard let hb = agent.lastHeartbeat else {
            return agent.heartbeatApplicable == false ? "不适用（\(agent.conn ?? "未接入")）" : "暂无心跳"
        }
        var s = Fmt.relative(hb)
        if let src = agent.lastHeartbeatSource, !src.isEmpty { s += " · 来源：\(src)" }
        if agent.heartbeatStale == true { s += " · 已超时" }
        return s
    }

    private func dimPill(_ title: String, _ dim: StatusDimension?) -> some View {
        let blocked = dim?.blocked == true
        let gate = (dim?.effectiveGate ?? dim?.gate ?? "UNMEASURED").uppercased()
        let text = blocked ? "\(title):受阻" : "\(title):\(dim?.label ?? gate)"
        let color: Color = blocked ? Theme.muted : (gate == "PASS" ? Theme.ok : (gate == "FAIL" ? Theme.bad : Theme.warn))
        return Text(text)
            .font(.system(size: 10, weight: .semibold))
            .foregroundStyle(color)
            .padding(.horizontal, 6)
            .padding(.vertical, 2)
            .background(Capsule().fill(color.opacity(blocked ? 0.08 : 0.14)))
    }

    private func infoLine(icon: String, color: Color, title: String, value: String) -> some View {
        HStack(alignment: .top, spacing: 7) {
            Image(systemName: icon)
                .font(.system(size: 11, weight: .semibold))
                .foregroundStyle(color)
                .frame(width: 16)
                .padding(.top, 1)
            Text(title)
                .font(.system(size: 12))
                .foregroundStyle(Theme.faint)
                .frame(width: 56, alignment: .leading)
            Text(value)
                .font(.system(size: 12.5, weight: .medium))
                .foregroundStyle(Theme.text)
                .lineLimit(2)
                .frame(maxWidth: .infinity, alignment: .leading)
        }
    }
}

// MARK: - 成员详情

struct AgentDetailView: View {
    @EnvironmentObject var store: FarmStore
    let agentName: String

    private var agent: Agent? { store.agent(named: agentName) }

    var body: some View {
        ZStack {
            Theme.bg.ignoresSafeArea()
            ScrollView {
                if let a = agent {
                    VStack(spacing: 12) {
                        headerCard(a)
                        stateCard(a)
                        currentTaskCard(a)
                        heartbeatCard(a)
                        historyCard(a)
                        capabilityCard(a)
                        connectionCard(a)
                    }
                    .padding(.horizontal, 16)
                    .padding(.top, 8)
                    .padding(.bottom, 24)
                } else {
                    EmptyStateView(asset: "StatusOffline", title: "成员不存在或已移除", message: "该成员可能已在 Windows 端被删除，返回列表查看最新成员。")
                }
            }
            .refreshable {
                store.refreshAll()
                try? await Task.sleep(nanoseconds: 800_000_000)
            }
        }
        .navigationTitle(agentName)
        .navigationBarTitleDisplayMode(.inline)
    }

    // MARK: 头部

    private func headerCard(_ a: Agent) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack(alignment: .top, spacing: 14) {
                AvatarView(name: a.name, avatar: a.avatar, state: a.agentState, size: 76)
                VStack(alignment: .leading, spacing: 5) {
                    Text(a.name)
                        .font(.system(size: 21, weight: .heavy, design: .rounded))
                        .foregroundStyle(Theme.text)
                    HStack(spacing: 6) {
                        if let t = a.type, !t.isEmpty { Pill(text: t, color: Theme.purple) }
                        if let r = a.role, !r.isEmpty { Pill(text: r, color: Theme.info) }
                    }
                    if let d = a.duty, !d.isEmpty {
                        Text(d)
                            .font(.system(size: 12.5))
                            .foregroundStyle(Theme.subtext)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }
                Spacer(minLength: 0)
            }
            HStack(spacing: 8) {
                StatusPill(text: a.displayState, color: StatusStyle.agentColor(a.agentState), icon: StatusStyle.agentIcon(a.agentState))
                if let ts = a.taskStatus, !ts.isEmpty {
                    Pill(text: "任务：\(ts)", color: StatusStyle.taskColor(ts), icon: StatusStyle.taskIcon(ts))
                }
                Spacer(minLength: 0)
            }
        }
        .card(padding: 16)
    }

    // MARK: 状态概览

    private func stateCard(_ a: Agent) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            SectionHeader(title: "运行状态")
            HStack(spacing: 12) {
                MascotView(asset: AssetMap.mascotForAgent(a.agentState), size: 66)
                VStack(alignment: .leading, spacing: 3) {
                    Text(stateSummary(a))
                        .font(.system(size: 13.5, weight: .semibold))
                        .foregroundStyle(StatusStyle.agentColor(a.agentState))
                        .fixedSize(horizontal: false, vertical: true)
                    Text(agentStateExplain(a))
                        .font(.system(size: 12))
                        .foregroundStyle(Theme.subtext)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            KeyValueRow(key: "接入方式", value: Fmt.orDash(a.access))
            KeyValueRow(key: "连接状态", value: Fmt.orDash(a.conn), valueColor: a.conn == "可用" ? Theme.ok : Theme.warn)
            if let cs = a.connSource, !cs.isEmpty { KeyValueRow(key: "来源", value: cs) }
            if let cd = a.connDetail, !cd.isEmpty { KeyValueRow(key: "说明", value: cd) }
            if let ct = a.connectionType, !ct.isEmpty { KeyValueRow(key: "连接类型", value: ct) }
            if let ms = a.modelStatus, !ms.isEmpty {
                KeyValueRow(key: "模型服务", value: ms, valueColor: ms == "可用" ? Theme.ok : (ms == "平台内建" || ms == "未探测" || ms == "未配置密钥" ? Theme.muted : Theme.warn))
            }
            if let es = a.executionEnvironmentStatus, !es.isEmpty { KeyValueRow(key: "执行环境", value: es) }
            if let pv = a.provider, !pv.isEmpty { KeyValueRow(key: "Provider", value: pv) }
            if let scope = a.permissionScope, !scope.isEmpty {
                VStack(alignment: .leading, spacing: 5) {
                    Text("权限范围（服务端统一检查）")
                        .font(.system(size: 13))
                        .foregroundStyle(Theme.subtext)
                    TagScroll(tags: scope, color: Theme.purple)
                }
                .padding(.vertical, 4)
            }
            KeyValueRow(key: "累计完成", value: "\(a.completedCount ?? 0) 个任务")
            KeyValueRow(key: "最近运行", value: Fmt.short(a.lastRunAt))
        }
        .card()
    }

    private func stateSummary(_ a: Agent) -> String {
        switch a.agentState ?? "" {
        case "在线": return "已连接，等待任务"
        case "执行中": return "正在执行任务"
        case "等待授权": return "等待人工授权"
        case "执行失败": return "最近一次任务执行失败"
        case "异常": return "运行异常，请检查"
        default: return "未连接到调度台"
        }
    }

    private func agentStateExplain(_ a: Agent) -> String {
        switch a.agentState ?? "" {
        case "在线": return "成员处于可用状态，调度台可以派发新任务。"
        case "执行中": return "成员正在处理任务，下方可查看当前任务与运行时长。"
        case "等待授权": return "任务需要人工确认或授权后才能继续，请到 Windows 端处理。"
        case "执行失败": return "最近一次任务失败，详情见「最近错误」。"
        case "异常": return "检测到异常状态，请到 Windows 端查看运行日志。"
        default: return "当前连接方式为「\(a.conn ?? "未接入")」，未建立可用通道。"
        }
    }

    // MARK: 当前任务

    @ViewBuilder
    private func currentTaskCard(_ a: Agent) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            SectionHeader(title: "当前任务")
            if let ct = a.currentTask {
                NavigationLink {
                    TaskDetailView(taskId: ct.id, projectId: ct.projectId)
                } label: {
                    VStack(alignment: .leading, spacing: 8) {
                        HStack(spacing: 8) {
                            Text(ct.id)
                                .font(.system(size: 13, weight: .bold, design: .monospaced))
                                .foregroundStyle(Theme.info)
                            if let st = ct.status, !st.isEmpty {
                                Pill(text: st, color: StatusStyle.taskColor(st), icon: StatusStyle.taskIcon(st))
                            }
                            Spacer(minLength: 0)
                            Image(systemName: "chevron.right")
                                .font(.system(size: 11, weight: .semibold))
                                .foregroundStyle(Theme.faint)
                        }
                        Text(ct.title ?? "未命名任务")
                            .font(.system(size: 15, weight: .semibold))
                            .foregroundStyle(Theme.text)
                            .multilineTextAlignment(.leading)
                            .fixedSize(horizontal: false, vertical: true)
                        HStack(spacing: 10) {
                            Label("开始 \(Fmt.short(ct.startedAt))", systemImage: "clock")
                                .font(.system(size: 12))
                                .foregroundStyle(Theme.subtext)
                            ElapsedText(startedAt: ct.startedAt, prefix: "已运行 ")
                        }
                    }
                    .padding(12)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(RoundedRectangle(cornerRadius: 12, style: .continuous).fill(Theme.info.opacity(0.08)))
                    .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).stroke(Theme.info.opacity(0.25), lineWidth: 1))
                }
                .buttonStyle(.plain)
            } else {
                HStack(spacing: 8) {
                    Image(systemName: "tray").foregroundStyle(Theme.faint)
                    Text("当前没有正在执行的任务")
                        .font(.system(size: 13))
                        .foregroundStyle(Theme.subtext)
                }
                .padding(.vertical, 8)
            }
        }
        .card()
    }

    // MARK: 心跳

    private func heartbeatCard(_ a: Agent) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            SectionHeader(title: "心跳与最近活动")
            if a.heartbeatApplicable == false {
                NoticeRow(icon: "info.circle.fill", color: Theme.muted, title: "心跳不适用",
                          detail: "该成员的连接方式为「\(a.conn ?? "未接入")」，没有实时心跳通道。")
            } else if a.heartbeatStale == true {
                NoticeRow(icon: "exclamationmark.triangle.fill", color: Theme.warn, title: "心跳已超时",
                          detail: "超过 \(a.heartbeatThresholdSec ?? 600) 秒没有收到该成员的心跳，最后心跳时间：\(Fmt.full(a.lastHeartbeat))。")
            } else if a.lastHeartbeat == nil {
                NoticeRow(icon: "info.circle.fill", color: Theme.muted, title: "暂无心跳记录", detail: "该成员尚未产生心跳或任务记录。")
            } else {
                NoticeRow(icon: "heartbeat.fill", color: Theme.ok, title: "心跳正常",
                          detail: "最近心跳：\(Fmt.full(a.lastHeartbeat))（\(Fmt.relative(a.lastHeartbeat))）")
            }
            KeyValueRow(key: "最后心跳", value: Fmt.full(a.lastHeartbeat))
            KeyValueRow(key: "距今", value: a.lastHeartbeatAgeSec.map { Fmt.age($0) } ?? "—")
            KeyValueRow(key: "来源", value: Fmt.orDash(a.lastHeartbeatSource))
            KeyValueRow(key: "超时阈值", value: "\(a.heartbeatThresholdSec ?? 600) 秒")
            KeyValueRow(key: "配置更新", value: Fmt.full(a.updatedAt))
        }
        .card()
    }

    // MARK: 最近完成 / 最近错误

    private func historyCard(_ a: Agent) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            SectionHeader(title: "最近完成与错误")
            if let lc = a.lastCompletedTask {
                NavigationLink {
                    TaskDetailView(taskId: lc.id, projectId: lc.projectId)
                } label: {
                    HStack(alignment: .top, spacing: 8) {
                        Image(systemName: "checkmark.seal.fill")
                            .foregroundStyle(Theme.ok)
                            .padding(.top, 2)
                        VStack(alignment: .leading, spacing: 2) {
                            Text("最近完成任务：\(lc.id)")
                                .font(.system(size: 13, weight: .semibold))
                                .foregroundStyle(Theme.text)
                            Text("\(lc.title ?? "未命名任务") · 完成于 \(Fmt.full(lc.finishedAt))")
                                .font(.system(size: 12))
                                .foregroundStyle(Theme.subtext)
                                .fixedSize(horizontal: false, vertical: true)
                        }
                        Spacer(minLength: 0)
                        Image(systemName: "chevron.right").font(.system(size: 11)).foregroundStyle(Theme.faint).padding(.top, 3)
                    }
                    .padding(10)
                    .background(RoundedRectangle(cornerRadius: 10, style: .continuous).fill(Theme.ok.opacity(0.10)))
                }
                .buttonStyle(.plain)
            } else {
                Text("暂无已完成任务")
                    .font(.system(size: 13))
                    .foregroundStyle(Theme.subtext)
                    .padding(.vertical, 4)
            }
            if let le = a.lastError {
                NavigationLink {
                    TaskDetailView(taskId: le.taskId, projectId: le.projectId)
                } label: {
                    HStack(alignment: .top, spacing: 8) {
                        Image(systemName: "exclamationmark.triangle.fill")
                            .foregroundStyle(Theme.bad)
                            .padding(.top, 2)
                        VStack(alignment: .leading, spacing: 2) {
                            Text("最近错误：\(le.taskId)")
                                .font(.system(size: 13, weight: .semibold))
                                .foregroundStyle(Theme.text)
                            Text(le.title ?? "未命名任务")
                                .font(.system(size: 12))
                                .foregroundStyle(Theme.subtext)
                            Text("失败原因：\(le.failReason ?? "未记录")")
                                .font(.system(size: 12))
                                .foregroundStyle(Theme.bad)
                                .fixedSize(horizontal: false, vertical: true)
                            Text("时间：\(Fmt.full(le.at))")
                                .font(.system(size: 11.5))
                                .foregroundStyle(Theme.faint)
                        }
                        Spacer(minLength: 0)
                        Image(systemName: "chevron.right").font(.system(size: 11)).foregroundStyle(Theme.faint).padding(.top, 3)
                    }
                    .padding(10)
                    .background(RoundedRectangle(cornerRadius: 10, style: .continuous).fill(Theme.bad.opacity(0.09)))
                }
                .buttonStyle(.plain)
            } else {
                Text("暂无错误记录")
                    .font(.system(size: 13))
                    .foregroundStyle(Theme.subtext)
                    .padding(.vertical, 4)
            }
        }
        .card()
    }

    // MARK: 能力

    @ViewBuilder
    private func capabilityCard(_ a: Agent) -> some View {
        let caps = a.capabilities ?? []
        let fit = a.suitableFor ?? []
        let unfit = a.notSuitableFor ?? []
        let tools = a.tools ?? []
        let dels = a.deliverables ?? []
        if !caps.isEmpty || !fit.isEmpty || !unfit.isEmpty || !tools.isEmpty || !dels.isEmpty {
            VStack(alignment: .leading, spacing: 10) {
                SectionHeader(title: "能力与分工")
                if !caps.isEmpty {
                    labeledTags("能力标签", caps, Theme.info)
                }
                if !fit.isEmpty {
                    labeledTags("适合任务", fit, Theme.ok)
                }
                if !unfit.isEmpty {
                    labeledTags("不适合任务", unfit, Theme.bad)
                }
                if !tools.isEmpty {
                    labeledTags("工具", tools, Theme.purple)
                }
                if !dels.isEmpty {
                    labeledTags("交付物", dels, Theme.brandDeep)
                }
            }
            .card()
        }
    }

    private func labeledTags(_ title: String, _ tags: [String], _ color: Color) -> some View {
        VStack(alignment: .leading, spacing: 5) {
            Text(title)
                .font(.system(size: 12, weight: .medium))
                .foregroundStyle(Theme.subtext)
            TagScroll(tags: tags, color: color)
        }
    }

    // MARK: 接入信息

    private func connectionCard(_ a: Agent) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            SectionHeader(title: "接入信息", subtitle: "来自 Windows 端成员配置（只读）")
            KeyValueRow(key: "成员 ID", value: Fmt.orDash(a.agentId), mono: true)
            KeyValueRow(key: "权限", value: Fmt.orDash(a.permission))
            KeyValueRow(key: "启用", value: a.enabled == false ? "已停用" : "已启用", valueColor: a.enabled == false ? Theme.muted : Theme.ok)
            if let urlStr = a.webUrl, let url = ConfigStore.validateExternalWebURL(urlStr) {
                Link(destination: url) {
                    HStack(spacing: 6) {
                        Image(systemName: "safari.fill")
                        Text("在浏览器中打开成员入口")
                            .lineLimit(1)
                        Spacer(minLength: 0)
                        Image(systemName: "arrow.up.right.square")
                    }
                    .font(.system(size: 13, weight: .semibold))
                    .foregroundStyle(Theme.info)
                    .padding(10)
                    .background(RoundedRectangle(cornerRadius: 10, style: .continuous).fill(Theme.info.opacity(0.10)))
                }
            }
        }
        .card()
    }
}

// MARK: - 实时运行时长（每秒刷新）

struct ElapsedText: View {
    let startedAt: Double?
    var prefix: String = ""

    var body: some View {
        if let s = startedAt, s > 0 {
            TimelineView(.periodic(from: Date(), by: 1.0)) { ctx in
                let sec = max(0, Int((ctx.date.timeIntervalSince1970 * 1000 - s) / 1000))
                Label(prefix + Fmt.duration(sec), systemImage: "timer")
                    .font(.system(size: 12, weight: .medium, design: .monospaced))
                    .foregroundStyle(Theme.info)
            }
        } else {
            EmptyView()
        }
    }
}
