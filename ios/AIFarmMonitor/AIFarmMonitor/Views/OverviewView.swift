// AI Farm Monitor · 农场总览
import SwiftUI

struct OverviewView: View {
    @EnvironmentObject var store: FarmStore
    @Binding var showSettings: Bool
    var goToTab: (AppTab) -> Void

    private var ov: Overview? { store.overview }

    var body: some View {
        ZStack {
            Theme.bg.ignoresSafeArea()
            ScrollView {
                VStack(spacing: 12) {
                    bannerArea
                    if let o = ov {
                        farmHero(o)
                        if o.stale {
                            StaleBanner(
                                title: "数据未更新",
                                detail: "最后一次数据更新在 \(Fmt.short(o.dataUpdatedAt))（\(Fmt.age(store.dataAgeSec))）。当前显示的是历史状态，不代表 Windows 主机的实时情况。"
                            )
                        }
                        statsGrid(o)
                        if let usage = store.modelUsage ?? o.modelUsage {
                            modelUsageCard(usage)
                        }
                        hostCard(o)
                        dispatchCard(o)
                        agentStrip(o)
                        footerInfo(o)
                    } else if !store.isConfigured {
                        EmptyStateView(asset: "StatusOffline", title: "尚未配置服务器", message: "请先填写 Windows 主机地址与访问令牌")
                    } else {
                        loadingCard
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
        .navigationTitle("农场总览")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .navigationBarLeading) {
                ConnectionPill(state: store.wsState)
            }
            ToolbarItem(placement: .navigationBarTrailing) {
                Button {
                    showSettings = true
                } label: {
                    Image(systemName: "gearshape.fill")
                        .foregroundStyle(Theme.subtext)
                }
                .accessibilityLabel("设置")
            }
        }
    }

    // MARK: 横幅

    @ViewBuilder
    private var bannerArea: some View {
        if store.authFailed {
            ErrorBanner(text: "访问令牌无效或已失效，请到设置中重新填写", onRetry: { showSettings = true })
        } else if let b = store.banner, !b.isEmpty {
            ErrorBanner(text: b, onRetry: { store.reconnectNow() }, onDismiss: { store.dismissBanner() })
        } else if case .reconnecting(let n) = store.wsState {
            HStack(spacing: 8) {
                ProgressView().scaleEffect(0.7)
                Text("实时连接中断，正在第 \(n) 次重连…（下拉可手动刷新）")
                    .font(.system(size: 12.5))
                    .foregroundStyle(Theme.subtext)
                Spacer(minLength: 0)
                Button("立即重连") { store.reconnectNow() }
                    .font(.system(size: 12.5, weight: .semibold))
                    .foregroundStyle(Theme.info)
            }
            .padding(10)
            .background(RoundedRectangle(cornerRadius: 12, style: .continuous).fill(Theme.card))
            .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).stroke(Theme.line, lineWidth: 1))
        }
    }

    // MARK: 农场状态主卡

