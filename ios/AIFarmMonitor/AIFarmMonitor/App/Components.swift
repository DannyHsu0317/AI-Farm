// AI Farm Monitor · 通用组件
import SwiftUI

// MARK: - 资源映射

enum AssetMap {
    static func avatarAsset(name: String, avatar: String?) -> String? {
        let base = (avatar ?? "").lowercased()
        let n = name.lowercased()
        if base.contains("meta_muse") || n.contains("muse") { return "AvatarMetaMuse" }
        if base.contains("workbuddy") || n.contains("workbuddy") { return "AvatarWorkbuddy" }
        if base.contains("gemini") || n.contains("gemini") { return "AvatarGemini" }
        if base.contains("antigravity") || n.contains("antigravity") { return "AvatarAntigravity" }
        if base.contains("doubao") || name.contains("豆包") { return "AvatarDoubao" }
        if base.contains("gpt") || n.contains("gpt") { return "AvatarGpt" }
        return nil
    }

    static func exists(_ asset: String) -> Bool {
        UIImage(named: asset) != nil
    }

    static func mascotForAgent(_ state: String?) -> String {
        switch state ?? "" {
        case "执行中": return "StatusWorking"
        case "等待授权": return "StatusApproval"
        case "执行失败", "异常": return "StatusError"
        case "在线": return "StatusSuccess"
        case "未连接": return "StatusOffline"
        default: return "StatusConnecting"
        }
    }

    static func mascotForFarm(_ code: String?) -> String {
        switch code ?? "" {
        case "ok": return "StatusCelebration"
        case "degraded": return "StatusError"
        case "stale": return "StatusWaiting"
        case "dispatch_stopped": return "StatusOffline"
        default: return "StatusConnecting"
        }
    }

    static func mascotForTask(_ status: String?) -> String {
        switch status ?? "" {
        case "运行中": return "StatusWorking"
        case "等待交接": return "StatusConnecting"
        case "等待人工确认": return "StatusApproval"
        case "已完成": return "StatusSuccess"
        case "失败": return "StatusError"
        case "已取消": return "StatusOffline"
        default: return "StatusIdle"
        }
    }

    // V2.1：原生 SF Symbols 映射（替代奶蛙位图，保留旧资产名兼容入参）
    static func symbolForAsset(_ asset: String) -> String {
        switch asset {
        case "StatusIdle": return "tray"
        case "StatusWorking": return "gearshape.2"
        case "StatusWaiting": return "clock"
        case "StatusApproval": return "hand.raised"
        case "StatusError": return "exclamationmark.triangle"
        case "StatusOffline": return "wifi.slash"
        case "StatusSuccess": return "checkmark.circle"
        case "StatusConnecting": return "antenna.radiowaves.left.and.right"
        case "StatusCelebration": return "checkmark.seal"
        default: return "square.grid.2x2"
        }
    }

    static func symbolColorForAsset(_ asset: String) -> Color {
        switch asset {
        case "StatusError": return Theme.bad
        case "StatusApproval", "StatusWaiting": return Theme.warn
        case "StatusSuccess", "StatusCelebration": return Theme.ok
        case "StatusWorking", "StatusConnecting": return Theme.accent
        default: return Theme.subtext
        }
    }
}

// MARK: - 统一原生 SF Symbols 图标徽章（V2.1）

struct AppSymbolIcon: View {
    let systemName: String
    var size: CGFloat = 56
    var color: Color = Theme.accent

    var body: some View {
        ZStack {
            RoundedRectangle(cornerRadius: size * 0.25, style: .continuous)
                .fill(color.opacity(0.12))
                .overlay(
                    RoundedRectangle(cornerRadius: size * 0.25, style: .continuous)
                        .stroke(color.opacity(0.22), lineWidth: 1)
                )
            Image(systemName: systemName)
                .font(.system(size: size * 0.44, weight: .medium))
                .foregroundStyle(color)
        }
        .frame(width: size, height: size)
        .accessibilityHidden(true)
    }
}

// MARK: - 兼容图标视图（已切换为原生 SF Symbols，不再渲染拟人位图）

struct MascotView: View {
    let asset: String
    var size: CGFloat = 56

    var body: some View {
        AppSymbolIcon(
            systemName: AssetMap.symbolForAsset(asset),
            size: size,
            color: AssetMap.symbolColorForAsset(asset)
        )
    }
}

struct AvatarView: View {
    let name: String
    var avatar: String? = nil
    var state: String? = nil
    var size: CGFloat = 48
    var showDot: Bool = true

    private var monogram: String {
        let trimmed = name.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return "AI" }
        return String(trimmed.prefix(1)).uppercased()
    }

    var body: some View {
        ZStack(alignment: .bottomTrailing) {
            ZStack {
                Circle().fill(Theme.cardSoft)
                Text(monogram)
                    .font(.system(size: size * 0.4, weight: .semibold, design: .rounded))
                    .foregroundStyle(Theme.text)
            }
            .frame(width: size, height: size)
            .clipShape(Circle())
            .overlay(Circle().stroke(Theme.line, lineWidth: 1))

            if showDot {
                Circle()
                    .fill(StatusStyle.agentColor(state))
                    .frame(width: size * 0.26, height: size * 0.26)
                    .overlay(Circle().stroke(Theme.card, lineWidth: 2))
                    .offset(x: 1, y: 1)
            }
        }
    }
}

