// AI Farm Monitor · 任务监控（列表 + 详情）
import SwiftUI

private let taskFilters: [(String, String)] = [
    ("", "全部"), ("运行中", "执行中"), ("等待交接", "排队中"), ("等待人工确认", "待确认"),
    ("空闲", "等待执行"), ("已完成", "已完成"), ("失败", "失败"), ("已取消", "已取消")
]

struct TasksView: View {
    @EnvironmentObject var store: FarmStore
    @State private var statusFilter: String = ""
    @State private var agentFilter: String = ""
    @State private var keyword: String = ""
    @State private var sort: String = "updatedAt"

    private var list: [FarmTask] {
        var arr = store.tasks(status: statusFilter, agent: agentFilter, keyword: keyword)
        switch sort {
        case "startedAt":
            arr.sort { ($0.startedAt ?? 0, $0.id) > ($1.startedAt ?? 0, $1.id) }
        case "finishedAt":
            arr.sort { ($0.finishedAt ?? 0, $0.id) > ($1.finishedAt ?? 0, $1.id) }
        case "id":
            arr.sort { $0.id < $1.id }
        default:
            arr.sort { ($0.updatedAt ?? 0, $0.id) > ($1.updatedAt ?? 0, $1.id) }
        }
        return arr
    }

    var body: some View {
        ZStack {
            Theme.bg.ignoresSafeArea()
            ScrollView {
                VStack(spacing: 12) {
                    if let b = store.banner, !b.isEmpty {
                        ErrorBanner(text: b, onRetry: { store.reconnectNow() }, onDismiss: { store.dismissBanner() })
                    }
                    countsCard
                    filterBar
                    HStack(spacing: 8) {
                        Menu {
                            Button("全部成员") { agentFilter = "" }
                            ForEach(store.sortedAgents) { a in
                                Button(a.name) { agentFilter = a.name }
                            }
                        } label: {
                            HStack(spacing: 4) {
                                Image(systemName: "line.3.horizontal.decrease.circle")
                                Text(agentFilter.isEmpty ? "全部成员" : agentFilter)
                                    .lineLimit(1)
                                Image(systemName: "chevron.down").font(.system(size: 9, weight: .bold))
                            }
                            .font(.system(size: 12.5, weight: .semibold))
                            .foregroundStyle(agentFilter.isEmpty ? Theme.subtext : Theme.info)
                            .padding(.horizontal, 10)
                            .padding(.vertical, 7)
                            .background(Capsule().fill(Theme.card))
                            .overlay(Capsule().stroke(Theme.line, lineWidth: 1))
                        }
                        Menu {
                            Button("按更新时间") { sort = "updatedAt" }
                            Button("按开始时间") { sort = "startedAt" }
                            Button("按完成时间") { sort = "finishedAt" }
                            Button("按任务编号") { sort = "id" }
                        } label: {
                            HStack(spacing: 4) {
                                Image(systemName: "arrow.up.arrow.down")
                                Text(sortLabel)
                                Image(systemName: "chevron.down").font(.system(size: 9, weight: .bold))
                            }
                            .font(.system(size: 12.5, weight: .semibold))
                            .foregroundStyle(Theme.subtext)
                            .padding(.horizontal, 10)
                            .padding(.vertical, 7)
                            .background(Capsule().fill(Theme.card))
                            .overlay(Capsule().stroke(Theme.line, lineWidth: 1))
                        }
                        Spacer(minLength: 0)
                        Text("\(list.count) 个")
                            .font(.system(size: 12, weight: .medium))
                            .foregroundStyle(Theme.faint)
                    }
                    if store.tasksTruncated {
                        NoticeRow(icon: "info.circle.fill", color: Theme.muted, title: "任务较多",
                                  detail: "实时快照最多同步 500 个最近更新的任务，当前列表为其中一部分。完整分页可通过只读接口 /api/monitor/tasks 获取。")
                    }
                    if list.isEmpty {
                        EmptyStateView(asset: "StatusIdle", title: "没有符合条件的任务", message: store.tasks.isEmpty ? "尚未同步到任务数据，下拉刷新或检查连接" : "换个筛选条件再试")
                    } else {
                        ForEach(list) { t in
                            NavigationLink {
                                TaskDetailView(taskId: t.id, projectId: t.projectId)
                            } label: {
                                TaskRow(task: t)
                            }
                            .buttonStyle(.plain)
                        }
                    }
                }
                .padding(.horizontal, 16)
                .padding(.top, 8)
                .padding(.bottom, 24)
            }
            .refreshable {
                store.refreshAll()
                try? await Task.sleep(nanoseconds: 800_000_000)
            }
        }
        .navigationTitle("任务监控")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .navigationBarTrailing) {
                ConnectionPill(state: store.wsState)
            }
        }
        .searchable(text: $keyword, placement: .navigationBarDrawer(displayMode: .automatic), prompt: "搜索任务编号 / 名称 / 设备 / 成员")
    }

    private var sortLabel: String {
        switch sort {
        case "startedAt": return "按开始时间"
        case "finishedAt": return "按完成时间"
        case "id": return "按任务编号"
        default: return "按更新时间"
        }
    }

    private var countsCard: some View {
        let c = store.taskCounts ?? store.overview?.tasks ?? TaskCounts(total: 0, executing: 0, queued: 0, pendingReview: 0, todayCompleted: 0, failed: 0, idle: 0)
        return VStack(spacing: 10) {
            HStack(spacing: 0) {
                miniStat("等待执行", "\(c.idle ?? 0)", Theme.muted)
                Divider().frame(height: 30).background(Theme.line)
                miniStat("排队中", "\(c.queued)", Theme.purple)
                Divider().frame(height: 30).background(Theme.line)
                miniStat("执行中", "\(c.executing)", Theme.info)
                Divider().frame(height: 30).background(Theme.line)
                miniStat("待确认", "\(c.pendingReview)", Theme.warn)
            }
            Divider().background(Theme.line)
            HStack(spacing: 0) {
                miniStat("今日完成", "\(c.todayCompleted)", Theme.ok)
                Divider().frame(height: 30).background(Theme.line)
                miniStat("失败", "\(c.failed)", c.failed > 0 ? Theme.bad : Theme.muted)
                Divider().frame(height: 30).background(Theme.line)
                miniStat("任务总数", "\(c.total)", Theme.text)
            }
        }
        .card(padding: 12)
    }

    private func miniStat(_ title: String, _ value: String, _ color: Color) -> some View {
        VStack(spacing: 3) {
            Text(value)
                .font(.system(size: 19, weight: .heavy, design: .rounded))
                .foregroundStyle(color)
            Text(title)
                .font(.system(size: 10.5, weight: .medium))
                .foregroundStyle(Theme.subtext)
                .lineLimit(1)
                .minimumScaleFactor(0.7)
        }
        .frame(maxWidth: .infinity)
    }

    private var filterBar: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) {
                ForEach(taskFilters, id: \.0) { item in
                    Button {
                        statusFilter = item.0
                    } label: {
                        Text(item.1)
                            .font(.system(size: 13, weight: statusFilter == item.0 ? .bold : .medium))
                            .foregroundStyle(statusFilter == item.0 ? Theme.onBrand : Theme.subtext)
                            .padding(.horizontal, 13)
                            .padding(.vertical, 7)
                            .background(Capsule().fill(statusFilter == item.0 ? Theme.brand : Theme.card))
                            .overlay(Capsule().stroke(statusFilter == item.0 ? Color.clear : Theme.line, lineWidth: 1))
                    }
                    .buttonStyle(.plain)
                }
            }
            .padding(.vertical, 1)
        }
    }
}

