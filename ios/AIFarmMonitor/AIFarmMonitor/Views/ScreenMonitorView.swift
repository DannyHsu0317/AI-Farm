// AI Farm Monitor · 画面监测视图（最新截图、下拉刷新、最近 20 张历史滑动查看与大图预览）
import SwiftUI
import UIKit

struct ScreenMonitorView: View {
    @EnvironmentObject var store: FarmStore
    var initialExecutorId: String? = nil

    @State private var executors: [CloudScreenExecutor] = []
    @State private var selectedExecutorId: String = ""
    @State private var selectedIndex: Int = 0
    @State private var ocrMode: String = ""
    @State private var imageCache: [String: UIImage] = [:]
    @State private var loadingList: Bool = false
    @State private var loadingImageId: String? = nil
    @State private var errorText: String? = nil
    @State private var showFullImage: Bool = false

    private var activeExecutor: CloudScreenExecutor? {
        if let hit = executors.first(where: { $0.executorId == selectedExecutorId }) {
            return hit
        }
        return executors.first
    }

    private var history: [CloudScreenEntry] {
        return activeExecutor?.safeHistory ?? []
    }

    private var activeEntry: CloudScreenEntry? {
        let list = history
        guard !list.isEmpty else { return nil }
        let idx = max(0, min(list.count - 1, selectedIndex))
        return list[idx]
    }

    private var ocrLabel: String {
        switch ocrMode {
        case "tesseract": return "OCR: tesseract"
        case "winrt": return "OCR: WinRT"
        case "custom": return "OCR: custom"
        case "degraded_hash_only": return "仅哈希降级（无本地 OCR）"
        default: return "OCR: 未知"
        }
    }

