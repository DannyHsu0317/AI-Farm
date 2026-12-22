// AI Farm Monitor · 只读文件预览
// 只调用 GET /api/monitor/file；服务端仅允许预览项目输出 / 交接 / 待确认目录内的文本文件
import SwiftUI

struct FilePreviewView: View {
    @EnvironmentObject var store: FarmStore
    let projectId: String
    let rel: String
    let name: String

    @State private var preview: FilePreview?
    @State private var loading: Bool = false
    @State private var errorText: String?

    var body: some View {
        ZStack {
            Theme.bg.ignoresSafeArea()
            ScrollView {
                VStack(spacing: 12) {
                    if let e = errorText, !e.isEmpty {
                        ErrorBanner(text: e, onRetry: { Task { await load() } })
                    }
                    if let p = preview {
                        metaCard(p)
                        if p.previewable == false {
                            NoticeRow(icon: "eye.slash.fill", color: Theme.muted, title: "该文件不支持预览",
                                      detail: p.reason ?? "仅支持文本类文件（.md / .txt / .json / .csv 等）的只读预览，请到 Windows 端打开查看。")
                        } else if let c = p.content, !c.isEmpty {
                            VStack(alignment: .leading, spacing: 6) {
                                HStack {
                                    SectionHeader(title: "文件内容", subtitle: "只读预览 · 不会修改 Windows 上的文件")
                                    if p.truncated == true {
                                        Pill(text: "已截断", color: Theme.warn)
                                    }
                                }
                                Text(c)
                                    .font(.system(size: 12.5, design: .monospaced))
                                    .foregroundStyle(Theme.text)
                                    .textSelection(.enabled)
                                    .frame(maxWidth: .infinity, alignment: .leading)
                                    .fixedSize(horizontal: false, vertical: true)
                                    .padding(12)
                                    .background(RoundedRectangle(cornerRadius: 12, style: .continuous).fill(Theme.card))
                                    .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).stroke(Theme.line, lineWidth: 1))
                            }
                        } else {
                            EmptyStateView(asset: "StatusIdle", title: "文件内容为空", message: "该文件大小为 0 或没有可显示的文本内容。")
                        }
                    } else if loading {
                        VStack(spacing: 10) {
                            ProgressView()
                            Text("正在读取文件…")
                                .font(.system(size: 13))
                                .foregroundStyle(Theme.subtext)
                        }
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 40)
                        .card()
                    }
                }
                .padding(.horizontal, 16)
                .padding(.top, 8)
                .padding(.bottom, 24)
            }
            .refreshable { await load() }
        }
        .navigationTitle(name)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .navigationBarTrailing) {
                Pill(text: "只读", color: Theme.ok, icon: "lock.fill")
            }
        }
        .task { await load() }
    }

    @MainActor
    private func load() async {
        guard let api = store.api else {
            errorText = "尚未配置服务器"
            return
        }
        loading = true
        do {
            let p = try await api.filePreview(projectId: projectId, rel: rel)
            preview = p
            errorText = nil
        } catch {
            errorText = (error as? APIError)?.localizedDescription ?? error.localizedDescription
        }
        loading = false
    }

    private func metaCard(_ p: FilePreview) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 10) {
                ZStack {
                    RoundedRectangle(cornerRadius: 10, style: .continuous).fill(Theme.info.opacity(0.12)).frame(width: 40, height: 40)
                    Image(systemName: "doc.text.fill").foregroundStyle(Theme.info)
                }
                VStack(alignment: .leading, spacing: 2) {
                    Text(p.name ?? name)
                        .font(.system(size: 15, weight: .bold))
                        .foregroundStyle(Theme.text)
                        .lineLimit(2)
                    Text(p.rel ?? rel)
                        .font(.system(size: 11.5, design: .monospaced))
                        .foregroundStyle(Theme.faint)
                        .lineLimit(2)
                }
                Spacer(minLength: 0)
            }
            Divider().background(Theme.line)
            KeyValueRow(key: "大小", value: Fmt.bytes(p.size))
            KeyValueRow(key: "修改时间", value: Fmt.full(p.mtime))
            KeyValueRow(key: "项目", value: Fmt.orDash(projectId))
            KeyValueRow(key: "权限", value: p.readOnly == true ? "只读（服务端禁止写入 / 删除）" : "只读", valueColor: Theme.ok)
        }
        .card()
    }
}
