// AI Farm Monitor · 结果与历史
// 已完成 / 失败任务的结果、报告只读预览、历史事件；全部只读，不能修改或删除 Windows 文件
import SwiftUI

struct ResultsView: View {
    @EnvironmentObject var store: FarmStore

    @State private var segment: Int = 0

    // 结果
    @State private var results: [ResultItem] = []
    @State private var resultsCounts: ResultCounts?
    @State private var resultsPage: Int = 1
    @State private var resultsTotalPages: Int = 1
    @State private var resultsTotal: Int = 0
    @State private var resultsStatus: String = ""
    @State private var resultsAgent: String = ""
    @State private var resultsKeyword: String = ""
    @State private var loadingResults: Bool = false
    @State private var loadingMoreResults: Bool = false
    @State private var resultsError: String?
    @State private var resultsLoaded: Bool = false

    // 历史
    @State private var history: [HistoryEntry] = []
    @State private var historyPage: Int = 1
    @State private var historyTotalPages: Int = 1
    @State private var historyTotal: Int = 0
    @State private var historyTypes: [String] = []
    @State private var historyType: String = ""
    @State private var historyAgent: String = ""
    @State private var loadingHistory: Bool = false
    @State private var loadingMoreHistory: Bool = false
    @State private var historyError: String?
    @State private var historyLoaded: Bool = false

    @State private var debounce: Task<Void, Never>?

