// AI Farm Monitor · 根视图（纯云端架构）
// 未配置时显示云端连接引导页（默认预填 https://farm.dannyhsu.top）；
// 已配置时提供 3 个核心云端标签：云端任务、画面、设置。
import SwiftUI

enum AppTab: Hashable {
    case console
    case screens
    case settings

    var title: String {
        switch self {
        case .console: return "任务"
        case .screens: return "画面"
        case .settings: return "设置"
        }
    }

    var icon: String {
        switch self {
        case .console: return "checklist"
        case .screens: return "photo.on.rectangle.angled"
        case .settings: return "gearshape.fill"
        }
    }
}

struct RootView: View {
    @EnvironmentObject var store: FarmStore
    @State private var tab: AppTab = .console
    @State private var scope: ConsoleScope = .tasks

    var body: some View {
        Group {
            if store.isCloudConfigured {
                mainView
            } else {
                SetupView()
            }
        }
        .onAppear(perform: openPendingConfirmation)
        .onChange(of: store.pendingDeepLinkToConfirm) { _ in openPendingConfirmation() }
        .onChange(of: store.isCloudConfigured) { configured in
            if configured {
                openPendingConfirmation()
            } else {
                tab = .console
                scope = .tasks
            }
        }
    }

    private func openPendingConfirmation() {
        guard store.pendingDeepLinkToConfirm && store.isCloudConfigured else { return }
        tab = .console
        scope = .attention
        store.cloudWorkspaceFilter = ""
        store.pendingDeepLinkToConfirm = false
    }

    private var mainView: some View {
        TabView(selection: $tab) {
            NavigationStack {
                ConsoleView(scope: $scope)
            }
            .tabItem { Label(AppTab.console.title, systemImage: AppTab.console.icon) }
            .badge(store.consoleBadgeCount)
            .tag(AppTab.console)

            NavigationStack {
                ScreenMonitorView()
            }
            .tabItem { Label(AppTab.screens.title, systemImage: AppTab.screens.icon) }
            .tag(AppTab.screens)

            NavigationStack {
                SettingsView()
            }
            .tabItem { Label(AppTab.settings.title, systemImage: AppTab.settings.icon) }
            .tag(AppTab.settings)
        }
        .tint(Theme.brandDeep)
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