// MARK: - 标签 / 药丸

struct Pill: View {
    let text: String
    var color: Color = Theme.muted
    var icon: String? = nil
    var filled: Bool = false
    var foreground: Color? = nil

    var body: some View {
        HStack(spacing: 4) {
            if let icon = icon {
                Image(systemName: icon).font(.system(size: 10, weight: .semibold))
            }
            Text(text)
                .font(.system(size: 12, weight: .semibold))
                .lineLimit(1)
        }
        .foregroundStyle(foreground ?? (filled ? Theme.onAccent : color))
        .padding(.horizontal, 8)
        .padding(.vertical, 4)
        .background(
            Capsule().fill(filled ? color : color.opacity(0.14))
        )
        .overlay(
            Capsule().stroke(filled ? Color.clear : color.opacity(0.28), lineWidth: 0.8)
        )
    }
}

struct StatusPill: View {
    let text: String
    let color: Color
    let icon: String

    var body: some View {
        Pill(text: text, color: color, icon: icon)
    }
}

// MARK: - 统计磁贴

struct StatTile: View {
    let title: String
    let value: String
    var sub: String? = nil
    var color: Color = Theme.text
    var icon: String? = nil
    var highlight: Bool = false

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 5) {
                if let icon = icon {
                    Image(systemName: icon)
                        .font(.system(size: 11, weight: .semibold))
                        .foregroundStyle(color)
                }
                Text(title)
                    .font(.system(size: 12, weight: .medium))
                    .foregroundStyle(Theme.subtext)
                    .lineLimit(1)
            }
            Text(value)
                .font(.system(size: 26, weight: .heavy, design: .rounded))
                .foregroundStyle(color)
                .lineLimit(1)
                .minimumScaleFactor(0.6)
            if let sub = sub, !sub.isEmpty {
                Text(sub)
                    .font(.system(size: 11))
                    .foregroundStyle(Theme.faint)
                    .lineLimit(2)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(12)
        .background(
            RoundedRectangle(cornerRadius: 14, style: .continuous)
                .fill(highlight ? color.opacity(0.10) : Theme.cardSoft)
        )
        .overlay(
            RoundedRectangle(cornerRadius: 14, style: .continuous)
                .stroke(highlight ? color.opacity(0.35) : Theme.line, lineWidth: 1)
        )
    }
}

// MARK: - 区块标题

struct SectionHeader: View {
    let title: String
    var subtitle: String? = nil
    var trailing: String? = nil

    var body: some View {
        HStack(alignment: .firstTextBaseline) {
            VStack(alignment: .leading, spacing: 2) {
                Text(title)
                    .font(.system(size: 16, weight: .bold))
                    .foregroundStyle(Theme.text)
                if let s = subtitle, !s.isEmpty {
                    Text(s)
                        .font(.system(size: 12))
                        .foregroundStyle(Theme.faint)
                }
            }
            Spacer()
            if let t = trailing, !t.isEmpty {
                Text(t)
                    .font(.system(size: 12, weight: .medium))
                    .foregroundStyle(Theme.subtext)
            }
        }
    }
}

// MARK: - 键值行

struct KeyValueRow: View {
    let key: String
    let value: String
    var valueColor: Color = Theme.text
    var mono: Bool = false

    var body: some View {
        HStack(alignment: .top, spacing: 10) {
            Text(key)
                .font(.system(size: 13))
                .foregroundStyle(Theme.subtext)
                .frame(width: 88, alignment: .leading)
            Text(value)
                .font(.system(size: 13, weight: .medium, design: mono ? .monospaced : .default))
                .foregroundStyle(valueColor)
                .frame(maxWidth: .infinity, alignment: .leading)
                .textSelection(.enabled)
        }
        .padding(.vertical, 4)
    }
}

// MARK: - 进度条

struct ProgressBar: View {
    let percent: Int
    var color: Color = Theme.info
    var height: CGFloat = 8

    var body: some View {
        GeometryReader { geo in
            ZStack(alignment: .leading) {
                Capsule().fill(Theme.line.opacity(0.7))
                Capsule()
                    .fill(color)
                    .frame(width: max(0, min(geo.size.width, geo.size.width * CGFloat(percent) / 100.0)))
            }
        }
        .frame(height: height)
    }
}

// MARK: - 空状态 / 错误横幅

struct EmptyStateView: View {
    var asset: String = "StatusIdle"
    let title: String
    var message: String? = nil
    var actionTitle: String? = nil
    var action: (() -> Void)? = nil