    var body: some View {
        ZStack {
            Theme.bg.ignoresSafeArea()
            ScrollView {
                VStack(spacing: 12) {
                    if let b = store.banner, !b.isEmpty {
                        ErrorBanner(text: b, onRetry: { store.reconnectNow() }, onDismiss: { store.dismissBanner() })
                    }
                    Picker("", selection: $segment) {
                        Text("结果与报告").tag(0)
                        Text("历史记录").tag(1)
                    }
                    .pickerStyle(.segmented)
                    .onChange(of: segment) { s in
                        if s == 0 && !resultsLoaded { Task { await loadResults(reset: true) } }
                        if s == 1 && !historyLoaded { Task { await loadHistory(reset: true) } }
                    }

                    if segment == 0 {
                        resultsSegment
                    } else {
                        historySegment
                    }
                }
                .padding(.horizontal, 16)
                .padding(.top, 8)
                .padding(.bottom, 24)
            }
            .refreshable {
                if segment == 0 { await loadResults(reset: true) } else { await loadHistory(reset: true) }
            }
        }
        .navigationTitle("结果与历史")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .navigationBarTrailing) {
                ConnectionPill(state: store.wsState)
            }
        }
        .onAppear {
            if !resultsLoaded && store.isConfigured { Task { await loadResults(reset: true) } }
        }
        .onChange(of: store.dataVersion) { _ in
            if segment == 0 && resultsLoaded {
                Task { await loadResults(reset: true, silent: true) }
            } else if segment == 1 && historyLoaded {
                Task { await loadHistory(reset: true, silent: true) }
            }
        }
    }

    // MARK: - 结果段

    @ViewBuilder
    private var resultsSegment: some View {
        if let c = resultsCounts {
            HStack(spacing: 10) {
                summaryTile("已完成", "\(c.done)", Theme.ok)
                summaryTile("失败", "\(c.failed)", c.failed > 0 ? Theme.bad : Theme.muted)
                summaryTile("有输出", "\(c.withOutput)", Theme.info)
            }
        }
        VStack(spacing: 8) {
            HStack(spacing: 8) {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 6) {
                        ForEach([("", "全部"), ("已完成", "已完成"), ("失败", "失败")], id: \.0) { item in
                            Button {
                                resultsStatus = item.0
                                Task { await loadResults(reset: true) }
                            } label: {
                                Text(item.1)
                                    .font(.system(size: 12.5, weight: resultsStatus == item.0 ? .bold : .medium))
                                    .foregroundStyle(resultsStatus == item.0 ? Theme.onBrand : Theme.subtext)
                                    .padding(.horizontal, 11)
                                    .padding(.vertical, 6)
                                    .background(Capsule().fill(resultsStatus == item.0 ? Theme.brand : Theme.card))
                                    .overlay(Capsule().stroke(resultsStatus == item.0 ? Color.clear : Theme.line, lineWidth: 1))
                            }
                            .buttonStyle(.plain)
                        }
                    }
                }
                Menu {
                    Button("全部成员") { resultsAgent = ""; Task { await loadResults(reset: true) } }
                    ForEach(store.sortedAgents) { a in
                        Button(a.name) { resultsAgent = a.name; Task { await loadResults(reset: true) } }
                    }
                } label: {
                    HStack(spacing: 3) {
                        Image(systemName: "person.fill").font(.system(size: 10))
                        Text(resultsAgent.isEmpty ? "全部成员" : resultsAgent).lineLimit(1)
                        Image(systemName: "chevron.down").font(.system(size: 8, weight: .bold))
                    }
                    .font(.system(size: 12, weight: .semibold))
                    .foregroundStyle(resultsAgent.isEmpty ? Theme.subtext : Theme.info)
                    .padding(.horizontal, 9)
                    .padding(.vertical, 6)
                    .background(Capsule().fill(Theme.card))
                    .overlay(Capsule().stroke(Theme.line, lineWidth: 1))
                }
            }
            HStack(spacing: 8) {
                Image(systemName: "magnifyingglass")
                    .font(.system(size: 12, weight: .semibold))
                    .foregroundStyle(Theme.faint)
                TextField("搜索任务编号 / 名称 / 成员 / 输出", text: $resultsKeyword)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled(true)
                    .font(.system(size: 13))
                if !resultsKeyword.isEmpty {
                    Button {
                        resultsKeyword = ""
                        scheduleResultsReload()
                    } label: {
                        Image(systemName: "xmark.circle.fill").foregroundStyle(Theme.faint)
                    }
                }
            }
            .padding(.horizontal, 10)
            .padding(.vertical, 8)
            .background(RoundedRectangle(cornerRadius: 10, style: .continuous).fill(Theme.card))
            .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous).stroke(Theme.line, lineWidth: 1))
            .onChange(of: resultsKeyword) { _ in scheduleResultsReload() }
        }

        if let e = resultsError, !e.isEmpty {
            ErrorBanner(text: e, onRetry: { Task { await loadResults(reset: true) } })
        }

        if results.isEmpty && !loadingResults {
            EmptyStateView(asset: "StatusIdle", title: "暂无结果", message: "当前筛选条件下没有已完成或失败的任务结果。")
        } else {
            ForEach(results) { r in
                ResultCard(result: r)
            }
            footer(page: resultsPage, totalPages: resultsTotalPages, total: resultsTotal,
                   loadingMore: loadingMoreResults, label: "条结果",
                   loadMore: { Task { await loadResults(reset: false) } })
        }
    }

    private func summaryTile(_ title: String, _ value: String, _ color: Color) -> some View {
        VStack(spacing: 3) {
            Text(value)
                .font(.system(size: 20, weight: .heavy, design: .rounded))
                .foregroundStyle(color)
            Text(title)
                .font(.system(size: 11, weight: .medium))
                .foregroundStyle(Theme.subtext)
        }
        .frame(maxWidth: .infinity)
        .padding(.vertical, 10)
        .background(RoundedRectangle(cornerRadius: 12, style: .continuous).fill(Theme.card))
        .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).stroke(Theme.line, lineWidth: 1))
    }

    // MARK: - 历史段

    @ViewBuilder
    private var historySegment: some View {
        HStack(spacing: 8) {
            Menu {
                Button("全部类型") { historyType = ""; Task { await loadHistory(reset: true) } }
                ForEach(historyTypes, id: \.self) { t in
                    Button(t) { historyType = t; Task { await loadHistory(reset: true) } }
                }
            } label: {
                chip(icon: "tag.fill", text: historyType.isEmpty ? "全部类型" : historyType, active: !historyType.isEmpty)
            }
            Menu {
                Button("全部成员") { historyAgent = ""; Task { await loadHistory(reset: true) } }
                ForEach(store.sortedAgents) { a in
                    Button(a.name) { historyAgent = a.name; Task { await loadHistory(reset: true) } }
                }
            } label: {
                chip(icon: "person.fill", text: historyAgent.isEmpty ? "全部成员" : historyAgent, active: !historyAgent.isEmpty)
            }
            Spacer(minLength: 0)
            Text("共 \(historyTotal) 条")
                .font(.system(size: 12, weight: .medium))
                .foregroundStyle(Theme.faint)
        }

        if let e = historyError, !e.isEmpty {
            ErrorBanner(text: e, onRetry: { Task { await loadHistory(reset: true) } })
        }

        if history.isEmpty && !loadingHistory {
            EmptyStateView(asset: "StatusIdle", title: "暂无历史记录", message: "当前筛选条件下没有历史事件。")
        } else {
            VStack(spacing: 0) {
                ForEach(Array(history.enumerated()), id: \.element.id) { idx, e in
                    HistoryRow(entry: e, isLast: idx == history.count - 1)
                }
            }
            .card(padding: 12)
            footer(page: historyPage, totalPages: historyTotalPages, total: historyTotal,
                   loadingMore: loadingMoreHistory, label: "条历史",
                   loadMore: { Task { await loadHistory(reset: false) } })
        }
    }

    private func chip(icon: String, text: String, active: Bool) -> some View {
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

    // MARK: - 底部翻页

    @ViewBuilder
    private func footer(page: Int, totalPages: Int, total: Int, loadingMore: Bool, label: String, loadMore: @escaping () -> Void) -> some View {
        if loadingMore {
            HStack(spacing: 8) {
                ProgressView().scaleEffect(0.8)
                Text("正在加载更多…").font(.system(size: 12)).foregroundStyle(Theme.subtext)
            }
            .padding(.vertical, 10)
        } else if page < totalPages {
            Button(action: loadMore) {
                Text("加载更多（第 \(page)/\(totalPages) 页，共 \(total) \(label)）")
                    .font(.system(size: 13, weight: .semibold))
                    .foregroundStyle(Theme.info)
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 11)
                    .background(RoundedRectangle(cornerRadius: 12, style: .continuous).fill(Theme.info.opacity(0.08)))
            }
            .buttonStyle(.plain)
        } else if total > 0 {
            Text("已显示全部 \(total) \(label)")
                .font(.system(size: 11.5))
                .foregroundStyle(Theme.faint)
                .padding(.vertical, 8)
        }
    }

    // MARK: - 加载

    private func scheduleResultsReload() {
        debounce?.cancel()
        debounce = Task { @MainActor in
            try? await Task.sleep(nanoseconds: 350_000_000)
            if Task.isCancelled { return }
            await loadResults(reset: true)
        }
    }

    @MainActor
    private func loadResults(reset: Bool, silent: Bool = false) async {
        guard let api = store.api else { return }
        if reset {
            if loadingResults { return }
            loadingResults = true
        } else {
            if loadingMoreResults || resultsPage >= resultsTotalPages { return }
            loadingMoreResults = true
        }
        let targetPage = reset ? 1 : resultsPage + 1
        do {
            let resp = try await api.results(status: resultsStatus, agent: resultsAgent, q: resultsKeyword, page: targetPage, pageSize: 15)
            if reset {
                results = resp.items
            } else {
                let existing = Set(results.map { $0.id })
                results.append(contentsOf: resp.items.filter { !existing.contains($0.id) })
            }
            resultsPage = resp.page
            resultsTotalPages = resp.totalPages
            resultsTotal = resp.total
            resultsCounts = resp.counts
            resultsError = nil
            resultsLoaded = true
        } catch {
            if !silent {
                resultsError = (error as? APIError)?.localizedDescription ?? error.localizedDescription
            }
        }
        loadingResults = false
        loadingMoreResults = false
    }

    @MainActor
    private func loadHistory(reset: Bool, silent: Bool = false) async {
        guard let api = store.api else { return }
        if reset {
            if loadingHistory { return }
            loadingHistory = true
        } else {
            if loadingMoreHistory || historyPage >= historyTotalPages { return }
            loadingMoreHistory = true
        }
        let targetPage = reset ? 1 : historyPage + 1
        do {
            let resp = try await api.history(agent: historyAgent, taskId: nil, type: historyType, page: targetPage, pageSize: 30)
            if reset {
                history = resp.items
                if let ts = resp.types, !ts.isEmpty { historyTypes = ts }
            } else {
                let existing = Set(history.map { $0.id })
                history.append(contentsOf: resp.items.filter { !existing.contains($0.id) })
            }
            historyPage = resp.page
            historyTotalPages = resp.totalPages
            historyTotal = resp.total
            historyError = nil
            historyLoaded = true
        } catch {
            if !silent {
                historyError = (error as? APIError)?.localizedDescription ?? error.localizedDescription
            }
        }
        loadingHistory = false
        loadingMoreHistory = false
    }
}

