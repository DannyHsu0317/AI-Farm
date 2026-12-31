// AI Farm Monitor · 云端连接配置 / 设置 / 首次引导（纯云端 HTTPS）
import SwiftUI

struct SettingsForm: View {
    @EnvironmentObject var store: FarmStore
    var isOnboarding: Bool = false
    var onSaved: (() -> Void)? = nil

    @State private var cloudURL: String = ConfigStore.defaultCloudURL
    @State private var cloudToken: String = ""
    @State private var cloudWorkspace: String = "engineering"
    @State private var showCloudToken: Bool = false
    @State private var loaded: Bool = false
    @State private var cloudTesting: Bool = false
    @State private var cloudError: String?
    @State private var cloudInfo: String?
    @State private var showCloudClearConfirm: Bool = false

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            // MARK: 云端遥控台配置（HTTPS 强制 + Keychain）
            VStack(alignment: .leading, spacing: 10) {
                SectionHeader(
                    title: "云端队列服务（HTTPS）",
                    subtitle: "默认直连 \(ConfigStore.defaultCloudURL)，强制系统 CA 校验证书，令牌仅存 Keychain"
                )
                VStack(alignment: .leading, spacing: 6) {
                    Text("云端服务器地址")
                        .font(.system(size: 12, weight: .medium))
                        .foregroundStyle(Theme.subtext)
                    TextField(ConfigStore.defaultCloudURL, text: $cloudURL)
                        .keyboardType(.URL)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled(true)
                        .font(.system(size: 14.5, design: .monospaced))
                        .padding(11)
                        .background(RoundedRectangle(cornerRadius: 10, style: .continuous).fill(Theme.cardSoft))
                        .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous).stroke(Theme.line, lineWidth: 1))
                }
                VStack(alignment: .leading, spacing: 6) {
                    Text("云端访问令牌（仅存系统 Keychain，不落明文）")
                        .font(.system(size: 12, weight: .medium))
                        .foregroundStyle(Theme.subtext)
                    HStack(spacing: 8) {
                        Group {
                            if showCloudToken {
                                TextField("member / admin Bearer 令牌", text: $cloudToken)
                            } else {
                                SecureField("member / admin Bearer 令牌", text: $cloudToken)
                            }
                        }
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled(true)
                        .font(.system(size: 14, design: .monospaced))
                        Button {
                            showCloudToken.toggle()
                        } label: {
                            Image(systemName: showCloudToken ? "eye.slash.fill" : "eye.fill")
                                .font(.system(size: 14))
                                .foregroundStyle(Theme.subtext)
                                .frame(width: 30, height: 30)
                        }
                    }
                    .padding(.leading, 11)
                    .padding(.trailing, 4)
                    .padding(.vertical, 3)
                    .background(RoundedRectangle(cornerRadius: 10, style: .continuous).fill(Theme.cardSoft))
                    .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous).stroke(Theme.line, lineWidth: 1))
                }
                VStack(alignment: .leading, spacing: 5) {
                    Text("默认派发工作区")
                        .font(.system(size: 12, weight: .medium))
                        .foregroundStyle(Theme.subtext)
                    Picker("默认工作区", selection: $cloudWorkspace) {
                        Text("engineering").tag("engineering")
                        Text("accounting").tag("accounting")
                        Text("shared").tag("shared")
                    }
                    .pickerStyle(.segmented)
                }

                VStack(spacing: 10) {
                    Button {
                        saveCloud()
                    } label: {
                        HStack(spacing: 6) {
                            Image(systemName: "checkmark.circle.fill")
                            Text(isOnboarding ? "保存并连接云端" : "保存并重新同步")
                                .fontWeight(.bold)
                        }
                        .font(.system(size: 15))
                        .foregroundStyle(Theme.onBrand)
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 12)
                        .background(RoundedRectangle(cornerRadius: 12, style: .continuous).fill(Theme.brand))
                    }

                    Button {
                        testCloudConnection()
                    } label: {
                        HStack(spacing: 6) {
                            if cloudTesting {
                                ProgressView().tint(Theme.info).scaleEffect(0.8)
                            } else {
                                Image(systemName: "lock.shield.fill")
                            }
                            Text(cloudTesting ? "正在测试 HTTPS 连接…" : "测试 HTTPS 连接（不保存）")
                                .fontWeight(.semibold)
                        }
                        .font(.system(size: 14.5))
                        .foregroundStyle(Theme.info)
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 11)
                        .background(RoundedRectangle(cornerRadius: 12, style: .continuous).fill(Theme.info.opacity(0.10)))
                        .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).stroke(Theme.info.opacity(0.3), lineWidth: 1))
                    }
                    .disabled(cloudTesting)

                    if store.isCloudConfigured && !isOnboarding {
                        Button(role: .destructive) {
                            showCloudClearConfirm = true
                        } label: {
                            Text("断开并清除云端配置与令牌")
                                .font(.system(size: 13.5, weight: .semibold))
                                .foregroundStyle(Theme.bad)
                                .frame(maxWidth: .infinity)
                                .padding(.vertical, 8)
                        }
                    }
                }
                .padding(.top, 2)

                if let notice = store.cloudTokenMissingNotice, !notice.isEmpty {
                    NoticeRow(icon: "key.fill", color: Theme.warn, title: "云端令牌缺失", detail: notice)
                }
                if let ce = cloudError, !ce.isEmpty {
                    ErrorBanner(text: ce)
                }
                if let ci = cloudInfo, !ci.isEmpty {
                    NoticeRow(icon: "checkmark.circle.fill", color: Theme.ok, title: "连接测试", detail: ci)
                }
                Text("安全策略：拒绝任何明文 http:// 地址，不绕过系统 TLS 校验；访问令牌仅存系统 Keychain，不写入 UserDefaults。")
                    .font(.system(size: 11.5))
                    .foregroundStyle(Theme.faint)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .card()

            // MARK: 当前云端连接状态
            if store.isCloudConfigured {
                VStack(alignment: .leading, spacing: 8) {
                    SectionHeader(title: "当前云端连接")
                    KeyValueRow(
                        key: "连接状态",
                        value: store.cloudConnected ? "HTTPS 已连接" : "未连接",
                        valueColor: store.cloudConnected ? Theme.ok : Theme.warn
                    )
                    KeyValueRow(key: "云端地址", value: Fmt.orDash(store.cloudURLString), mono: true)
                    KeyValueRow(
                        key: "当前身份",
                        value: store.cloudHealth.map { "\($0.memberId ?? "—")（\($0.accessRole ?? "—")）" } ?? "—"
                    )
                    KeyValueRow(key: "工作区", value: Fmt.orDash(store.cloudHealth?.workspace))
                    KeyValueRow(key: "调度模式", value: Fmt.orDash(store.cloudDispatchMode))
                    KeyValueRow(key: "开放告警", value: "\(store.cloudOpenAlertCount)")
                    KeyValueRow(
                        key: "最近同步",
                        value: store.cloudLastRefreshAt.map { Fmt.full($0.timeIntervalSince1970 * 1000) } ?? "—"
                    )
                }
                .card()
            }

            // MARK: 告警通知（本地轮询占位）
            VStack(alignment: .leading, spacing: 10) {
                SectionHeader(title: "告警通知（本地轮询占位）", subtitle: "发现新的开放 Watchdog 告警时发送系统本地通知")
                KeyValueRow(
                    key: "系统通知权限",
                    value: store.localAlertAuthState.displayLabel,
                    valueColor: store.localAlertAuthState.canDeliver ? Theme.ok : Theme.warn
                )
                Toggle(isOn: Binding(
                    get: { store.localAlertNotificationsEnabled },
                    set: { store.setLocalAlertNotificationsEnabled($0) }
                )) {
                    Text("开启前台轮询本地告警通知")
                        .font(.system(size: 14, weight: .medium))
                        .foregroundStyle(Theme.text)
                }
                .tint(Theme.brandDeep)
                Button {
                    Task { await store.requestLocalAlertNotificationPermission() }
                } label: {
                    HStack(spacing: 6) {
                        Image(systemName: "bell.badge.fill")
                        Text("请求系统通知权限")
                            .fontWeight(.semibold)
                    }
                    .font(.system(size: 14))
                    .foregroundStyle(Theme.info)
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 10)
                    .background(RoundedRectangle(cornerRadius: 10, style: .continuous).fill(Theme.info.opacity(0.10)))
                    .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous).stroke(Theme.info.opacity(0.3), lineWidth: 1))
                }
                Text("说明：当前仅支持前台本地轮询通知；后台远程推送需要 Apple Developer APNs 证书与服务端推送通道，暂未接入。")
                    .font(.system(size: 11.5))
                    .foregroundStyle(Theme.faint)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .card()

            // MARK: 灵动岛状态（Live Activity）
            LiveActivityStatusCard()

            // MARK: 关于
            VStack(alignment: .leading, spacing: 8) {
                SectionHeader(title: "关于")
                KeyValueRow(key: "应用", value: "AI Farm Monitor（纯云端遥控台）")
                KeyValueRow(key: "应用版本", value: appVersion())
                KeyValueRow(key: "连接方式", value: "强制 HTTPS + Keychain Bearer 令牌")
                KeyValueRow(key: "默认云端", value: ConfigStore.defaultCloudURL, mono: true)
            }
            .card()
        }
        .onAppear {
            guard !loaded else { return }
            loaded = true
            cloudURL = store.cloudURLString.isEmpty ? ConfigStore.defaultCloudURL : store.cloudURLString
            cloudToken = store.cloudToken
            cloudWorkspace = store.cloudDefaultWorkspace
        }
        .confirmationDialog("确定清除云端遥控台配置与 Keychain 令牌？", isPresented: $showCloudClearConfirm, titleVisibility: .visible) {
            Button("清除云端配置", role: .destructive) {
                store.clearCloudConfiguration()
                cloudURL = ConfigStore.defaultCloudURL
                cloudToken = ""
                onSaved?()
            }
            Button("取消", role: .cancel) {}
        }
    }

    private func appVersion() -> String {
        let v = Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "1.0"
        let b = Bundle.main.infoDictionary?["CFBundleVersion"] as? String ?? "1"
        return "\(v)（\(b)）"
    }

    private func saveCloud() {
        cloudError = nil
        cloudInfo = nil
        if let msg = store.saveCloudConfiguration(rawURL: cloudURL, rawToken: cloudToken, defaultWorkspace: cloudWorkspace) {
            cloudError = msg
            return
        }
        cloudURL = store.cloudURLString
        cloudToken = store.cloudToken
        cloudInfo = "已保存到 Keychain，正在同步云端队列…"
        onSaved?()
    }

    private func testCloudConnection() {
        cloudError = nil
        cloudInfo = nil
        if let msg = ConfigStore.validateCloudURLMessage(cloudURL) {
            cloudError = msg
            return
        }
        guard let base = ConfigStore.normalizeCloudURL(cloudURL) else {
            cloudError = "云端地址必须使用 HTTPS"
            return
        }
        let tk = cloudToken.trimmingCharacters(in: .whitespacesAndNewlines)
        if tk.isEmpty {
            cloudError = "请输入云端访问令牌"
            return
        }
        cloudTesting = true
        let client = CloudConsoleClient(baseURL: base, token: tk)
        Task { @MainActor in
            do {
                let h = try await client.healthz()
                cloudTesting = false
                cloudInfo = "HTTPS 连接成功：身份 \(h.memberId ?? "—")（\(h.accessRole ?? "—")），调度模式 \(h.dispatchMode ?? "—")，开放告警 \(h.openAlerts ?? 0)"
            } catch {
                cloudTesting = false
                cloudError = (error as? APIError)?.localizedDescription ?? error.localizedDescription
            }
        }
    }
}