    var body: some View {
        VStack(spacing: 10) {
            MascotView(asset: asset, size: 56)
            Text(title)
                .font(.system(size: 15, weight: .semibold))
                .foregroundStyle(Theme.text)
                .multilineTextAlignment(.center)
            if let m = message, !m.isEmpty {
                Text(m)
                    .font(.system(size: 13))
                    .foregroundStyle(Theme.subtext)
                    .multilineTextAlignment(.center)
                    .fixedSize(horizontal: false, vertical: true)
            }
            if let t = actionTitle, let a = action {
                Button(action: a) {
                    Text(t)
                        .font(.system(size: 14, weight: .semibold))
                        .foregroundStyle(Theme.onAccent)
                        .padding(.horizontal, 18)
                        .padding(.vertical, 9)
                        .background(Capsule().fill(Theme.accentFill))
                }
                .padding(.top, 4)
            }
        }
        .padding(.vertical, 26)
        .padding(.horizontal, 20)
        .frame(maxWidth: .infinity)
    }
}

struct ErrorBanner: View {
    let text: String
    var onRetry: (() -> Void)? = nil
    var onDismiss: (() -> Void)? = nil

    var body: some View {
        HStack(alignment: .top, spacing: 8) {
            Image(systemName: "exclamationmark.triangle.fill")
                .font(.system(size: 13))
                .foregroundStyle(Theme.warn)
                .padding(.top, 2)
            Text(text)
                .font(.system(size: 13))
                .foregroundStyle(Theme.text)
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, alignment: .leading)
            if let r = onRetry {
                Button("重试", action: r)
                    .font(.system(size: 13, weight: .semibold))
                    .foregroundStyle(Theme.info)
            }
            if let d = onDismiss {
                Button(action: d) {
                    Image(systemName: "xmark").font(.system(size: 11, weight: .bold)).foregroundStyle(Theme.faint)
                }
            }
        }
        .padding(10)
        .background(RoundedRectangle(cornerRadius: 12, style: .continuous).fill(Theme.warn.opacity(0.13)))
        .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).stroke(Theme.warn.opacity(0.35), lineWidth: 1))
    }
}

/// 数据过期 / 服务停止的醒目提示：绝不把旧数据当成实时
struct StaleBanner: View {
    let title: String
    let detail: String

    var body: some View {
        HStack(alignment: .top, spacing: 10) {
            Image(systemName: "clock.badge.exclamationmark.fill")
                .font(.system(size: 18))
                .foregroundStyle(Theme.warn)
            VStack(alignment: .leading, spacing: 3) {
                Text(title)
                    .font(.system(size: 14, weight: .bold))
                    .foregroundStyle(Theme.text)
                Text(detail)
                    .font(.system(size: 12))
                    .foregroundStyle(Theme.subtext)
                    .fixedSize(horizontal: false, vertical: true)
            }
            Spacer(minLength: 0)
        }
        .padding(12)
        .background(RoundedRectangle(cornerRadius: 14, style: .continuous).fill(Theme.warn.opacity(0.14)))
        .overlay(RoundedRectangle(cornerRadius: 14, style: .continuous).stroke(Theme.warn.opacity(0.45), lineWidth: 1))
    }
}

// MARK: - 能力标签横向滚动

struct TagScroll: View {
    let tags: [String]
    var color: Color = Theme.info

    var body: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 6) {
                ForEach(tags, id: \.self) { t in
                    Text(t)
                        .font(.system(size: 12))
                        .foregroundStyle(color)
                        .padding(.horizontal, 9)
                        .padding(.vertical, 5)
                        .background(Capsule().fill(color.opacity(0.12)))
                        .overlay(Capsule().stroke(color.opacity(0.25), lineWidth: 0.8))
                }
            }
        }
    }
}

// MARK: - 多行文本块（等宽、可选中）

struct TextBlock: View {
    let text: String
    var mono: Bool = true
    var maxHeight: CGFloat? = nil

    var body: some View {
        Group {
            if let h = maxHeight {
                ScrollView {
                    Text(text)
                        .font(.system(size: 12.5, weight: .regular, design: mono ? .monospaced : .default))
                        .foregroundStyle(Theme.text)
                        .textSelection(.enabled)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
                .frame(maxHeight: h)
            } else {
                Text(text)
                    .font(.system(size: 12.5, weight: .regular, design: mono ? .monospaced : .default))
                    .foregroundStyle(Theme.text)
                    .textSelection(.enabled)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .padding(10)
        .background(RoundedRectangle(cornerRadius: 10, style: .continuous).fill(Theme.cardSoft))
        .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous).stroke(Theme.line, lineWidth: 1))
    }
}

// MARK: - 小标签行（如「最近错误」）

struct NoticeRow: View {
    let icon: String
    let color: Color
    let title: String
    let detail: String

    var body: some View {
        HStack(alignment: .top, spacing: 8) {
            Image(systemName: icon)
                .font(.system(size: 12, weight: .semibold))
                .foregroundStyle(color)
                .padding(.top, 2)
            VStack(alignment: .leading, spacing: 2) {
                Text(title)
                    .font(.system(size: 13, weight: .semibold))
                    .foregroundStyle(Theme.text)
                Text(detail)
                    .font(.system(size: 12))
                    .foregroundStyle(Theme.subtext)
                    .fixedSize(horizontal: false, vertical: true)
            }
            Spacer(minLength: 0)
        }
        .padding(10)
        .background(RoundedRectangle(cornerRadius: 10, style: .continuous).fill(color.opacity(0.10)))
    }
}
