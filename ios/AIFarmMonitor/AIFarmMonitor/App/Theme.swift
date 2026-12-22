// AI Farm Monitor · 视觉主题
// 浅色 / 深色两套语义色，跟随系统外观自动切换；品牌色取自奶蛙（黄身、浅奶黄肚皮、绿色凸眼）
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
    // 背景与卡片
    static let bg = Color(light: 0xF2F5EF, dark: 0x0D1310)
    static let card = Color(light: 0xFFFFFF, dark: 0x17201B)
    static let cardSoft = Color(light: 0xF6F9F4, dark: 0x1D2822)
    static let cardDeep = Color(light: 0xEAF0E7, dark: 0x222E27)
    static let line = Color(light: 0xDFE7DC, dark: 0x2B382F)

    // 文字
    static let text = Color(light: 0x15201A, dark: 0xF3F7F2)
    static let subtext = Color(light: 0x56665C, dark: 0xA9B7AD)
    static let faint = Color(light: 0x85948A, dark: 0x76857B)

    // 语义色
    static let ok = Color(light: 0x1E9B55, dark: 0x42D27E)
    static let bad = Color(light: 0xCF3D30, dark: 0xFF6E5F)
    static let warn = Color(light: 0xC0760C, dark: 0xFFB340)
    static let info = Color(light: 0x2A6ED4, dark: 0x66A6FF)
    static let purple = Color(light: 0x7850C8, dark: 0xAD8FFF)
    static let muted = Color(light: 0x7C8B82, dark: 0x8D9C92)

    // 品牌（奶蛙）
    static let brand = Color(light: 0xF2C230, dark: 0xF6CD4C)
    static let brandDeep = Color(light: 0xB8860A, dark: 0xD9A61E)
    static let brandSoft = Color(light: 0xFDF3D2, dark: 0x3A3115)
    static let onBrand = Color(hex: 0x2B2208)
    static let frogYellow = Color(hex: 0xF6C93E)
    static let frogBelly = Color(hex: 0xFBEBB8)
    static let frogEye = Color(hex: 0x4FAE5A)
    static let frogPupil = Color(hex: 0x1B1B1B)

    static let radius: CGFloat = 16
    static let radiusSmall: CGFloat = 10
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