// MARK: - 任务行卡片

struct TaskRow: View {
    let task: FarmTask

    var body: some View {
        let color = StatusStyle.taskColor(task.status)
        return VStack(alignment: .leading, spacing: 9) {
            HStack(alignment: .top, spacing: 8) {
                Text(task.id)
                    .font(.system(size: 12.5, weight: .bold, design: .monospaced))
                    .foregroundStyle(Theme.info)
                    .padding(.horizontal, 6)
                    .padding(.vertical, 3)
                    .background(RoundedRectangle(cornerRadius: 6, style: .continuous).fill(Theme.info.opacity(0.10)))
                Text(task.title ?? "未命名任务")
                    .font(.system(size: 15, weight: .semibold))
                    .foregroundStyle(Theme.text)
                    .lineLimit(2)
                    .multilineTextAlignment(.leading)
                Spacer(minLength: 0)
                StatusPill(text: task.status, color: color, icon: StatusStyle.taskIcon(task.status))
            }

            HStack(spacing: 8) {
                if let owner = task.owner, !owner.isEmpty {
                    HStack(spacing: 5) {
                        AvatarView(name: owner, avatar: nil, state: nil, size: 20, showDot: false)
                        Text(owner)
                            .font(.system(size: 12, weight: .medium))
                            .foregroundStyle(Theme.text)
                    }
                }
                if let dev = task.device, !dev.isEmpty {
                    Label(dev, systemImage: "iphone")
                        .font(.system(size: 11.5))
                        .foregroundStyle(Theme.subtext)
                        .lineLimit(1)
                }
                if let pn = task.projectName, !pn.isEmpty {
                    Label(pn, systemImage: "folder")
                        .font(.system(size: 11.5))
                        .foregroundStyle(Theme.subtext)
                        .lineLimit(1)
                }
                Spacer(minLength: 0)
            }

            if let p = task.progress {
                HStack(spacing: 8) {
                    ProgressBar(percent: p.percent, color: color, height: 6)
                    Text("\(p.percent)%")
                        .font(.system(size: 11, weight: .bold, design: .monospaced))
                        .foregroundStyle(color)
                        .frame(width: 38, alignment: .trailing)
                }
            }

            HStack(spacing: 8) {
                Text("阶段：\(task.stage ?? "—")")
                    .font(.system(size: 11.5))
                    .foregroundStyle(Theme.subtext)
                    .lineLimit(1)
                Spacer(minLength: 0)
                if let rv = task.review, !rv.isEmpty {
                    Pill(text: StatusStyle.reviewLabel(rv), color: StatusStyle.reviewColor(rv))
                }
                Text("更新 \(Fmt.short(task.updatedAt ?? task.startedAt ?? task.assignedAt))")
                    .font(.system(size: 11.5))
                    .foregroundStyle(Theme.faint)
            }

            if task.status == "失败", let fr = task.failReason, !fr.isEmpty {
                HStack(alignment: .top, spacing: 6) {
                    Image(systemName: "exclamationmark.triangle.fill").font(.system(size: 11)).foregroundStyle(Theme.bad)
                    Text(fr)
                        .font(.system(size: 12))
                        .foregroundStyle(Theme.bad)
                        .lineLimit(3)
                        .multilineTextAlignment(.leading)
                }
            }
        }
        .card()
    }
}
