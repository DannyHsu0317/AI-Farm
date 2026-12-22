// AI Farm Monitor · 系统健康
// 明确区分四种情况：① Windows 主机离线 ② 主机在线但调度服务停止 ③ 服务正常但 Agent 离线 ④ 数据更新时间过期
import SwiftUI

struct SystemView: View {
    @EnvironmentObject var store: FarmStore
    @Binding var showSettings: Bool

    private var sys: SystemHealth? { store.system }

    var body: some View {
        ZStack {
            Theme.bg.ignoresSafeArea()
            ScrollView {
                VStack(spacing: 12) {
                    if let b = store.banner, !b.isEmpty {
                        ErrorBanner(text: b, onRetry: { store.reconnectNow() }, onDismiss: { store.dismissBanner() })
                    }
                    if let s = sys {
                        if s.stale == true {
                            StaleBanner(title: "数据未更新（已过期）",
                                        detail: "最后一次数据更新在 \(Fmt.full(s.dataUpdatedAt))（\(Fmt.age(store.dataAgeSec))），超过阈值 \(s.staleThresholdSec ?? 120) 秒。下方指标均为历史值，不代表当前实时状态。")
                        }
                        diagnosisCard(s)
                        hostCard(s)
                        dispatchCard(s)
                        tailscaleCard(s)
                        resourceCard(s)
                        agentHeartbeatCard(s)
                        networkCard(s)
                        footerCard(s)
                    } else if store.isConfigured {
                        VStack(spacing: 10) {
                            ProgressView()
                            Text("正在读取系统健康信息…")
                                .font(.system(size: 13))
                                .foregroundStyle(Theme.subtext)
                            Button("重新连接") { store.reconnectNow() }
                                .font(.system(size: 13, weight: .semibold))
                                .foregroundStyle(Theme.info)
                        }
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 40)
                        .card()
                    } else {
                        EmptyStateView(asset: "StatusOffline", title: "尚未配置服务器", message: "请先填写 Windows 主机地址与访问令牌")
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
        .navigationTitle("系统健康")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .navigationBarLeading) {
                ConnectionPill(state: store.wsState)
            }
            ToolbarItem(placement: .navigationBarTrailing) {
                Button {
                    showSettings = true
                } label: {
                    Image(systemName: "gearshape.fill").foregroundStyle(Theme.subtext)
                }
                .accessibilityLabel("设置")
            }
        }
    }

    // MARK: - 四态诊断

    private func diagnosisCard(_ s: SystemHealth) -> some View {
        let d = diagnosis(s)
        return VStack(alignment: .leading, spacing: 10) {
            SectionHeader(title: "状态诊断", subtitle: "四种异常情况分别判定，避免把旧数据当成实时")
            NoticeRow(icon: d.icon, color: d.color, title: d.title, detail: d.detail)

            diagRow(1, "Windows 主机", d.hostOK ? "在线" : "离线 / 不可达",
                    d.hostOK ? "监控服务可访问，主机名 \(s.hostname ?? "—")" : "无法连接到 Windows 主机或监控服务",
                    d.hostOK ? Theme.ok : Theme.bad)
            diagRow(2, "调度服务", (s.dispatch?.running == true) ? "运行中" : "已停止",
                    dispatchDetail(s.dispatch), (s.dispatch?.running == true) ? Theme.ok : Theme.bad)
            diagRow(3, "Agent 状态", agentSummary(s), agentDetail(s), agentColor(s))
            diagRow(4, "数据更新时间", (s.stale == true) ? "已过期" : "正常",
                    "最后更新 \(Fmt.full(s.dataUpdatedAt))（\(Fmt.age(store.dataAgeSec))），阈值 \(s.staleThresholdSec ?? 120) 秒",
                    (s.stale == true) ? Theme.warn : Theme.ok)
        }
        .card()
    }

    private struct Diagnosis {
        let icon: String
        let color: Color
        let title: String
        let detail: String
        let hostOK: Bool
    }

    private func diagnosis(_ s: SystemHealth) -> Diagnosis {
        let hostOK = s.hostOnline == true && (store.isLive || (store.lastRefreshAt.map { Date().timeIntervalSince($0) < 30 } ?? false))
        let dispatchRunning = s.dispatch?.running == true
        let stale = s.stale == true
        let ac = store.agentCounts ?? store.overview?.agents

        if !hostOK {
            return Diagnosis(icon: "wifi.slash", color: Theme.bad, title: "Windows 主机离线或不可达",
                             detail: "无法从 Windows 主机获取实时数据。可能原因：电脑关机 / 休眠、Tailscale 未连接、监控服务未启动，或手机网络中断。当前页面显示的是最后一次成功获取的数据。",
                             hostOK: false)
        }
        if !dispatchRunning {
            let staleNote = stale ? "数据也已过期，任务状态停留在最后一次更新。" : "数据仍较新。"
            return Diagnosis(icon: "bolt.slash.fill", color: Theme.bad, title: "主机在线，但调度服务已停止",
                             detail: "Windows 主机与监控服务正常，但「AI 调度台」没有运行。\(staleNote)请在办公室电脑上重新打开 AI 调度台。",
                             hostOK: true)
        }
        if let c = ac, c.online == 0 && c.total > 0 {
            return Diagnosis(icon: "person.3.fill", color: Theme.warn, title: "服务正常，但所有 Agent 均未连接",
                             detail: "调度服务运行中，但 \(c.total) 个成员都处于未连接 / 异常状态，没有可执行任务的成员。请到 Windows 端检查成员接入配置。",
                             hostOK: true)
        }
        if stale {
            return Diagnosis(icon: "clock.badge.exclamationmark.fill", color: Theme.warn, title: "服务正常，但数据未更新",
                             detail: "超过 \(s.staleThresholdSec ?? 120) 秒没有产生新的数据更新（成员配置、任务记录或事件流均未变化）。请确认调度台是否卡住或处于空闲。",
                             hostOK: true)
        }
        if let c = ac, c.error > 0 {
            return Diagnosis(icon: "exclamationmark.triangle.fill", color: Theme.warn, title: "部分 Agent 异常",
                             detail: "有 \(c.error) 个 Agent 处于异常或执行失败状态，请到成员页查看最近错误。",
                             hostOK: true)
        }
        return Diagnosis(icon: "checkmark.shield.fill", color: Theme.ok, title: "系统运行正常",
                         detail: "Windows 主机在线，调度服务运行中，数据持续更新，没有异常 Agent。",
                         hostOK: true)
    }

    private func dispatchDetail(_ d: DispatchStatus?) -> String {
        guard let d = d else { return "未获取到调度服务状态" }
        if d.running {
            var parts: [String] = []
            if let s = d.source, !s.isEmpty { parts.append("检测方式：\(s)") }
            if let age = d.heartbeatAgeSec { parts.append("心跳 \(Fmt.age(age))") }
            if let p = d.pid { parts.append("PID \(p)") }
            return parts.isEmpty ? "运行中" : parts.joined(separator: " · ")
        }
        return d.note?.isEmpty == false ? (d.note ?? "") : "未检测到 AI 调度台进程或心跳文件"
    }

    private func agentSummary(_ s: SystemHealth) -> String {
        let ac = store.agentCounts ?? store.overview?.agents
        guard let c = ac else { return "—" }
        if c.online == 0 && c.error == 0 { return "全部未连接（\(c.total) 个）" }
        return "\(c.online) 在线 · \(c.error) 异常 · \(c.unconnected) 未连接"
    }

    private func agentDetail(_ s: SystemHealth) -> String {
        let list = s.agents ?? []
        let staleHb = list.filter { $0.heartbeatStale == true }.count
        let withHb = list.filter { $0.lastHeartbeat != nil }.count
        if list.isEmpty { return "暂无成员数据" }
        if staleHb > 0 { return "\(withHb) 个成员有心跳记录，其中 \(staleHb) 个心跳已超时" }
        return "\(withHb) 个成员有心跳记录，无超时"
    }

    private func agentColor(_ s: SystemHealth) -> Color {
        let ac = store.agentCounts ?? store.overview?.agents
        if let c = ac, c.error > 0 { return Theme.warn }
        if let c = ac, c.online == 0 { return Theme.warn }
        return Theme.ok
    }

    private func diagRow(_ n: Int, _ title: String, _ value: String, _ detail: String, _ color: Color) -> some View {
        HStack(alignment: .top, spacing: 9) {
            Text("\(n)")
                .font(.system(size: 11, weight: .bold, design: .rounded))
                .foregroundStyle(.white)
                .frame(width: 18, height: 18)
                .background(Circle().fill(color))
            VStack(alignment: .leading, spacing: 2) {
                HStack(spacing: 6) {
                    Text(title)
                        .font(.system(size: 13, weight: .semibold))
                        .foregroundStyle(Theme.text)
                    Text(value)
                        .font(.system(size: 13, weight: .bold))
                        .foregroundStyle(color)
                }
                Text(detail)
                    .font(.system(size: 11.5))
                    .foregroundStyle(Theme.subtext)
                    .fixedSize(horizontal: false, vertical: true)
            }
            Spacer(minLength: 0)
        }
    }

    // MARK: - 主机

    private func hostCard(_ s: SystemHealth) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            SectionHeader(title: "Windows 主机")
            KeyValueRow(key: "主机状态", value: s.hostOnline == true ? "在线" : "离线",
                        valueColor: s.hostOnline == true ? Theme.ok : Theme.bad)
            KeyValueRow(key: "主机名", value: Fmt.orDash(s.hostname), mono: true)
            KeyValueRow(key: "系统", value: "\(platformName(s.platform)) \(s.osRelease ?? "") \(s.arch ?? "")")
            KeyValueRow(key: "运行时长", value: Fmt.duration(s.uptimeSec))
            KeyValueRow(key: "服务运行", value: Fmt.duration(s.processUptimeSec))
            KeyValueRow(key: "服务端时间", value: Fmt.full(s.serverTime))
            KeyValueRow(key: "数据结构版本", value: store.serverSchemaVersion.map { "schema v\($0)" } ?? "—")
            KeyValueRow(key: "API 版本", value: Fmt.orDash(store.serverApiVersion))
        }
        .card()
    }

    private func platformName(_ p: String?) -> String {
        switch p ?? "" {
        case "win32": return "Windows"
        case "darwin": return "macOS"
        case "linux": return "Linux"
        default: return p ?? "—"
        }
    }

    // MARK: - 调度服务

    private func dispatchCard(_ s: SystemHealth) -> some View {
        let d = s.dispatch
        let running = d?.running == true
        return VStack(alignment: .leading, spacing: 8) {
            SectionHeader(title: "调度服务（AI 调度台）")
            HStack(spacing: 10) {
                Image(systemName: running ? "bolt.circle.fill" : "bolt.slash.fill")
                    .font(.system(size: 24))
                    .foregroundStyle(running ? Theme.ok : Theme.bad)
                VStack(alignment: .leading, spacing: 2) {
                    Text(running ? "运行中" : "已停止")
                        .font(.system(size: 15, weight: .bold))
                        .foregroundStyle(running ? Theme.ok : Theme.bad)
                    Text(running ? "调度台正在运行并持续写入数据" : "调度台未运行，任务不会推进")
                        .font(.system(size: 12))
                        .foregroundStyle(Theme.subtext)
                }
                Spacer(minLength: 0)
            }
            KeyValueRow(key: "检测方式", value: Fmt.orDash(d?.source))
            KeyValueRow(key: "心跳时间", value: Fmt.full(d?.heartbeatAt))
            KeyValueRow(key: "心跳年龄", value: d?.heartbeatAgeSec.map { Fmt.age($0) } ?? "—",
                        valueColor: (d?.heartbeatFresh == true) ? Theme.ok : Theme.warn)
            KeyValueRow(key: "进程 PID", value: d?.pid.map { String($0) } ?? "—", mono: true)
            KeyValueRow(key: "版本", value: Fmt.orDash(d?.version))
            if let n = d?.note, !n.isEmpty {
                NoticeRow(icon: "info.circle.fill", color: Theme.muted, title: "说明", detail: n)
            }
        }
        .card()
    }

    // MARK: - Tailscale

    private func tailscaleCard(_ s: SystemHealth) -> some View {
        let ts = s.tailscale
        return VStack(alignment: .leading, spacing: 8) {
            SectionHeader(title: "Tailscale 网络", subtitle: "远程访问依赖 Tailscale 内网")
            if let ts = ts {
                if ts.available == false {
                    NoticeRow(icon: "questionmark.circle.fill", color: Theme.muted, title: "无法获取 Tailscale 状态",
                              detail: ts.note ?? "Windows 主机上未找到 tailscale 命令，无法读取组网状态。不影响通过局域网访问。")
                } else {
                    HStack(spacing: 8) {
                        Image(systemName: (ts.ok == true) ? "network" : "network.slash")
                            .font(.system(size: 18))
                            .foregroundStyle((ts.ok == true) ? Theme.ok : Theme.warn)
                        Text((ts.ok == true) ? "Tailscale 已连接（\(ts.backendState ?? "—")）" : "Tailscale 未连接（\(ts.backendState ?? "未知")）")
                            .font(.system(size: 13.5, weight: .semibold))
                            .foregroundStyle((ts.ok == true) ? Theme.ok : Theme.warn)
                        Spacer(minLength: 0)
                    }
                    KeyValueRow(key: "本机名称", value: Fmt.orDash(ts.hostName))
                    KeyValueRow(key: "MagicDNS", value: Fmt.orDash(ts.dnsName), mono: true)
                    KeyValueRow(key: "Tailscale IP", value: (ts.ips?.isEmpty == false) ? (ts.ips ?? []).joined(separator: "  ·  ") : "—", mono: true)
                    if let on = ts.online {
                        KeyValueRow(key: "在线状态", value: on ? "在线" : "离线", valueColor: on ? Theme.ok : Theme.bad)
                    }
                    if let po = ts.peersOnline, let pt = ts.peersTotal {
                        KeyValueRow(key: "对端设备", value: "\(po)/\(pt) 在线")
                    }
                    if let n = ts.note, !n.isEmpty {
                        Text(n).font(.system(size: 11.5)).foregroundStyle(Theme.faint)
                    }
                }
            } else {
                Text("暂无 Tailscale 状态数据")
                    .font(.system(size: 13))
                    .foregroundStyle(Theme.subtext)
            }
        }
        .card()
    }

    // MARK: - 资源

    private func resourceCard(_ s: SystemHealth) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            SectionHeader(title: "主机资源", subtitle: "来自监控服务对 Windows 主机的实时采样")
            if let cpu = s.cpu {
                VStack(alignment: .leading, spacing: 5) {
                    HStack(spacing: 6) {
                        Image(systemName: "cpu").font(.system(size: 12)).foregroundStyle(Theme.info)
                        Text("CPU").font(.system(size: 13, weight: .semibold)).foregroundStyle(Theme.text)
                        Spacer(minLength: 0)
                        Text(Fmt.percent(cpu.usagePercent))
                            .font(.system(size: 13, weight: .bold, design: .monospaced))
                            .foregroundStyle(loadColor(cpu.usagePercent))
                    }
                    if let u = cpu.usagePercent {
                        ProgressBar(percent: Int(u.rounded()), color: loadColor(u), height: 8)
                    }
                    Text("\(cpu.model ?? "未知型号") · \(cpu.cores ?? 0) 核" + ((cpu.note?.isEmpty == false) ? " · \(cpu.note ?? "")" : ""))
                        .font(.system(size: 11.5))
                        .foregroundStyle(Theme.faint)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            Divider().background(Theme.line)
            if let m = s.memory {
                VStack(alignment: .leading, spacing: 5) {
                    HStack(spacing: 6) {
                        Image(systemName: "memorychip").font(.system(size: 12)).foregroundStyle(Theme.purple)
                        Text("内存").font(.system(size: 13, weight: .semibold)).foregroundStyle(Theme.text)
                        Spacer(minLength: 0)
                        Text(Fmt.percent(m.usedPercent))
                            .font(.system(size: 13, weight: .bold, design: .monospaced))
                            .foregroundStyle(loadColor(m.usedPercent))
                    }
                    if let u = m.usedPercent {
                        ProgressBar(percent: Int(u.rounded()), color: loadColor(u), height: 8)
                    }
                    Text("已用 \(Fmt.bytes(m.usedBytes)) / 总计 \(Fmt.bytes(m.totalBytes)) · 可用 \(Fmt.bytes(m.freeBytes))")
                        .font(.system(size: 11.5))
                        .foregroundStyle(Theme.faint)
                }
            }
            Divider().background(Theme.line)
            if let d = s.disk {
                VStack(alignment: .leading, spacing: 5) {
                    HStack(spacing: 6) {
                        Image(systemName: "internaldrive").font(.system(size: 12)).foregroundStyle(Theme.warn)
                        Text("磁盘（\(d.path ?? "—")）").font(.system(size: 13, weight: .semibold)).foregroundStyle(Theme.text)
                        Spacer(minLength: 0)
                        Text(Fmt.percent(d.usedPercent))
                            .font(.system(size: 13, weight: .bold, design: .monospaced))
                            .foregroundStyle(loadColor(d.usedPercent))
                    }
                    if let u = d.usedPercent {
                        ProgressBar(percent: Int(u.rounded()), color: loadColor(u), height: 8)
                    }
                    Text("已用 \(Fmt.percent(d.usedPercent)) · 剩余 \(Fmt.bytes(d.freeBytes)) / 总计 \(Fmt.bytes(d.totalBytes))")
                        .font(.system(size: 11.5))
                        .foregroundStyle(Theme.faint)
                }
            }
            if s.cpu == nil && s.memory == nil && s.disk == nil {
                Text("暂无资源数据")
                    .font(.system(size: 13))
                    .foregroundStyle(Theme.subtext)
            }
        }
        .card()
    }

    private func loadColor(_ p: Double?) -> Color {
        guard let p = p else { return Theme.muted }
        if p >= 85 { return Theme.bad }
        if p >= 70 { return Theme.warn }
        return Theme.ok
    }

    // MARK: - Agent 心跳

    private func agentHeartbeatCard(_ s: SystemHealth) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            SectionHeader(title: "Agent 心跳", subtitle: "各成员最近一次心跳与当前状态", trailing: "\(s.agents?.count ?? 0) 位")
            if let list = s.agents, !list.isEmpty {
                ForEach(list) { a in
                    HStack(spacing: 10) {
                        AvatarView(name: a.name, avatar: store.agent(named: a.name)?.avatar, state: a.agentState, size: 34)
                        VStack(alignment: .leading, spacing: 2) {
                            HStack(spacing: 6) {
                                Text(a.name).font(.system(size: 13.5, weight: .semibold)).foregroundStyle(Theme.text)
                                StatusPill(text: a.agentState ?? "—", color: StatusStyle.agentColor(a.agentState), icon: StatusStyle.agentIcon(a.agentState))
                            }
                            Text(heartbeatLine(a))
                                .font(.system(size: 11.5))
                                .foregroundStyle(a.heartbeatStale == true ? Theme.warn : Theme.faint)
                                .lineLimit(2)
                        }
                        Spacer(minLength: 0)
                        if let tid = a.currentTaskId, !tid.isEmpty {
                            Text(tid)
                                .font(.system(size: 11, weight: .semibold, design: .monospaced))
                                .foregroundStyle(Theme.info)
                        }
                    }
                    .padding(.vertical, 4)
                    if a.id != list.last?.id {
                        Divider().background(Theme.line)
                    }
                }
            } else {
                Text("暂无 Agent 心跳数据")
                    .font(.system(size: 13))
                    .foregroundStyle(Theme.subtext)
            }
        }
        .card()
    }

    private func heartbeatLine(_ a: AgentHealth) -> String {
        if let hb = a.lastHeartbeat {
            var s = "心跳：\(Fmt.relative(hb))"
            if a.heartbeatStale == true { s += " · 已超时" }
            s += " · 接入：\(a.conn ?? "—")"
            return s
        }
        return "暂无心跳记录 · 接入：\(a.conn ?? "—")"
    }

    // MARK: - 网络接口

    @ViewBuilder
    private func networkCard(_ s: SystemHealth) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            SectionHeader(title: "网络接口与监听地址")
            if let bound = s.network?.boundAddresses, !bound.isEmpty {
                KeyValueRow(key: "监听地址", value: bound.joined(separator: "  ·  "), mono: true)
            }
            if let ifs = s.network?.interfaces, !ifs.isEmpty {
                ForEach(ifs) { n in
                    HStack(spacing: 8) {
                        Image(systemName: nicIcon(n.kind))
                            .font(.system(size: 12))
                            .foregroundStyle(nicColor(n.kind))
                            .frame(width: 18)
                        Text(n.name)
                            .font(.system(size: 12.5, weight: .semibold))
                            .foregroundStyle(Theme.text)
                        Text(n.address)
                            .font(.system(size: 12.5, design: .monospaced))
                            .foregroundStyle(Theme.subtext)
                        Spacer(minLength: 0)
                        Pill(text: nicLabel(n.kind), color: nicColor(n.kind))
                    }
                    .padding(.vertical, 3)
                }
            } else {
                Text("暂无网络接口数据")
                    .font(.system(size: 13))
                    .foregroundStyle(Theme.subtext)
            }
        }
        .card()
    }

    private func nicLabel(_ kind: String?) -> String {
        switch kind ?? "" {
        case "tailscale": return "Tailscale"
        case "lan": return "局域网"
        case "loopback": return "本机"
        default: return "其他"
        }
    }

    private func nicColor(_ kind: String?) -> Color {
        switch kind ?? "" {
        case "tailscale": return Theme.purple
        case "lan": return Theme.info
        case "loopback": return Theme.muted
        default: return Theme.faint
        }
    }

    private func nicIcon(_ kind: String?) -> String {
        switch kind ?? "" {
        case "tailscale": return "network"
        case "lan": return "wifi"
        case "loopback": return "arrow.triangle.2.circlepath"
        default: return "globe"
        }
    }

    // MARK: - 页脚

    private func footerCard(_ s: SystemHealth) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            SectionHeader(title: "数据新鲜度")
            KeyValueRow(key: "数据更新", value: Fmt.full(s.dataUpdatedAt))
            KeyValueRow(key: "数据年龄", value: Fmt.age(store.dataAgeSec), valueColor: (s.stale == true) ? Theme.warn : Theme.ok)
            KeyValueRow(key: "过期阈值", value: "\(s.staleThresholdSec ?? 120) 秒")
            KeyValueRow(key: "REST 刷新", value: store.lastRefreshAt.map { Fmt.full($0.timeIntervalSince1970 * 1000) } ?? "—")
            KeyValueRow(key: "最近快照", value: Fmt.full(store.lastSnapshotAt))
            KeyValueRow(key: "实时连接", value: store.wsState.shortLabel, valueColor: store.isLive ? Theme.ok : Theme.warn)
            KeyValueRow(key: "传输加密", value: s.tls?.enabled == true ? "HTTPS / WSS（TLS）" : "未启用 TLS（仅调试）",
                        valueColor: s.tls?.enabled == true ? Theme.ok : Theme.warn)
            Text("提示：若数据年龄持续增大而主机在线，通常表示调度台空闲或已停止；本应用会如实标注「数据未更新」，不会把旧数据当成实时。")
                .font(.system(size: 11.5))
                .foregroundStyle(Theme.faint)
                .fixedSize(horizontal: false, vertical: true)
                .padding(.top, 2)
        }
        .card()
    }
}