// MARK: - 设置页（Tab 内联视图）

struct SettingsTabView: View {
    @EnvironmentObject var store: FarmStore

    var body: some View {
        ZStack {
            Theme.bg.ignoresSafeArea()
            ScrollView {
                SettingsForm(isOnboarding: false)
                    .padding(.horizontal, 16)
                    .padding(.top, 12)
                    .padding(.bottom, 28)
            }
        }
        .navigationTitle("设置")
        .navigationBarTitleDisplayMode(.inline)
    }
}

// MARK: - 设置页（Sheet 弹出）

struct SettingsView: View {
    @EnvironmentObject var store: FarmStore
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            ZStack {
                Theme.bg.ignoresSafeArea()
                ScrollView {
                    SettingsForm(isOnboarding: false, onSaved: {
                        dismiss()
                    })
                    .padding(.horizontal, 16)
                    .padding(.top, 12)
                    .padding(.bottom, 28)
                }
            }
            .navigationTitle("设置")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .navigationBarTrailing) {
                    Button("完成") { dismiss() }
                        .fontWeight(.semibold)
                }
            }
        }
    }
}

// MARK: - 首次引导页（未配置时）

struct SetupView: View {
    @EnvironmentObject var store: FarmStore

    var body: some View {
        ZStack {
            Theme.bg.ignoresSafeArea()
            ScrollView {
                VStack(spacing: 14) {
                    VStack(spacing: 8) {
                        MascotView(asset: "StatusConnecting", size: 108)
                        Text("AI Farm Monitor")
                            .font(.system(size: 26, weight: .heavy, design: .rounded))
                            .foregroundStyle(Theme.text)
                        Text("AI Farm · iOS 云端遥控与画面监测")
                            .font(.system(size: 14, weight: .medium))
                            .foregroundStyle(Theme.subtext)
                        HStack(spacing: 6) {
                            Pill(text: "强制 HTTPS", color: Theme.ok, icon: "lock.shield.fill")
                            Pill(text: "Keychain 令牌", color: Theme.info, icon: "key.fill")
                            Pill(text: "云端队列", color: Theme.purple, icon: "cloud.fill")
                        }
                        .padding(.top, 2)
                    }
                    .padding(.top, 26)
                    .padding(.bottom, 6)

                    SettingsForm(isOnboarding: true)
                        .padding(.horizontal, 16)
                        .padding(.bottom, 24)
                }
            }
        }
    }
}