    private func farmHero(_ o: Overview) -> some View {
        let color = StatusStyle.farmColor(o.farm.code)
        return VStack(alignment: .leading, spacing: 12) {
            HStack(alignment: .center, spacing: 12) {
                MascotView(asset: AssetMap.mascotForFarm(o.farm.code), size: 84)
                VStack(alignment: .leading, spacing: 6) {
                    Text("农场状态")
                        .font(.system(size: 12, weight: .medium))
                        .foregroundStyle(Theme.subtext)
                    HStack(spacing: 6) {
                        Image(systemName: StatusStyle.farmIcon(o.farm.code))
                            .font(.system(size: 16, weight: .bold))
                        Text(o.farm.label)
                            .font(.system(size: 21, weight: .heavy, design: .rounded))
                            .lineLimit(2)
                            .minimumScaleFactor(0.7)
                    }
                    .foregroundStyle(color)
                    if let reasons = o.farm.reasons, !reasons.isEmpty {
                        VStack(alignment: .leading, spacing: 2) {
                            ForEach(reasons, id: \.self) { r in
                                Text("· " + r)
                                    .font(.system(size: 12))
                                    .foregroundStyle(Theme.subtext)
                                    .fixedSize(horizontal: false, vertical: true)
                            }
                        }
                    } else {
                        Text("所有检查项正常")
                            .font(.system(size: 12))
                            .foregroundStyle(Theme.subtext)
                    }
                }
                Spacer(minLength: 0)
            }
            Divider().background(Theme.line)
            HStack(spacing: 6) {
                Image(systemName: "clock.arrow.circlepath")
                    .font(.system(size: 11))
                    .foregroundStyle(Theme.faint)
                Text("数据更新：\(Fmt.short(o.dataUpdatedAt))（\(Fmt.age(store.dataAgeSec))）")
                    .font(.system(size: 12))
                    .foregroundStyle(Theme.subtext)
                Spacer(minLength: 0)
                if o.stale {
                    Pill(text: "已过期", color: Theme.warn, icon: "exclamationmark.triangle.fill")
                } else {
                    Pill(text: "实时", color: Theme.ok, icon: "dot.radiowaves.left.and.right")
                }
            }
        }
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(
            RoundedRectangle(cornerRadius: 18, style: .continuous)
                .fill(
                    LinearGradient(colors: [color.opacity(0.16), Theme.card], startPoint: .topLeading, endPoint: .bottomTrailing)
                )
        )
        .overlay(
            RoundedRectangle(cornerRadius: 18, style: .continuous)
                .stroke(color.opacity(0.35), lineWidth: 1.2)
        )
    }

    // MARK: 统计网格

    private func statsGrid(_ o: Overview) -> some View {
        let cols = [GridItem(.flexible(), spacing: 10), GridItem(.flexible(), spacing: 10)]
        return LazyVGrid(columns: cols, spacing: 10) {
            StatTile(title: "Agent 在线", value: "\(o.agents.online)/\(o.agents.total)",
                     sub: "执行中 \(o.agents.executing) · 等待授权 \(o.agents.waitingAuth) · 异常 \(o.agents.error)",
                     color: o.agents.online > 0 ? Theme.ok : Theme.muted, icon: "person.3.fill", highlight: o.agents.online > 0)
            StatTile(title: "执行中任务", value: "\(o.tasks.executing)",
                     sub: "运行中的任务数", color: o.tasks.executing > 0 ? Theme.info : Theme.muted, icon: "play.circle.fill",
                     highlight: o.tasks.executing > 0)
            StatTile(title: "排队中", value: "\(o.tasks.queued)",
                     sub: "等待交接给下一位成员", color: o.tasks.queued > 0 ? Theme.purple : Theme.muted, icon: "arrow.left.arrow.right.circle.fill")
            StatTile(title: "等待人工确认", value: "\(o.tasks.pendingReview)",
                     sub: "需要你在 Windows 端审核", color: o.tasks.pendingReview > 0 ? Theme.warn : Theme.muted, icon: "hand.raised.fill",
                     highlight: o.tasks.pendingReview > 0)
            StatTile(title: "今日完成", value: "\(o.tasks.todayCompleted)",
                     sub: "今天 0 点以来完成的任务", color: o.tasks.todayCompleted > 0 ? Theme.ok : Theme.muted, icon: "checkmark.seal.fill")
            StatTile(title: "执行失败", value: "\(o.tasks.failed)",
                     sub: "失败任务总数", color: o.tasks.failed > 0 ? Theme.bad : Theme.muted, icon: "xmark.octagon.fill",
                     highlight: o.tasks.failed > 0)
            StatTile(title: "任务总数", value: "\(o.tasks.total)",
                     sub: "空闲 \(o.tasks.idle ?? 0) 个", color: Theme.text, icon: "tray.full.fill")
            StatTile(title: "未连接成员", value: "\(o.agents.unconnected)",
                     sub: "需要到 Windows 端接入", color: o.agents.unconnected > 0 ? Theme.warn : Theme.ok, icon: "cable.connector")
        }
    }

