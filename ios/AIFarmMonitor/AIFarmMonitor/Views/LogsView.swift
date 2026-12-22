// AI Farm Monitor · 实时日志
// 首屏拉取最新 N 条（倒序），下拉/上滑加载更早（before 游标），WebSocket 增量日志实时插入顶部
import SwiftUI

private let levelFilters: [(String, String)] = [
    ("", "全部级别"), ("信息", "信息"), ("成功", "成功"), ("警告", "警告"), ("错误", "错误"), ("调试", "调试")
]

struct LogsView: View {
    @EnvironmentObject var store: FarmStore

    @State private var agentFilter: String = ""
    @State private var levelFilter: String = ""
    @State private var taskFilter: String = ""
    @State private var entries: [LogEntry] = []
    @State private var seen: Set<String> = []
    @State private var loading: Bool = false
    @State private var loadingMore: Bool = false
    @State private var hasMore: Bool = false
    @State private var nextBefore: Double?
    @State private var errorText: String?
    @State private var didFirstLoad: Bool = false
    @State private var debounce: Task<Void, Never>?

    private let pageLimit = 60
    private let maxEntries = 500

    var body: some View {
        ZStack {
            Theme.bg.ignoresSafeArea()
            ScrollView {
                LazyVStack(spacing: 10) {
                    if let b = store.banner, !b.isEmpty {
                        ErrorBanner(text: b, onRetry: { store.reconnectNow() }, onDismiss: { store.dismissBanner() })
                    }
                    if let e = errorText, !e.isEmpty {
                        ErrorBanner(text: e, onRetry: { Task { await reload() } })
                    }
                    filterArea
                    liveHint
                    if entries.isEmpty && !loading {
                        EmptyStateView(asset: "StatusIdle", title: "暂无日志", message: "当前筛选条件下没有日志记录，或尚未从 Windows 主机读取到日志。")
                    } else {
                        ForEach(entries) { e in
                            LogRow(entry: e)
                        }
                        footerArea
                    }
                }
                .padding(.horizontal, 16)
                .padding(.top, 8)
                .padding(.bottom, 24)
            }
            .refreshable { await reload() }
        }
        .navigationTitle("实时日志")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .navigationBarLeading) {
                ConnectionPill(state: store.wsState)
            }
            ToolbarItem(placement: .navigationBarTrailing) {
                Button {
                    Task { await reload() }
                } label: {
                    Image(systemName: "arrow.clockwise").foregroundStyle(Theme.subtext)
                }
                .accessibilityLabel("刷新日志")
            }
        }
        .onAppear {
            if !didFirstLoad {
                didFirstLoad = true
                Task { await reload() }
            }
        }
        .onChange(of: store.logSeq) { _ in
            mergeLive()
        }
        .onChange(of: agentFilter) { _ in scheduleReload() }
        .onChange(of: levelFilter) { _ in scheduleReload() }
        .onChange(of: taskFilter) { _ in scheduleReload() }
    }

    // MARK: 筛选区

    private var filterArea: some View {
        VStack(spacing: 8) {
            HStack(spacing: 8) {
                Menu {
                    Button("全部成员") { agentFilter = "" }
                    ForEach(store.sortedAgents) { a in
                        Button(a.name) { agentFilter = a.name }
                    }
                } label: {
                    filterChip(icon: "person.fill", text: agentFilter.isEmpty ? "全部成员" : agentFilter, active: !agentFilter.isEmpty)
                }
                Menu {
                    ForEach(levelFilters, id: \.0) { item in
                        Button(item.1) { levelFilter = item.0 }
                    }
                } label: {
                    filterChip(icon: "flag.fill", text: levelFilter.isEmpty ? "全部级别" : levelFilter, active: !levelFilter.isEmpty)
                }
                Spacer(minLength: 0)
                Text("\(entries.count) 条")
                    .font(.system(size: 12, weight: .medium))
                    .foregroundStyle(Theme.faint)
            }
            HStack(spacing: 8) {
                Image(systemName: "number")
                    .font(.system(size: 12, weight: .semibold))
                    .foregroundStyle(Theme.faint)
                TextField("按任务编号精确筛选，例如 T-001", text: $taskFilter)
                    .textInputAutocapitalization(.characters)
                    .autocorrectionDisabled(true)
                    .font(.system(size: 13, design: .monospaced))
                if !taskFilter.isEmpty {
                    Button {
                        taskFilter = ""
                    } label: {
                        Image(systemName: "xmark.circle.fill").foregroundStyle(Theme.faint)
                    }
                }
            }
            .padding(.horizontal, 10)
            .padding(.vertical, 8)
            .background(RoundedRectangle(cornerRadius: 10, style: .continuous).fill(Theme.card))
            .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous).stroke(Theme.line, lineWidth: 1))
        }
    }

    private func filterChip(icon: String, text: String, active: Bool) -> some View {
        HStack(spacing: 4) {
            Image(systemName: icon).font(.system(size: 10, weight: .semibold))
            Text(text).lineLimit(1)
            Image(systemName: "chevron.down").font(.system(size: 8, weight: .bold))
        }
        .font(.system(size: 12.5, weight: .semibold))
        .foregroundStyle(active ? Theme.info : Theme.subtext)
        .padding(.horizontal, 10)
        .padding(.vertical, 7)
        .background(Capsule().fill(active ? Theme.info.opacity(0.10) : Theme.card))
        .overlay(Capsule().stroke(active ? Theme.info.opacity(0.35) : Theme.line, lineWidth: 1))
    }

    private var liveHint: some View {
        HStack(spacing: 6) {
            Image(systemName: store.isLive ? "dot.radiowaves.left.and.right" : "pause.circle")
                .font(.system(size: 11))
                .foregroundStyle(store.isLive ? Theme.ok : Theme.warn)
            Text(store.isLive ? "实时追加中：新日志会从顶部自动插入（事件流 + 运行日志，已去重）" : "实时连接未建立：当前不会自动追加新日志，可下拉刷新")
                .font(.system(size: 11.5))
                .foregroundStyle(Theme.subtext)
                .fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 0)
        }
    }

    @ViewBuilder
    private var footerArea: some View {
        if loadingMore {
            HStack(spacing: 8) {
                ProgressView().scaleEffect(0.8)
                Text("正在加载更早的日志…").font(.system(size: 12)).foregroundStyle(Theme.subtext)
            }
            .padding(.vertical, 10)
        } else if hasMore {
            Button {
                Task { await loadMore() }
            } label: {
                Text("加载更早的日志")
                    .font(.system(size: 13, weight: .semibold))
                    .foregroundStyle(Theme.info)
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 11)
                    .background(RoundedRectangle(cornerRadius: 12, style: .continuous).fill(Theme.info.opacity(0.08)))
            }
            .buttonStyle(.plain)
        } else if !entries.isEmpty {
            Text("已到达最早的日志记录")
                .font(.system(size: 11.5))
                .foregroundStyle(Theme.faint)
                .padding(.vertical, 8)
        }
    }

    // MARK: 数据加载

    private func scheduleReload() {
        debounce?.cancel()
        debounce = Task { @MainActor in
            try? await Task.sleep(nanoseconds: 350_000_000)
            if Task.isCancelled { return }
            await reload()
        }
    }

    @MainActor
    private func reload() async {
        guard let api = store.api else { return }
        loading = true
        do {
            let resp = try await api.logs(agent: agentFilter, taskId: normalizedTask, level: levelFilter, limit: pageLimit, before: nil, since: nil)
            entries = resp.items
            seen = Set(resp.items.map { $0.id })
            nextBefore = resp.nextBefore
            hasMore = resp.hasMore ?? false
            errorText = nil
        } catch {
            errorText = (error as? APIError)?.localizedDescription ?? error.localizedDescription
        }
        loading = false
    }

    @MainActor
    private func loadMore() async {
        guard let api = store.api, let before = nextBefore, !loadingMore else { return }
        loadingMore = true
        do {
            let resp = try await api.logs(agent: agentFilter, taskId: normalizedTask, level: levelFilter, limit: pageLimit, before: before, since: nil)
            var added = 0
            for e in resp.items where !seen.contains(e.id) {
                entries.append(e)
                seen.insert(e.id)
                added += 1
            }
            nextBefore = resp.nextBefore
            hasMore = (resp.hasMore ?? false) && added > 0
            errorText = nil
        } catch {
            errorText = (error as? APIError)?.localizedDescription ?? error.localizedDescription
        }
        loadingMore = false
    }

    private var normalizedTask: String {
        taskFilter.trimmingCharacters(in: .whitespacesAndNewlines).uppercased()
    }

    private func matchesFilter(_ e: LogEntry) -> Bool {
        if !agentFilter.isEmpty && e.agent != agentFilter { return false }
        if !levelFilter.isEmpty && (e.level ?? "") != levelFilter { return false }
        let t = normalizedTask
        if !t.isEmpty && (e.taskId ?? "").uppercased() != t { return false }
        return true
    }

    @MainActor
    private func mergeLive() {
        guard !store.liveLogs.isEmpty else { return }
        var inserted: [LogEntry] = []
        for e in store.liveLogs {
            if seen.contains(e.id) { continue }
            guard matchesFilter(e) else { continue }
            seen.insert(e.id)
            inserted.append(e)
        }
        guard !inserted.isEmpty else { return }
        // store.liveLogs 最新在前，插入顶部时保持最新在最上
        entries.insert(contentsOf: inserted, at: 0)
        if entries.count > maxEntries {
            entries.removeLast(entries.count - maxEntries)
        }
    }
}

