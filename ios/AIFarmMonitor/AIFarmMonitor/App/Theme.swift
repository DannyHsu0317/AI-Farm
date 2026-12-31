// AI Farm Monitor · 视觉主题（AI Farm V2.1 设计系统底座）
// 浅色 / 深色两套语义色，跟随系统外观自动切换；中性灰阶 + iOS System Blue + 8pt 栅格
import SwiftUI
import UIKit

extension Color {
    init(hex: UInt32, alpha: Double = 1) {
        let r = Double((hex >> 16) & 0xFF) / 255.0
        let g = Double((hex >> 8) & 0xFF) / 255.0
        let b = Double(hex & 0xFF) / 255.0
        self.init(.sRGB, red: r, green: g, blue: b, opacity: alpha)
    }

    init(light: UInt32, dark: UInt32) {
        self.init(uiColor: UIColor { trait in
            let hex = trait.userInterfaceStyle == .dark ? dark : light
            return UIColor(red: CGFloat((hex >> 16) & 0xFF) / 255.0,
                           green: CGFloat((hex >> 8) & 0xFF) / 255.0,
                           blue: CGFloat(hex & 0xFF) / 255.0,
                           alpha: 1.0)
        })
    }
}

enum Theme {
    // 中性灰阶背景与卡片
    static let bg = Color(light: 0xF2F2F7, dark: 0x000000)
    static let card = Color(light: 0xFFFFFF, dark: 0x1C1C1E)
    static let cardSoft = Color(light: 0xF5F5F7, dark: 0x2C2C2E)
    static let cardDeep = Color(light: 0xE5E5EA, dark: 0x3A3A3C)
    static let line = Color(light: 0xD1D1D6, dark: 0x38383A)

    // 文字层级
    static let text = Color(light: 0x1D1D1F, dark: 0xF5F5F7)
    static let subtext = Color(light: 0x5C5C60, dark: 0xAEAEB2)
    static let faint = Color(light: 0x6E6E73, dark: 0x98989D)

    // 语义状态文字/图标色（在浅色/深色表面与 10%–14% 淡底上均 >= 4.5:1）
    static let ok = Color(light: 0x176B2C, dark: 0x30D158)
    static let bad = Color(light: 0xB80012, dark: 0xFF8982)
    static let warn = Color(light: 0x9A4200, dark: 0xFFB340)
    static let info = Color(light: 0x0055B3, dark: 0x6BB5FF)
    static let purple = Color(light: 0x7A349E, dark: 0xDF9EFF)
    static let muted = Color(light: 0x5C5C60, dark: 0xAEAEB2)

    // 实心按钮填充色与填充层前景色（与语义文字色、通用 onBrand 解耦）
    static let accent = info
    static let accentFill = Color(light: 0x0066CC, dark: 0x0066CC)
    static let accentSoft = Color(light: 0xE5F1FC, dark: 0x12263A)
    static let onAccent = Color(light: 0xFFFFFF, dark: 0xFFFFFF)
    static let onAccentSecondary = Color(light: 0xECF4FF, dark: 0xECF4FF)
    static let okFill = Color(light: 0x1E7B34, dark: 0x1E7B34)
    static let onOk = Color(light: 0xFFFFFF, dark: 0xFFFFFF)
    static let badFill = Color(light: 0xC40014, dark: 0xC40014)
    static let onBad = Color(light: 0xFFFFFF, dark: 0xFFFFFF)
    static let warnFill = Color(light: 0x9A4200, dark: 0x9A4200)
    static let onWarn = Color(light: 0xFFFFFF, dark: 0xFFFFFF)

    // 兼容既有视图调用名（统一映射到高对比度系统蓝令牌，已移除拟人化颜色）
    static let brand = accentFill
    static let brandDeep = accent
    static let brandSoft = accentSoft
    static let onBrand = onAccent

    // 8pt 栅格间距令牌
    static let space1: CGFloat = 4
    static let space2: CGFloat = 8
    static let space3: CGFloat = 12
    static let space4: CGFloat = 16
    static let space5: CGFloat = 24
    static let space6: CGFloat = 32

    static let radius: CGFloat = 12
    static let radiusSmall: CGFloat = 8
}

// MARK: - 卡片容器

struct CardModifier: ViewModifier {
    var padding: CGFloat = 14
    var fill: Color = Theme.card

    func body(content: Content) -> some View {
        content
            .padding(padding)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(
                RoundedRectangle(cornerRadius: Theme.radius, style: .continuous)
                    .fill(fill)
            )
            .overlay(
                RoundedRectangle(cornerRadius: Theme.radius, style: .continuous)
                    .stroke(Theme.line, lineWidth: 1)
            )
    }
}

extension View {
    func card(padding: CGFloat = 14, fill: Color = Theme.card) -> some View {
        modifier(CardModifier(padding: padding, fill: fill))
    }
}