    // MARK: 本月模型通道用量

    private func modelUsageCard(_ usage: ModelUsageSummary) -> some View {
        let providers = (usage.byProvider ?? [:]).sorted { $0.key < $1.key }
        let tiers = (usage.byTier ?? [:]).sorted { $0.key < $1.key }
        let costText = String(format: "$%.4f", usage.estimatedCostUsd ?? 0)
        return VStack(alignment: .leading, spacing: 8) {
            SectionHeader(title: "本月模型通道用量", subtitle: usage.month ?? "本月", trailing: "\(usage.calls ?? 0) 次")
            KeyValueRow(key: "Tokens 合计", value: "\(usage.totalTokens ?? 0)", mono: true)
            KeyValueRow(key: "估算成本", value: costText, mono: true)
            if !providers.isEmpty {
                Divider().background(Theme.line)
                ForEach(providers, id: \.key) { key, item in
                    KeyValueRow(
                        key: key,
                        value: "\(item.calls ?? 0) 次 · \(item.tokens ?? 0) tok · \(String(format: "$%.4f", item.estimatedCostUsd ?? 0))",
                        mono: true
                    )
                }
            }
            if !tiers.isEmpty {
                Divider().background(Theme.line)
                let tierSummary = tiers.map { "\($0.key) \($0.value.calls ?? 0)次/\($0.value.tokens ?? 0)tok" }.joined(separator: " · ")
                Text("档位：\(tierSummary)")
                    .font(.system(size: 11.5))
                    .foregroundStyle(Theme.subtext)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .card()
    }

    // MARK: Windows 主机

    private func hostCard(_ o: Overview) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            SectionHeader(title: "Windows 主机", subtitle: "办公室 AI 农场的调度与执行中心")
            HStack(spacing: 10) {
                ZStack {
                    Circle().fill((o.host.online ? Theme.ok : Theme.bad).opacity(0.15)).frame(width: 40, height: 40)
                    Image(systemName: o.host.online ? "desktopcomputer" : "wifi.slash")
                        .font(.system(size: 17, weight: .semibold))
                        .foregroundStyle(o.host.online ? Theme.ok : Theme.bad)
                }
                VStack(alignment: .leading, spacing: 2) {
                    Text(o.host.online ? "主机在线（服务可访问）" : "主机离线")
                        .font(.system(size: 14, weight: .semibold))
                        .foregroundStyle(Theme.text)
                    Text("主机名：\(Fmt.orDash(o.host.hostname))")
                        .font(.system(size: 12))
                        .foregroundStyle(Theme.subtext)
                }
                Spacer(minLength: 0)
                Pill(text: o.host.online ? "在线" : "离线", color: o.host.online ? Theme.ok : Theme.bad, filled: true)
            }
            if let ips = o.host.tailscaleIPs, !ips.isEmpty {
                KeyValueRow(key: "Tailscale", value: ips.joined(separator: "  ·  "), mono: true)
            } else {
                KeyValueRow(key: "Tailscale", value: "未检测到 Tailscale 地址", valueColor: Theme.warn)
            }
            KeyValueRow(key: "服务端", value: "AI 调度台 \(store.serverVersion ?? "—") · 监控协议 v\(store.protocolVersion ?? 1)")
            KeyValueRow(key: "传输加密", value: store.serverTls == true ? "HTTPS / WSS（TLS）" : (store.serverTls == false ? "HTTP / WS 明文（调试模式）" : "—"),
                        valueColor: store.serverTls == true ? Theme.ok : Theme.warn)
        }
        .card()
    }

    // MARK: 调度服务

