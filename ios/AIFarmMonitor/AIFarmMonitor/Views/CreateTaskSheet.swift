// AI Farm Monitor · 手机端派发云端任务表单
import SwiftUI

struct CreateTaskSheet: View {
    @EnvironmentObject var store: FarmStore
    @Environment(\.dismiss) private var dismiss

    @State private var title: String = ""
    @State private var descriptionText: String = ""
    @State private var workspace: String = "engineering"
    @State private var priority: Int = 3
    @State private var submitting: Bool = false
    @State private var errorText: String?

    private let workspaces = ["engineering", "accounting", "shared"]

    var body: some View {
        NavigationStack {
            ZStack {
                Theme.bg.ignoresSafeArea()
                ScrollView {
                    VStack(alignment: .leading, spacing: 14) {
                        VStack(alignment: .leading, spacing: 10) {
                            SectionHeader(title: "任务内容", subtitle: "通过 HTTPS Bearer API 提交至云端队列")
                            VStack(alignment: .leading, spacing: 5) {
                                Text("标题")
                                    .font(.system(size: 12, weight: .medium))
                                    .foregroundStyle(Theme.subtext)
                                TextField("例如：整理本周构建检查摘要", text: $title)
                                    .font(.system(size: 14.5))
                                    .padding(10)
                                    .background(RoundedRectangle(cornerRadius: 10, style: .continuous).fill(Theme.cardSoft))
                                    .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous).stroke(Theme.line, lineWidth: 1))
                            }
                            VStack(alignment: .leading, spacing: 5) {
                                Text("描述")
                                    .font(.system(size: 12, weight: .medium))
                                    .foregroundStyle(Theme.subtext)
                                TextEditor(text: $descriptionText)
                                    .font(.system(size: 14))
                                    .frame(minHeight: 110)
                                    .padding(6)
                                    .background(RoundedRectangle(cornerRadius: 10, style: .continuous).fill(Theme.cardSoft))
                                    .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous).stroke(Theme.line, lineWidth: 1))
                            }
                        }
                        .card()

                        VStack(alignment: .leading, spacing: 10) {
                            SectionHeader(title: "工作区与优先级", subtitle: "服务端会按令牌权限强制校验工作区")
                            Picker("工作区", selection: $workspace) {
                                ForEach(workspaces, id: \.self) { ws in
                                    Text(ws).tag(ws)
                                }
                            }
                            .pickerStyle(.segmented)

                            Stepper(value: $priority, in: 1...5) {
                                HStack {
                                    Text("优先级")
                                        .font(.system(size: 14, weight: .medium))
                                        .foregroundStyle(Theme.text)
                                    Spacer()
                                    Pill(text: "P\(priority)", color: priority >= 4 ? Theme.warn : Theme.info)
                                }
                            }
                        }
                        .card()

                        if let err = errorText, !err.isEmpty {
                            ErrorBanner(text: err)
                        }

                        Button {
                            submit()
                        } label: {
                            HStack(spacing: 6) {
                                if submitting {
                                    ProgressView().tint(Theme.onAccent).scaleEffect(0.85)
                                } else {
                                    Image(systemName: "paperplane.fill")
                                }
                                Text(submitting ? "正在提交…" : "提交任务")
                                    .fontWeight(.bold)
                            }
                            .font(.system(size: 15))
                            .foregroundStyle(Theme.onAccent)
                            .frame(maxWidth: .infinity)
                            .padding(.vertical, 13)
                            .background(RoundedRectangle(cornerRadius: 13, style: .continuous).fill(Theme.accentFill))
                        }
                        .disabled(submitting)
                    }
                    .padding(.horizontal, 16)
                    .padding(.top, 12)
                    .padding(.bottom, 28)
                }
            }
            .navigationTitle("派发云端任务")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .navigationBarLeading) {
                    Button("取消") { dismiss() }
                }
            }
            .onAppear {
                if workspaces.contains(store.cloudDefaultWorkspace) {
                    workspace = store.cloudDefaultWorkspace
                }
            }
        }
    }

    private func submit() {
        errorText = nil
        submitting = true
        Task { @MainActor in
            let err = await store.createCloudTask(
                title: title,
                description: descriptionText,
                workspace: workspace,
                priority: priority
            )
            submitting = false
            if let err = err {
                errorText = err
            } else {
                dismiss()
            }
        }
    }
}