// MARK: - 日志行

struct LogRow: View {
    let entry: LogEntry

    var body: some View {
        let color = StatusStyle.levelColor(entry.level)
        return VStack(alignment: .leading, spacing: 5) {
            HStack(spacing: 6) {
                Text(Fmt.time(entry.ts))
                    .font(.system(size: 11.5, weight: .semibold, design: .monospaced))
                    .foregroundStyle(Theme.subtext)
                Pill(text: StatusStyle.levelLabel(entry.level), color: color)
                if let c = entry.category, !c.isEmpty {
                    Text(c)
                        .font(.system(size: 11.5, weight: .medium))
                        .foregroundStyle(Theme.text)
                        .lineLimit(1)
                }
                Spacer(minLength: 0)
                if let src = entry.source, !src.isEmpty {
                    Text(src)
                        .font(.system(size: 10))
                        .foregroundStyle(Theme.faint)
                }
            }
            Text(entry.message ?? "")
                .font(.system(size: 13))
                .foregroundStyle(Theme.text)
                .fixedSize(horizontal: false, vertical: true)
                .textSelection(.enabled)
            HStack(spacing: 6) {
                if let a = entry.agent, !a.isEmpty {
                    Label(a, systemImage: "person.fill")
                        .font(.system(size: 11))
                        .foregroundStyle(Theme.subtext)
                        .padding(.horizontal, 6)
                        .padding(.vertical, 2)
                        .background(Capsule().fill(Theme.cardSoft))
                }
                if let t = entry.taskId, !t.isEmpty {
                    Text(t)
                        .font(.system(size: 11, weight: .semibold, design: .monospaced))
                        .foregroundStyle(Theme.info)
                        .padding(.horizontal, 6)
                        .padding(.vertical, 2)
                        .background(Capsule().fill(Theme.info.opacity(0.10)))
                }
                Spacer(minLength: 0)
            }
        }
        .card(padding: 11)
        .overlay(
            HStack {
                RoundedRectangle(cornerRadius: 2).fill(color).frame(width: 3)
                Spacer()
            }
        )
    }
}