    private func dispatchCard(_ o: Overview) -> some View {
        let d = o.dispatch
        let color = d.running ? Theme.ok : Theme.bad
        return VStack(alignment: .leading, spacing: 8) {
            SectionHeader(title: "调度服务", subtitle: "Windows 端的「AI 调度台」主程序")
            HStack(spacing: 10) {
                Image(systemName: d.running ? "bolt.circle.fill" : "bolt.slash.fill")
                    .font(.system(size: 22))
                    .foregroundStyle(color)
                VStack(alignment: .leading, spacing: 2) {
                    Text(d.running ? "调度服务运行中" : "调度服务已停止")
                        .font(.system(size: 14, weight: .semibold))
                        .foregroundStyle(color)
                    Text(dispatchDetail(d))
                        .font(.system(size: 12))
                        .foregroundStyle(Theme.subtext)
                        .fixedSize(horizontal: false, vertical: true)
                }
                Spacer(minLength: 0)
            }
            if !d.running {
                NoticeRow(icon: "exclamationmark.triangle.fill", color: Theme.bad, title: "调度台未运行",
                          detail: "Windows 上的「AI 调度台」没有运行或已退出。监控服务仍在提供只读数据，但任务不会推进，数据也不会更新。请在办公室电脑上重新打开 AI 调度台。")
            }
        }
        .card()
    }

    private func dispatchDetail(_ d: DispatchStatus) -> String {
        if d.running {
            var parts: [String] = []
            if let s = d.source, !s.isEmpty { parts.append("检测方式：\(s)") }
            if let age = d.heartbeatAgeSec { parts.append("最近心跳 \(Fmt.age(age))") }
            if let v = d.version, !v.isEmpty { parts.append("版本 \(v)") }
            return parts.joined(separator: " · ")
        }
        if let n = d.note, !n.isEmpty { return n }
        return "未检测到 AI 调度台进程或心跳文件"
    }

    // MARK: 成员速览

    private func agentStrip(_ o: Overview) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            SectionHeader(title: "农场成员", subtitle: "点击查看全部成员详情", trailing: "\(o.agents.total) 位")
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 12) {
                    ForEach(store.sortedAgents) { a in
                        Button {
                            goToTab(.agents)
                        } label: {
                            VStack(spacing: 6) {
                                AvatarView(name: a.name, avatar: a.avatar, state: a.agentState, size: 56)
                                Text(a.name)
                                    .font(.system(size: 11.5, weight: .semibold))
                                    .foregroundStyle(Theme.text)
                                    .lineLimit(1)
                                    .frame(width: 64)
                                Text(a.displayState)
                                    .font(.system(size: 10.5, weight: .medium))
                                    .foregroundStyle(StatusStyle.agentColor(a.agentState))
                                    .lineLimit(1)
                            }
                        }
                        .buttonStyle(.plain)
                    }
                }
                .padding(.vertical, 2)
            }
        }
        .card()
    }

    private func footerInfo(_ o: Overview) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 6) {
                Image(systemName: "lock.shield.fill").font(.system(size: 11)).foregroundStyle(Theme.faint)
                Text("只读监控：本应用不会修改 Windows 上的任何文件、任务或成员配置")
                    .font(.system(size: 11.5))
                    .foregroundStyle(Theme.faint)
            }
            Text("最近一次 REST 刷新：\(store.lastRefreshAt.map { Fmt.time($0.timeIntervalSince1970 * 1000) } ?? "—") · 服务端时间：\(Fmt.time(o.serverTime))")
                .font(.system(size: 11.5))
                .foregroundStyle(Theme.faint)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, 4)
        .padding(.top, 2)
    }

    private var loadingCard: some View {
        VStack(spacing: 12) {
            MascotView(asset: "StatusConnecting", size: 92)
            ProgressView()
            Text("正在读取农场状态…")
                .font(.system(size: 14, weight: .semibold))
                .foregroundStyle(Theme.text)
            Text("正在通过 HTTPS 连接 \(store.baseURLString)")
                .font(.system(size: 12, design: .monospaced))
                .foregroundStyle(Theme.faint)
            Button("重新连接") { store.reconnectNow() }
                .font(.system(size: 13, weight: .semibold))
                .foregroundStyle(Theme.info)
        }
        .frame(maxWidth: .infinity)
        .padding(.vertical, 36)
        .card()
    }
}