// MARK: - 结果卡片

struct ResultCard: View {
    let result: ResultItem

    private var color: Color { StatusStyle.taskColor(result.status) }

    var body: some View {
        VStack(alignment: .leading, spacing: 9) {
            HStack(alignment: .top, spacing: 8) {
                Text(result.taskId)
                    .font(.system(size: 12.5, weight: .bold, design: .monospaced))
                    .foregroundStyle(Theme.info)
                    .padding(.horizontal, 6)
                    .padding(.vertical, 3)
                    .background(RoundedRectangle(cornerRadius: 6, style: .continuous).fill(Theme.info.opacity(0.10)))
                Text(result.title ?? "未命名任务")
                    .font(.system(size: 15, weight: .semibold))
                    .foregroundStyle(Theme.text)
                    .lineLimit(2)
                Spacer(minLength: 0)
                StatusPill(text: result.status ?? "—", color: color, icon: StatusStyle.taskIcon(result.status))
            }

            HStack(spacing: 8) {
                if let o = result.owner, !o.isEmpty {
                    HStack(spacing: 5) {
                        AvatarView(name: o, avatar: nil, state: nil, size: 20, showDot: false)
                        Text(o).font(.system(size: 12, weight: .medium)).foregroundStyle(Theme.text)
                    }
                }
                if let rv = result.review, !rv.isEmpty {
                    Pill(text: "审核：\(StatusStyle.reviewLabel(rv))", color: StatusStyle.reviewColor(rv))
                }
                Spacer(minLength: 0)
                Text(Fmt.short(result.finishedAt ?? result.updatedAt))
                    .font(.system(size: 11.5))
                    .foregroundStyle(Theme.faint)
            }

            if let fr = result.failReason, !fr.isEmpty {
                NoticeRow(icon: "exclamationmark.triangle.fill", color: Theme.bad, title: "失败原因", detail: fr)
            }

            if let out = result.output, !out.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                VStack(alignment: .leading, spacing: 4) {
                    HStack(spacing: 6) {
                        Text("结果摘要")
                            .font(.system(size: 12, weight: .medium))
                            .foregroundStyle(Theme.subtext)
                        if result.outputTruncated == true { Pill(text: "已截断", color: Theme.warn) }
                    }
                    Text(out)
                        .font(.system(size: 12.5))
                        .foregroundStyle(Theme.text)
                        .lineLimit(6)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(10)
                        .background(RoundedRectangle(cornerRadius: 10, style: .continuous).fill(Theme.cardSoft))
                }
            }

            if let auth = result.authRecord, !auth.isEmpty {
                Text("授权记录：\(auth)")
                    .font(.system(size: 12))
                    .foregroundStyle(Theme.subtext)
                    .lineLimit(3)
            }

            if let preview = result.resultPreview, let content = preview.content, !content.isEmpty {
                VStack(alignment: .leading, spacing: 4) {
                    HStack(spacing: 6) {
                        Image(systemName: "doc.text.fill").font(.system(size: 11)).foregroundStyle(Theme.info)
                        Text(preview.name ?? "结果文件预览")
                            .font(.system(size: 12, weight: .semibold, design: .monospaced))
                            .foregroundStyle(Theme.info)
                            .lineLimit(1)
                        if preview.truncated == true { Pill(text: "已截断", color: Theme.warn) }
                    }
                    Text(content)
                        .font(.system(size: 12, design: .monospaced))
                        .foregroundStyle(Theme.text)
                        .lineLimit(8)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(10)
                        .background(RoundedRectangle(cornerRadius: 10, style: .continuous).fill(Theme.cardSoft))
                }
            }

            if let files = result.files, !files.isEmpty {
                Divider().background(Theme.line)
                VStack(alignment: .leading, spacing: 5) {
                    Text("相关文件（\(files.count)）")
                        .font(.system(size: 12, weight: .medium))
                        .foregroundStyle(Theme.subtext)
                    ForEach(files) { f in
                        if f.previewable == true, let pid = result.projectId, !pid.isEmpty {
                            NavigationLink {
                                FilePreviewView(projectId: pid, rel: f.rel, name: f.name)
                            } label: {
                                HStack(spacing: 6) {
                                    Image(systemName: "doc.text.fill").font(.system(size: 11)).foregroundStyle(Theme.info)
                                    VStack(alignment: .leading, spacing: 1) {
                                        Text(f.name).font(.system(size: 12, weight: .semibold)).foregroundStyle(Theme.text).lineLimit(1)
                                        Text(f.rel).font(.system(size: 10.5, design: .monospaced)).foregroundStyle(Theme.faint).lineLimit(1)
                                    }
                                    Spacer(minLength: 0)
                                    Text(Fmt.bytes(f.size)).font(.system(size: 10.5)).foregroundStyle(Theme.faint)
                                    Image(systemName: "chevron.right").font(.system(size: 10, weight: .semibold)).foregroundStyle(Theme.faint)
                                }
                                .padding(8)
                                .background(RoundedRectangle(cornerRadius: 9, style: .continuous).fill(Theme.cardSoft))
                            }
                            .buttonStyle(.plain)
                        } else {
                            HStack(spacing: 6) {
                                Image(systemName: "doc.fill").font(.system(size: 11)).foregroundStyle(Theme.faint)
                                Text(f.name).font(.system(size: 12)).foregroundStyle(Theme.text).lineLimit(1)
                                Spacer(minLength: 0)
                                Text(Fmt.bytes(f.size)).font(.system(size: 10.5)).foregroundStyle(Theme.faint)
                                if f.previewable != true { Pill(text: "不可预览", color: Theme.muted) }
                            }
                            .padding(.horizontal, 8)
                            .padding(.vertical, 6)
                            .background(RoundedRectangle(cornerRadius: 9, style: .continuous).fill(Theme.cardSoft.opacity(0.6)))
                        }
                    }
                }
            }
        }
        .card()
    }
}

