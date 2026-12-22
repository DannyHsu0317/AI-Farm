// AI Farm Monitor · 时间 / 容量 / 状态文案格式化
// 服务端时间戳一律为毫秒（Double）
import Foundation
import SwiftUI

enum Fmt {
    private static let timeFmt: DateFormatter = {
        let f = DateFormatter()
        f.locale = Locale(identifier: "zh_CN")
        f.dateFormat = "HH:mm:ss"
        return f
    }()

    private static let shortFmt: DateFormatter = {
        let f = DateFormatter()
        f.locale = Locale(identifier: "zh_CN")
        f.dateFormat = "MM-dd HH:mm"
        return f
    }()

    private static let fullFmt: DateFormatter = {
        let f = DateFormatter()
        f.locale = Locale(identifier: "zh_CN")
        f.dateFormat = "yyyy-MM-dd HH:mm:ss"
        return f
    }()

    private static let dayFmt: DateFormatter = {
        let f = DateFormatter()
        f.locale = Locale(identifier: "zh_CN")
        f.dateFormat = "MM-dd"
        return f
    }()

    static func date(_ ms: Double?) -> Date? {
        guard let ms = ms, ms > 0, ms.isFinite else { return nil }
        // 兼容秒级时间戳
        let seconds = ms > 100_000_000_000 ? ms / 1000.0 : ms
        return Date(timeIntervalSince1970: seconds)
    }

    static func time(_ ms: Double?) -> String {
        guard let d = date(ms) else { return "—" }
        return timeFmt.string(from: d)
    }

    static func short(_ ms: Double?) -> String {
        guard let d = date(ms) else { return "—" }
        let cal = Calendar.current
        if cal.isDateInToday(d) { return "今天 " + timeFmt.string(from: d) }
        if cal.isDateInYesterday(d) { return "昨天 " + timeFmt.string(from: d) }
        return shortFmt.string(from: d)
    }

    static func full(_ ms: Double?) -> String {
        guard let d = date(ms) else { return "—" }
        return fullFmt.string(from: d)
    }

    static func relative(_ ms: Double?) -> String {
        guard let ms = ms, ms > 0 else { return "—" }
        let now = Date().timeIntervalSince1970 * 1000
        return age(Int((now - ms) / 1000))
    }

    /// 距今多久（秒 → 中文）
    static func age(_ seconds: Int?) -> String {
        guard let s = seconds else { return "—" }
        if s < 0 { return "刚刚" }
        if s < 5 { return "刚刚" }
        if s < 60 { return "\(s) 秒前" }
        if s < 3600 { return "\(s / 60) 分钟前" }
        if s < 86400 { return "\(s / 3600) 小时前" }
        return "\(s / 86400) 天前"
    }

    /// 持续时长（秒 → 中文）
    static func duration(_ seconds: Int?) -> String {
        guard let s = seconds, s >= 0 else { return "—" }
        if s < 60 { return "\(s) 秒" }
        if s < 3600 {
            let m = s / 60, r = s % 60
            return r == 0 ? "\(m) 分钟" : "\(m) 分 \(r) 秒"
        }
        if s < 86400 {
            let h = s / 3600, m = (s % 3600) / 60
            return m == 0 ? "\(h) 小时" : "\(h) 小时 \(m) 分"
        }
        let d = s / 86400, h = (s % 86400) / 3600
        return h == 0 ? "\(d) 天" : "\(d) 天 \(h) 小时"
    }

    static func bytes(_ value: Double?) -> String {
        guard let v = value, v >= 0, v.isFinite else { return "—" }
        let units = ["B", "KB", "MB", "GB", "TB"]
        var n = v
        var i = 0
        while n >= 1024 && i < units.count - 1 {
            n /= 1024
            i += 1
        }
        if i == 0 { return "\(Int(n)) B" }
        return String(format: n >= 100 ? "%.0f %@" : (n >= 10 ? "%.1f %@" : "%.2f %@"), n, units[i])
    }

    static func percent(_ value: Double?) -> String {
        guard let v = value, v.isFinite else { return "—" }
        if v == v.rounded() { return "\(Int(v))%" }
        return String(format: "%.1f%%", v)
    }

    static func orDash(_ s: String?) -> String {
        guard let s = s, !s.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return "—" }
        return s
    }
}

// MARK: - 状态颜色与图标

enum StatusStyle {
    static func agentColor(_ state: String?) -> Color {
        switch state ?? "" {
        case "在线": return Theme.ok
        case "执行中": return Theme.info
        case "等待授权": return Theme.warn
        case "执行失败", "异常": return Theme.bad
        default: return Theme.muted
        }
    }

    static func agentIcon(_ state: String?) -> String {
        switch state ?? "" {
        case "在线": return "checkmark.circle.fill"
        case "执行中": return "gearshape.2.fill"
        case "等待授权": return "hand.raised.fill"
        case "执行失败", "异常": return "exclamationmark.triangle.fill"
        default: return "minus.circle.fill"
        }
    }

    static func taskColor(_ status: String?) -> Color {
        switch status ?? "" {
        case "运行中": return Theme.info
        case "等待交接": return Theme.purple
        case "等待人工确认": return Theme.warn
        case "已完成": return Theme.ok
        case "失败": return Theme.bad
        case "已取消": return Theme.muted
        case "空闲": return Theme.muted
        default: return Theme.muted
        }
    }

    static func taskIcon(_ status: String?) -> String {
        switch status ?? "" {
        case "运行中": return "play.circle.fill"
        case "等待交接": return "arrow.left.arrow.right.circle.fill"
        case "等待人工确认": return "hand.raised.fill"
        case "已完成": return "checkmark.seal.fill"
        case "失败": return "xmark.octagon.fill"
        case "已取消": return "xmark.circle.fill"
        case "空闲": return "tray.fill"
        default: return "circle.fill"
        }
    }

    static func farmColor(_ code: String?) -> Color {
        switch code ?? "" {
        case "ok": return Theme.ok
        case "degraded": return Theme.warn
        case "stale": return Theme.warn
        case "dispatch_stopped": return Theme.bad
        default: return Theme.muted
        }
    }

    static func farmIcon(_ code: String?) -> String {
        switch code ?? "" {
        case "ok": return "checkmark.shield.fill"
        case "degraded": return "exclamationmark.triangle.fill"
        case "stale": return "clock.badge.exclamationmark.fill"
        case "dispatch_stopped": return "bolt.slash.fill"
        default: return "questionmark.circle.fill"
        }
    }

    static func levelColor(_ level: String?) -> Color {
        switch (level ?? "").lowercased() {
        case "error", "错误": return Theme.bad
        case "warn", "warning", "警告": return Theme.warn
        case "success", "成功": return Theme.ok
        case "debug", "调试": return Theme.muted
        default: return Theme.info
        }
    }

    static func levelLabel(_ level: String?) -> String {
        switch (level ?? "").lowercased() {
        case "error": return "错误"
        case "warn", "warning": return "警告"
        case "success": return "成功"
        case "debug": return "调试"
        case "info": return "信息"
        default: return level ?? "信息"
        }
    }

    static func reviewLabel(_ review: String?) -> String {
        switch review ?? "" {
        case "已确认": return "已确认"
        case "退回": return "已退回"
        case "待确认": return "待确认"
        default: return review?.isEmpty == false ? review! : "未审核"
        }
    }

    static func reviewColor(_ review: String?) -> Color {
        switch review ?? "" {
        case "已确认": return Theme.ok
        case "退回": return Theme.bad
        case "待确认": return Theme.warn
        default: return Theme.muted
        }
    }
}