    var body: some View {
        ZStack {
            Theme.bg.ignoresSafeArea()
            ScrollView {
                VStack(spacing: 12) {
                    if !store.isCloudConfigured {
                        EmptyStateView(
                            asset: "StatusConnecting",
                            title: "未配置云端连接",
                            message: "请先在设置中配置 HTTPS 云端地址与 Keychain 令牌后再查看画面监测。"
                        )
                    } else {
                        if let err = errorText, !err.isEmpty {
                            ErrorBanner(text: err, onRetry: { Task { await reloadList(forceLatest: true) } })
                        }
                        headerCard
                        if !history.isEmpty {
                            previewCard
                            timelineStripCard
                        } else if !loadingList {
                            EmptyStateView(
                                asset: "StatusIdle",
                                title: "暂无执行器画面",
                                message: "Windows 执行器默认关闭截图采集，开启 AI_FARM_SCREEN_MONITOR_ENABLED 后将按周期上报。"
                            )
                        }
                        executorsSection
                    }
                }
                .padding(.horizontal, 16)
                .padding(.top, 8)
                .padding(.bottom, 24)
            }
            .refreshable {
                await reloadList(forceLatest: true)
            }
        }
        .navigationTitle("画面监测")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .navigationBarTrailing) {
                Button {
                    Task { await reloadList(forceLatest: true) }
                } label: {
                    if loadingList {
                        ProgressView().scaleEffect(0.75)
                    } else {
                        Image(systemName: "arrow.clockwise")
                            .foregroundStyle(Theme.subtext)
                    }
                }
                .accessibilityLabel("刷新画面")
            }
        }
        .task {
            await reloadList(forceLatest: true)
        }
        .sheet(isPresented: $showFullImage) {
            if let entry = activeEntry, let img = imageCache[entry.id] {
                NavigationStack {
                    ZStack {
                        Color.black.ignoresSafeArea()
                        Image(uiImage: img)
                            .resizable()
                            .scaledToFit()
                            .padding(8)
                    }
                    .navigationTitle(Fmt.time(entry.uploadedAt ?? entry.capturedAt))
                    .navigationBarTitleDisplayMode(.inline)
                    .toolbar {
                        ToolbarItem(placement: .navigationBarTrailing) {
                            Button("关闭") { showFullImage = false }
                                .foregroundStyle(.white)
                        }
                    }
                }
            }
        }
    }

    // MARK: 云端执行器

    private var executorsSection: some View {
        let items = store.cloudExecutors
        return VStack(alignment: .leading, spacing: 10) {
            SectionHeader(title: "执行器状态")
            if items.isEmpty {
                Text("当前无活跃执行器")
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

    private var headerCard: some View {
        let ocrColor: Color = ocrMode == "degraded_hash_only" ? Theme.warn : (ocrMode.isEmpty ? Theme.muted : Theme.ok)
        return VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 6) {
                Pill(text: ocrLabel, color: ocrColor, icon: "text.viewfinder")
                if let ex = activeExecutor {
                    Pill(text: "\(ex.safeHistory.count) 张", color: Theme.info)
                    if let streak = ex.consecutiveSameHash, streak >= 3 {
                        Pill(text: "连续相同 \(streak)", color: Theme.bad)
                    }
                }
                Spacer(minLength: 0)
            }
            if executors.count > 1 {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 8) {
                        ForEach(executors) { ex in
                            Button {
                                selectedExecutorId = ex.executorId
                                selectedIndex = 0
                                Task { await loadCurrentImage() }
                            } label: {
                                Text("\(ex.executorId) (\(ex.workspace ?? "shared"))")
                                    .font(.system(size: 12, weight: selectedExecutorId == ex.executorId ? .bold : .medium))
                                    .foregroundStyle(selectedExecutorId == ex.executorId ? Theme.onAccent : Theme.subtext)
                                    .padding(.horizontal, 11)
                                    .padding(.vertical, 6)
                                    .background(Capsule().fill(selectedExecutorId == ex.executorId ? Theme.accentFill : Theme.cardSoft))
                            }
                            .buttonStyle(.plain)
                        }
                    }
                }
            } else if let ex = activeExecutor {
                Text("执行器：\(ex.executorId)（\(ex.workspace ?? "shared")）")
                    .font(.system(size: 12, design: .monospaced))
                    .foregroundStyle(Theme.subtext)
            }
        }
        .card(padding: 12)
    }

    private var previewCard: some View {
        let list = history
        return VStack(alignment: .leading, spacing: 10) {
            HStack {
                SectionHeader(title: "画面预览（左右滑动切换历史）")
                Spacer()
                Text("\(min(selectedIndex + 1, list.count)) / \(list.count)")
                    .font(.system(size: 11.5, weight: .semibold, design: .monospaced))
                    .foregroundStyle(Theme.subtext)
            }
            TabView(selection: $selectedIndex) {
                ForEach(Array(list.enumerated()), id: \.element.id) { idx, entry in
                    framePage(entry: entry)
                        .tag(idx)
                }
            }
            .tabViewStyle(.page(indexDisplayMode: .never))
            .frame(height: 260)
            .background(RoundedRectangle(cornerRadius: 12, style: .continuous).fill(Color.black.opacity(0.92)))
            .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
            .onChange(of: selectedIndex) { _ in
                Task { await loadCurrentImage() }
            }

            if let entry = activeEntry {
                KeyValueRow(key: "更新时间", value: Fmt.full(entry.uploadedAt ?? entry.capturedAt))
                KeyValueRow(key: "关联任务", value: Fmt.orDash(entry.taskId))
                KeyValueRow(key: "哈希 / 大小", value: "\(entry.shortHash) · \(entry.sizeLabel)")
                if let target = entry.captureTarget, !target.isEmpty {
                    KeyValueRow(key: "采集目标", value: target)
                }
            }
        }
        .card()
    }

    private func framePage(entry: CloudScreenEntry) -> some View {
        return ZStack {
            if let img = imageCache[entry.id] {
                Image(uiImage: img)
                    .resizable()
                    .scaledToFit()
                    .contentShape(Rectangle())
                    .onTapGesture {
                        showFullImage = true
                    }
            } else if loadingImageId == entry.id {
                VStack(spacing: 8) {
                    ProgressView().tint(.white)
                    Text("加载画面中…")
                        .font(.system(size: 12))
                        .foregroundStyle(.white.opacity(0.75))
                }
            } else {
                VStack(spacing: 8) {
                    Image(systemName: "photo")
                        .font(.system(size: 28))
                        .foregroundStyle(.white.opacity(0.55))
                    Text("点击加载该帧截图")
                        .font(.system(size: 12))
                        .foregroundStyle(.white.opacity(0.75))
                }
                .onTapGesture {
                    Task { await loadImage(entry: entry) }
                }
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }

    private var timelineStripCard: some View {
        return VStack(alignment: .leading, spacing: 8) {
            SectionHeader(title: "最近 20 张历史时间轴", subtitle: "点击任意时间点快速跳转")
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 8) {
                    ForEach(Array(history.enumerated()), id: \.element.id) { idx, entry in
                        let isSel = idx == selectedIndex
                        Button {
                            selectedIndex = idx
                            Task { await loadImage(entry: entry) }
                        } label: {
                            VStack(alignment: .leading, spacing: 3) {
                                Text(Fmt.time(entry.uploadedAt ?? entry.capturedAt))
                                    .font(.system(size: 11.5, weight: .bold, design: .monospaced))
                                    .foregroundStyle(isSel ? Theme.onAccent : Theme.text)
                                Text("\(entry.shortHash.prefix(8)) · \(entry.sizeLabel)")
                                    .font(.system(size: 10.5))
                                    .foregroundStyle(isSel ? Theme.onAccentSecondary : Theme.subtext)
                            }
                            .padding(.horizontal, 10)
                            .padding(.vertical, 7)
                            .background(RoundedRectangle(cornerRadius: 10, style: .continuous).fill(isSel ? Theme.accentFill : Theme.cardSoft))
                            .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous).stroke(isSel ? Color.clear : Theme.line, lineWidth: 1))
                        }
                        .buttonStyle(.plain)
                    }
                }
            }
        }
        .card()
    }

    @MainActor
    private func reloadList(forceLatest: Bool) async {
        guard store.isCloudConfigured else { return }
        loadingList = true
        do {
            let resp = try await store.refreshCloudScreens(executorId: nil)
            let list = resp.executors ?? []
            executors = list
            ocrMode = resp.ocrMode ?? ""
            if selectedExecutorId.isEmpty || !list.contains(where: { $0.executorId == selectedExecutorId }) {
                if let initId = initialExecutorId, list.contains(where: { $0.executorId == initId }) {
                    selectedExecutorId = initId
                } else {
                    selectedExecutorId = list.first?.executorId ?? ""
                }
            }
            if forceLatest { selectedIndex = 0 }
            errorText = nil
            await loadCurrentImage()
        } catch {
            errorText = (error as? APIError)?.localizedDescription ?? error.localizedDescription
        }
        loadingList = false
    }

    @MainActor
    private func loadCurrentImage() async {
        guard let entry = activeEntry else { return }
        await loadImage(entry: entry)
    }

    @MainActor
    private func loadImage(entry: CloudScreenEntry) async {
        if imageCache[entry.id] != nil { return }
        guard let exId = entry.executorId ?? activeExecutor?.executorId, !exId.isEmpty else { return }
        loadingImageId = entry.id
        do {
            let data = try await store.fetchCloudScreenshotData(executorId: exId, imageId: entry.id)
            if let ui = UIImage(data: data) {
                imageCache[entry.id] = ui
                if imageCache.count > 24 {
                    imageCache.removeAll(keepingCapacity: false)
                    imageCache[entry.id] = ui
                }
                errorText = nil
            }
        } catch {
            errorText = (error as? APIError)?.localizedDescription ?? error.localizedDescription
        }
        if loadingImageId == entry.id { loadingImageId = nil }
    }
}
