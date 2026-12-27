// AI Farm Monitor · 根视图
// 未配置时显示引导页；已配置时显示 6 个页面 + 自定义底部导航（避免原生 TabView 第 6 个标签被折叠进「更多」）
import SwiftUI

enum AppTab: Int, CaseIterable, Identifiable {
    case overview = 0
    case console
    case agents
    case tasks
    case logs
    case results
    case system

    var id: Int { rawValue }

    var title: String {
        switch self {
        case .overview: return "总览"
        case .console: return "遥控"
        case .agents: return "成员"
        case .tasks: return "任务"
        case .logs: return "日志"
        case .results: return "结果"
        case .system: return "系统"
        }
    }

    var icon: String {
        switch self {
        case .overview: return "square.grid.2x2.fill"
        case .console: return "paperplane.circle.fill"
        case .agents: return "person.3.fill"
        case .tasks: return "checklist"
        case .logs: return "text.alignleft"
        case .results: return "doc.text.fill"
        case .system: return "waveform.path.ecg"
        }
    }
}

struct RootView: View {
    @EnvironmentObject var store: FarmStore
    @State private var tab: AppTab = .overview
    @State private var showSettings = false

    var body: some View {
        Group {
            if store.hasAnyConfiguration {
                mainView
            } else {
                SetupView()
            }
        }
        .sheet(isPresented: $showSettings) {
            SettingsView()
                .environmentObject(store)
        }
        .onChange(of: store.pendingDeepLinkToConfirm) { jump in
            if jump {
                tab = .console
            }
        }
    }

    private var mainView: some View {
        ZStack {
            Theme.bg.ignoresSafeArea()

            layer(.overview) {
                OverviewView(showSettings: $showSettings, goToTab: { tab = $0 })
            }
            layer(.console) {
                ConsoleView(showSettings: $showSettings)
            }
            layer(.agents) {
                AgentsView()
            }
            layer(.tasks) {
                TasksView()
            }
            layer(.logs) {
                LogsView()
            }
            layer(.results) {
                ResultsView()
            }
            layer(.system) {
                SystemView(showSettings: $showSettings)
            }
        }
        .safeAreaInset(edge: .bottom, spacing: 0) {
            CustomTabBar(selection: $tab, consoleBadge: store.consoleBadgeCount)
        }
    }

    private func layer<Content: View>(_ t: AppTab, @ViewBuilder content: () -> Content) -> some View {
        let active = tab == t
        return NavigationStack {
            content()
        }
        .opacity(active ? 1 : 0)
        .allowsHitTesting(active)
        .accessibilityHidden(!active)
        .zIndex(active ? 1 : 0)
    }
}

// MARK: - 自定义底部导航

struct CustomTabBar: View {
    @Binding var selection: AppTab
    var consoleBadge: Int = 0

    var body: some View {
        HStack(spacing: 0) {
            ForEach(AppTab.allCases) { t in
                Button {
                    if selection != t {
                        UIImpactFeedbackGenerator(style: .light).impactOccurred()
                    }
                    selection = t
                } label: {
                    VStack(spacing: 3) {
                        ZStack(alignment: .topTrailing) {
                            ZStack {
                                if selection == t {
                                    Capsule()
                                        .fill(Theme.brand.opacity(0.24))
                                        .frame(width: 36, height: 26)
                                }
                                Image(systemName: t.icon)
                                    .font(.system(size: 15, weight: selection == t ? .bold : .regular))
                                    .foregroundStyle(selection == t ? Theme.brandDeep : Theme.faint)
                            }
                            if t == .console && consoleBadge > 0 {
                                Text(consoleBadge > 99 ? "99+" : "\(consoleBadge)")
                                    .font(.system(size: 9, weight: .bold))
                                    .foregroundStyle(Color.white)
                                    .padding(.horizontal, 4)
                                    .padding(.vertical, 1)
                                    .background(Capsule().fill(Theme.bad))
                                    .offset(x: 6, y: -3)
                            }
                        }
                        .frame(height: 26)
                        Text(t.title)
                            .font(.system(size: 10, weight: selection == t ? .bold : .medium))
                            .foregroundStyle(selection == t ? Theme.text : Theme.faint)
                    }
                    .frame(maxWidth: .infinity)
                    .padding(.top, 7)
                    .padding(.bottom, 2)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel(t.title)
                .accessibilityAddTraits(selection == t ? .isSelected : [])
            }
        }
        .padding(.horizontal, 4)
        .background(
            ZStack {
                Rectangle().fill(.ultraThinMaterial)
                VStack {
                    Rectangle().fill(Theme.line).frame(height: 0.6)
                    Spacer()
                }
            }
            .ignoresSafeArea(edges: .bottom)
        )
    }
}

// MARK: - 后台隐私遮罩（避免任务标题与用量出现在系统任务切换器快照中）

struct PrivacyMaskView: View {
    var body: some View {
        ZStack {
            Theme.bg.ignoresSafeArea()
            VStack(spacing: 12) {
                Image(systemName: "lock.shield.fill")
                    .font(.system(size: 40))
                    .foregroundStyle(Theme.brandDeep)
                Text("AI Farm Monitor")
                    .font(.system(size: 20, weight: .bold, design: .rounded))
                    .foregroundStyle(Theme.text)
                Text("已启用后台隐私保护")
                    .font(.system(size: 13, weight: .medium))
                    .foregroundStyle(Theme.subtext)
            }
        }
        .accessibilityHidden(true)
    }
}
