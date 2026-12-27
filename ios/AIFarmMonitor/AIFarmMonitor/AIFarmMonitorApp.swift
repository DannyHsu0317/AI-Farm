// AI Farm Monitor · 应用入口
// 前台优先：进入前台时恢复 WebSocket 并补一次 REST，进入后台时主动断开以省电
import SwiftUI

@main
struct AIFarmMonitorApp: App {
    @StateObject private var store = FarmStore()
    @Environment(\.scenePhase) private var scenePhase

    var body: some Scene {
        WindowGroup {
            ZStack {
                RootView()
                    .environmentObject(store)
                    .tint(Theme.brandDeep)
                if scenePhase != .active {
                    PrivacyMaskView()
                }
            }
            .onOpenURL { url in
                store.handleDeepLink(url)
            }
        }
        .onChange(of: scenePhase) { phase in
            switch phase {
            case .active:
                store.appWillEnterForeground()
            case .background:
                store.appDidEnterBackground()
            default:
                break
            }
        }
    }
}
