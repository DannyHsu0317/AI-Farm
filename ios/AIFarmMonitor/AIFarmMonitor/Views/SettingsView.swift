// AI Farm Monitor · 服务器配置 / 设置 / 首次引导
import SwiftUI

struct SettingsForm: View {
    @EnvironmentObject var store: FarmStore
    var isOnboarding: Bool = false
    var onSaved: (() -> Void)? = nil

    @State private var url: String = ""
    @State private var token: String = ""
    @State private var allowInsecure: Bool = false
    @State private var showToken: Bool = false
    @State private var loaded: Bool = false
    @State private var errorText: String?
    @State private var infoText: String?
    @State private var testing: Bool = false
    @State private var showClearConfirm: Bool = false
    @State private var cloudURL: String = ""
    @State private var cloudToken: String = ""
    @State private var cloudWorkspace: String = "engineering"
    @State private var showCloudToken: Bool = false
    @State private var cloudTesting: Bool = false
    @State private var cloudError: String?
    @State private var cloudInfo: String?
    @State private var showCloudClearConfirm: Bool = false

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            // MARK: 服务器地址
            VStack(alignment: .leading, spacing: 10) {
                SectionHeader(title: "Windows 主机地址", subtitle: "Tailscale 在线时填 100.x 地址；同一局域网可填 192.168.x 地址")
                VStack(alignment: .leading, spacing: 6) {
                    Text("服务器地址")
                        .font(.system(size: 12, weight: .medium))
                        .foregroundStyle(Theme.subtext)
                    TextField("https://<TAILSCALE_IP>:8443", text: $url)
                        .keyboardType(.URL)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled(true)
                        .font(.system(size: 15, design: .monospaced))
                        .padding(11)
                        .background(RoundedRectangle(cornerRadius: 10, style: .continuous).fill(Theme.cardSoft))
                        .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous).stroke(Theme.line, lineWidth: 1))
                }
                VStack(alignment: .leading, spacing: 6) {
                    Text("访问令牌")
                        .font(.system(size: 12, weight: .medium))
                        .foregroundStyle(Theme.subtext)
                    HStack(spacing: 8) {
                        Group {
                            if showToken {
                                TextField("48 位十六进制访问令牌", text: $token)
                            } else {
                                SecureField("48 位十六进制访问令牌", text: $token)
                            }
                        }
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled(true)
                        .font(.system(size: 14, design: .monospaced))
                        Button {
                            showToken.toggle()
                        } label: {
                            Image(systemName: showToken ? "eye.slash.fill" : "eye.fill")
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
                Toggle(isOn: $allowInsecure) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text("允许明文 HTTP（仅调试）")
                            .font(.system(size: 14, weight: .medium))
                            .foregroundStyle(Theme.text)
                        Text("默认要求 HTTPS/WSS。打开后才会接受 http:// 地址，连接为明文传输，请勿在不可信网络使用。")
                            .font(.system(size: 11.5))
                            .foregroundStyle(Theme.faint)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }
                .tint(Theme.brandDeep)
            }
            .card()

            // MARK: 操作
            VStack(spacing: 10) {
                Button {
                    save()
                } label: {
                    HStack(spacing: 6) {
                        Image(systemName: "checkmark.circle.fill")
                        Text(isOnboarding ? "保存并连接" : "保存并重新连接")
                            .fontWeight(.bold)
                    }
                    .font(.system(size: 15))
                    .foregroundStyle(Theme.onBrand)
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 13)
                    .background(RoundedRectangle(cornerRadius: 13, style: .continuous).fill(Theme.brand))
                }
                Button {
                    testConnection()
                } label: {
                    HStack(spacing: 6) {
                        if testing {
                            ProgressView().tint(Theme.info).scaleEffect(0.8)
                        } else {
                            Image(systemName: "antenna.radiowaves.left.and.right")
                        }
                        Text(testing ? "正在测试连接…" : "测试连接（不保存）")
                            .fontWeight(.semibold)
                    }
                    .font(.system(size: 15))
                    .foregroundStyle(Theme.info)
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 12)
                    .background(RoundedRectangle(cornerRadius: 13, style: .continuous).fill(Theme.info.opacity(0.10)))
                    .overlay(RoundedRectangle(cornerRadius: 13, style: .continuous).stroke(Theme.info.opacity(0.3), lineWidth: 1))
                }
                .disabled(testing)

                if !isOnboarding {
                    Button(role: .destructive) {
                        showClearConfirm = true
                    } label: {
                        Text("断开并清除配置")
                            .font(.system(size: 14, weight: .semibold))
                            .foregroundStyle(Theme.bad)
                            .frame(maxWidth: .infinity)
                            .padding(.vertical, 11)
                    }
                }
            }

            if let notice = store.tokenMissingNotice, !notice.isEmpty {
                NoticeRow(icon: "key.fill", color: Theme.warn, title: "需要重新配置访问令牌", detail: notice)
            }
            if let e = errorText, !e.isEmpty {
                ErrorBanner(text: e)
            }
            if let i = infoText, !i.isEmpty {
                NoticeRow(icon: "checkmark.circle.fill", color: Theme.ok, title: "测试结果", detail: i)
            }

            // MARK: 当前状态
            if store.isConfigured {
                VStack(alignment: .leading, spacing: 8) {
                    SectionHeader(title: "当前连接")
                    KeyValueRow(key: "实时连接", value: store.wsState.shortLabel,
                                valueColor: store.isLive ? Theme.ok : Theme.warn)
                    KeyValueRow(key: "服务端版本", value: Fmt.orDash(store.serverVersion))
                    KeyValueRow(key: "协议版本", value: store.protocolVersion.map { "v\($0)" } ?? "—")
                    KeyValueRow(key: "数据结构", value: store.serverSchemaVersion.map { "schema v\($0)" } ?? "—")
                    KeyValueRow(key: "API 版本", value: Fmt.orDash(store.serverApiVersion))
                    KeyValueRow(key: "TLS 加密", value: store.serverTls == true ? "已启用（WSS）" : (store.serverTls == false ? "未启用（明文，仅调试）" : "—"),
                                valueColor: store.serverTls == true ? Theme.ok : Theme.warn)
                    KeyValueRow(key: "最近快照", value: Fmt.full(store.lastSnapshotAt))
                    KeyValueRow(key: "最近消息", value: store.lastMessageAt.map { Fmt.time($0.timeIntervalSince1970 * 1000) } ?? "—")
                }
                .card()
            }

            // MARK: 证书安装说明
            VStack(alignment: .leading, spacing: 8) {
                SectionHeader(title: "首次使用：安装并信任服务器证书", subtitle: "服务端默认使用自签名 HTTPS 证书")
                stepRow(1, "在 Windows 上把证书文件传给 iPhone：文件位于 %APPDATA%\\AI 调度台\\monitor\\certs\\server.cer（AirDrop、微信文件传输助手、iCloud 均可）")
                stepRow(2, "在 iPhone 上点开 server.cer → 进入「设置 → 通用 → VPN 与设备管理」安装描述文件")
                stepRow(3, "进入「设置 → 通用 → 关于本机 → 证书信任设置」，为「AI 调度台监控服务」开启完全信任")
                stepRow(4, "确认 iPhone 已开启 Tailscale 并登录同一账号，再回到本应用填写地址与令牌")
                Text("应用不会绕过系统证书校验；如果证书不受信任，连接会失败并提示证书问题。")
                    .font(.system(size: 11.5))
                    .foregroundStyle(Theme.faint)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .card()

            // MARK: 云端遥控台配置（HTTPS 强制 + Keychain）
            VStack(alignment: .leading, spacing: 10) {
                SectionHeader(title: "云端遥控台（HTTPS）", subtitle: "连接云端队列 API 以派发任务、审批 pending_approval 与确认告警（仅允许 HTTPS）")
                VStack(alignment: .leading, spacing: 6) {
                    Text("云端队列地址")
                        .font(.system(size: 12, weight: .medium))
                        .foregroundStyle(Theme.subtext)
                    TextField("https://<YOUR_DOMAIN>", text: $cloudURL)
                        .keyboardType(.URL)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled(true)
                        .font(.system(size: 14.5, design: .monospaced))
                        .padding(11)
                        .background(RoundedRectangle(cornerRadius: 10, style: .continuous).fill(Theme.cardSoft))
                        .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous).stroke(Theme.line, lineWidth: 1))
                }
                VStack(alignment: .leading, spacing: 6) {
                    Text("云端访问令牌（存入系统 Keychain，不落明文）")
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
                HStack(spacing: 8) {
                    Button {
                        saveCloud()
                    } label: {
                        Text("保存云端配置")
                            .font(.system(size: 14, weight: .bold))
                            .foregroundStyle(Theme.onBrand)
                            .frame(maxWidth: .infinity)
                            .padding(.vertical, 10)
                            .background(RoundedRectangle(cornerRadius: 10, style: .continuous).fill(Theme.brand))
                    }
                    Button {
                        testCloudConnection()
                    } label: {
                        Text(cloudTesting ? "测试中…" : "测试 HTTPS")
                            .font(.system(size: 14, weight: .semibold))
                            .foregroundStyle(Theme.info)
                            .frame(maxWidth: .infinity)
                            .padding(.vertical, 10)
                            .background(RoundedRectangle(cornerRadius: 10, style: .continuous).fill(Theme.info.opacity(0.10)))
                            .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous).stroke(Theme.info.opacity(0.3), lineWidth: 1))
                    }
                    .disabled(cloudTesting)
                }
                if store.isCloudConfigured && !isOnboarding {
                    Button(role: .destructive) {
                        showCloudClearConfirm = true
                    } label: {
                        Text("清除云端遥控台配置")
                            .font(.system(size: 13, weight: .semibold))
                            .foregroundStyle(Theme.bad)
                            .frame(maxWidth: .infinity)
                            .padding(.vertical, 6)
                    }
                }
                if let notice = store.cloudTokenMissingNotice, !notice.isEmpty {
                    NoticeRow(icon: "key.fill", color: Theme.warn, title: "云端令牌缺失", detail: notice)
                }
                if let ce = cloudError, !ce.isEmpty {
                    ErrorBanner(text: ce)
                }
                if let ci = cloudInfo, !ci.isEmpty {
                    NoticeRow(icon: "checkmark.circle.fill", color: Theme.ok, title: "云端测试", detail: ci)
                }
                Text("安全策略：云端遥控台拒绝任何明文 http:// 地址，令牌仅存系统 Keychain，不写入 UserDefaults。")
                    .font(.system(size: 11.5))
                    .foregroundStyle(Theme.faint)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .card()

            // MARK: 告警通知（本地轮询占位）
            VStack(alignment: .leading, spacing: 10) {
                SectionHeader(title: "告警通知（本地轮询占位）", subtitle: "发现新的开放 Watchdog 告警时发送系统本地通知")
                KeyValueRow(key: "系统通知权限", value: store.localAlertAuthState.displayLabel,
                            valueColor: store.localAlertAuthState.canDeliver ? Theme.ok : Theme.warn)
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
                KeyValueRow(key: "应用", value: "AI Farm Monitor（监控 + 云端遥控台 v1）")
                KeyValueRow(key: "应用版本", value: appVersion())
                KeyValueRow(key: "监控通道", value: "只读：GET / WebSocket 订阅桌面端状态")
                KeyValueRow(key: "云端遥控", value: "强制 HTTPS + Keychain：任务流、派任务、审批卡、Watchdog 告警确认")
            }
            .card()
        }
        .onAppear {
            guard !loaded else { return }
            loaded = true
            url = store.baseURLString
            token = store.token
            allowInsecure = store.allowInsecure
            cloudURL = store.cloudURLString
            cloudToken = store.cloudToken
            cloudWorkspace = store.cloudDefaultWorkspace
        }
        .confirmationDialog("确定清除服务器配置与访问令牌？", isPresented: $showClearConfirm, titleVisibility: .visible) {
            Button("清除并断开", role: .destructive) {
                store.clearConfiguration()
                onSaved?()
            }
            Button("取消", role: .cancel) {}
        }
        .confirmationDialog("确定清除云端遥控台配置与 Keychain 令牌？", isPresented: $showCloudClearConfirm, titleVisibility: .visible) {
            Button("清除云端配置", role: .destructive) {
                store.clearCloudConfiguration()
                cloudURL = ""
                cloudToken = ""
            }
            Button("取消", role: .cancel) {}
        }
    }

    @ViewBuilder
    private func stepRow(_ n: Int, _ text: String) -> some View {
        HStack(alignment: .top, spacing: 8) {
            Text("\(n)")
                .font(.system(size: 11, weight: .bold, design: .rounded))
                .foregroundStyle(Theme.onBrand)
                .frame(width: 18, height: 18)
                .background(Circle().fill(Theme.brand))
            Text(text)
                .font(.system(size: 12.5))
                .foregroundStyle(Theme.subtext)
                .fixedSize(horizontal: false, vertical: true)
        }
    }

    private func appVersion() -> String {
        let v = Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "1.0"
        let b = Bundle.main.infoDictionary?["CFBundleVersion"] as? String ?? "1"
        return "\(v)（\(b)）"
    }

    private func save() {
        errorText = nil
        infoText = nil
        if let msg = store.saveConfiguration(rawURL: url, rawToken: token, allowInsecure: allowInsecure) {
            errorText = msg
            return
        }
        url = store.baseURLString
        token = store.token
        infoText = "已保存配置，正在连接 Windows 主机…"
        onSaved?()
    }

    private func testConnection() {
        errorText = nil
        infoText = nil
        if let msg = ConfigStore.validateMessage(raw: url, allowInsecure: allowInsecure) {
            errorText = msg
            return
        }
        guard let base = ConfigStore.normalizeBaseURL(url, allowInsecure: allowInsecure) else {
            errorText = "服务器地址格式不正确"
            return
        }
        let tk = token.trimmingCharacters(in: .whitespacesAndNewlines)
        if tk.isEmpty {
            errorText = "请输入访问令牌"
            return
        }
        testing = true
        let client = APIClient(baseURL: base, token: tk)
        Task { @MainActor in
            do {
                let ov = try await client.overview()
                testing = false
                infoText = "连接成功：主机 \(ov.host.hostname ?? "—")，农场状态「\(ov.farm.label)」，Agent \(ov.agents.total) 个，任务 \(ov.tasks.total) 个"
            } catch {
                testing = false
                errorText = (error as? APIError)?.localizedDescription ?? error.localizedDescription
            }
        }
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

// MARK: - 设置页（已配置后以 Sheet 弹出）

struct SettingsView: View {
    @EnvironmentObject var store: FarmStore
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            ZStack {
                Theme.bg.ignoresSafeArea()
                ScrollView {
                    SettingsForm(isOnboarding: false, onSaved: {
                        if !store.isConfigured { dismiss() }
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
                        Text("办公室 AI 农场 · iOS 只读远程监控")
                            .font(.system(size: 14, weight: .medium))
                            .foregroundStyle(Theme.subtext)
                        HStack(spacing: 6) {
                            Pill(text: "只读", color: Theme.ok, icon: "lock.fill")
                            Pill(text: "HTTPS / WSS", color: Theme.info, icon: "checkmark.shield.fill")
                            Pill(text: "Tailscale 内网", color: Theme.purple, icon: "network")
                        }
                        .padding(.top, 2)
                    }
                    .padding(.top, 26)
                    .padding(.bottom, 6)

                    SettingsForm(isOnboarding: true)
                        .padding(.horizontal, 16)

                    Text("令牌在 Windows 主机上获取：在项目目录运行\nnode src/monitor/server.js --print-token")
                        .font(.system(size: 11.5, design: .monospaced))
                        .foregroundStyle(Theme.faint)
                        .multilineTextAlignment(.center)
                        .padding(.horizontal, 24)
                        .padding(.bottom, 24)
                }
            }
        }
    }
}