// MARK: - 历史行

struct HistoryRow: View {
    let entry: HistoryEntry
    let isLast: Bool

    var body: some View {
        HStack(alignment: .top, spacing: 10) {
            VStack(spacing: 0) {
                Circle()
                    .fill(color.opacity(0.9))
                    .frame(width: 8, height: 8)
                    .padding(.top, 5)
                if !isLast {
                    Rectangle().fill(Theme.line).frame(width: 2).frame(maxHeight: .infinity)
                }
            }
            .frame(width: 10)

            VStack(alignment: .leading, spacing: 3) {
                HStack(spacing: 6) {
                    Text(Fmt.short(entry.at))
                        .font(.system(size: 11, weight: .medium, design: .monospaced))
                        .foregroundStyle(Theme.faint)
                    if let t = entry.type, !t.isEmpty {
                        Pill(text: t, color: color)
                    }
                    Spacer(minLength: 0)
                }
                Text(entry.content ?? "")
                    .font(.system(size: 12.5))
                    .foregroundStyle(Theme.text)
                    .fixedSize(horizontal: false, vertical: true)
                HStack(spacing: 6) {
                    if let m = entry.member, !m.isEmpty {
                        Label(m, systemImage: "person.fill")
                            .font(.system(size: 11))
                            .foregroundStyle(Theme.subtext)
                    }
                    if let t = entry.taskId, !t.isEmpty {
                        Text(t)
                            .font(.system(size: 11, weight: .semibold, design: .monospaced))
                            .foregroundStyle(Theme.info)
                    }
                    Spacer(minLength: 0)
                }
            }
            .padding(.bottom, isLast ? 0 : 12)
        }
    }

    private var color: Color {
        let lv = entry.level ?? ""
        if lv.contains("错误") || lv.lowercased() == "error" { return Theme.bad }
        if lv.contains("警") || lv.lowercased() == "warn" { return Theme.warn }
        let t = entry.type ?? ""
        if t.contains("失败") { return Theme.bad }
        if t.contains("完成") || t.contains("成功") { return Theme.ok }
        if t.contains("交接") { return Theme.purple }
        return Theme.info
    }
}
