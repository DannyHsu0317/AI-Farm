// AI Farm Monitor · 数据模型
// 与 Windows 端 /api/monitor/* 返回的 JSON 一一对应（字段均为 camelCase）
import Foundation

// MARK: - 总览

struct FarmStatus: Codable, Equatable {
    let code: String
    let label: String
    let reasons: [String]?
}

struct HostInfo: Codable, Equatable {
    let online: Bool
    let hostname: String?
    let platform: String?
    let tailscaleIPs: [String]?
}

struct DispatchStatus: Codable, Equatable {
    let running: Bool
    let source: String?
    let heartbeatAt: Double?
    let heartbeatAgeSec: Int?
    let heartbeatFresh: Bool?
    let pid: Int?
    let version: String?
    let note: String?
}

struct AgentCounts: Codable, Equatable {
    let total: Int
    let online: Int
    let executing: Int
    let waitingAuth: Int
    let unconnected: Int
    let error: Int
    let disabled: Int?
}

struct TaskCounts: Codable, Equatable {
    let total: Int
    let executing: Int
    let queued: Int
    let pendingReview: Int
    let todayCompleted: Int
    let failed: Int
    let idle: Int?
    let cancelled: Int?

    init(total: Int, executing: Int, queued: Int, pendingReview: Int, todayCompleted: Int, failed: Int, idle: Int? = nil, cancelled: Int? = nil) {
        self.total = total
        self.executing = executing
        self.queued = queued
        self.pendingReview = pendingReview
        self.todayCompleted = todayCompleted
        self.failed = failed
        self.idle = idle
        self.cancelled = cancelled
    }

    enum CodingKeys: String, CodingKey {
        case total, executing, running, queued, handoff, pendingReview, confirm, todayCompleted, failed, idle, cancelled
    }

    /// 兼容两种统计字段命名：
    /// - overview / snapshot 中已归一化：executing / queued / pendingReview / todayCompleted / failed / idle
    /// - /api/monitor/tasks 的 counts 直接来自 tasks.summarize：running / handoff / confirm / done / failed / total
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        total = (try? c.decode(Int.self, forKey: .total)) ?? 0
        executing = (try? c.decode(Int.self, forKey: .executing)) ?? (try? c.decode(Int.self, forKey: .running)) ?? 0
        queued = (try? c.decode(Int.self, forKey: .queued)) ?? (try? c.decode(Int.self, forKey: .handoff)) ?? 0
        pendingReview = (try? c.decode(Int.self, forKey: .pendingReview)) ?? (try? c.decode(Int.self, forKey: .confirm)) ?? 0
        todayCompleted = (try? c.decode(Int.self, forKey: .todayCompleted)) ?? 0
        failed = (try? c.decode(Int.self, forKey: .failed)) ?? 0
        idle = try? c.decodeIfPresent(Int.self, forKey: .idle)
        cancelled = try? c.decodeIfPresent(Int.self, forKey: .cancelled)
    }

    func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(total, forKey: .total)
        try c.encode(executing, forKey: .executing)
        try c.encode(queued, forKey: .queued)
        try c.encode(pendingReview, forKey: .pendingReview)
        try c.encode(todayCompleted, forKey: .todayCompleted)
        try c.encode(failed, forKey: .failed)
        try c.encodeIfPresent(idle, forKey: .idle)
        try c.encodeIfPresent(cancelled, forKey: .cancelled)
    }
}

struct AgentBrief: Codable, Identifiable, Equatable {
    let name: String
    let agentState: String
    let avatar: String?
    let currentTaskId: String?
    let lastHeartbeat: Double?
    var id: String { name }
}

struct Overview: Codable, Equatable {
    let serverTime: Double?
    let farm: FarmStatus
    let host: HostInfo
    let dispatch: DispatchStatus
    let agents: AgentCounts
    let tasks: TaskCounts
    let agentsBrief: [AgentBrief]?
    let dataUpdatedAt: Double?
    let dataAgeSec: Int?
    let stale: Bool
    let staleThresholdSec: Int?
    let modelUsage: ModelUsageSummary?
}

// MARK: - 本月模型通道用量

struct ChannelUsage: Codable, Equatable {
    let calls: Int?
    let tokens: Int?
    let failures: Int?
    let estimatedCostUsd: Double?
    let lastAt: Double?
}

struct ModelUsageSummary: Codable, Equatable {
    let month: String?
    let calls: Int?
    let totalTokens: Int?
    let estimatedCostUsd: Double?
    let byProvider: [String: ChannelUsage]?
    let byTier: [String: ChannelUsage]?
}

struct ModelUsageResponse: Codable {
    let ok: Bool?
    let serverTime: Double?
    let month: String?
    let calls: Int?
    let totalTokens: Int?
    let estimatedCostUsd: Double?
    let byProvider: [String: ChannelUsage]?
    let byTier: [String: ChannelUsage]?

    var summary: ModelUsageSummary {
        ModelUsageSummary(
            month: month,
            calls: calls,
            totalTokens: totalTokens,
            estimatedCostUsd: estimatedCostUsd,
            byProvider: byProvider,
            byTier: byTier
        )
    }
}

// MARK: - 成员

struct CurrentTask: Codable, Equatable {
    let id: String
    let projectId: String?
    let title: String?
    let status: String?
    let startedAt: Double?
    let elapsedSec: Int?
}

struct CompletedTask: Codable, Equatable {
    let id: String
    let title: String?
    let projectId: String?
    let finishedAt: Double?
}

struct AgentError: Codable, Equatable {
    let taskId: String
    let title: String?
    let projectId: String?
    let failReason: String?
    let at: Double?
}

struct UsageStatistics: Codable, Equatable {
    let total: Int?
    let completed: Int?
    let failed: Int?
    let running: Int?
    let queued: Int?
    let lastRunAt: Double?
}

/// 三维正交状态维度（schemaVersion = 3，全部字段 optional 兼容旧版服务端）
struct StatusDimension: Codable, Equatable {
    let dimension: String?
    let gate: String?
    let effectiveGate: String?
    let code: String?
    let label: String?
    let reason: String?
    let blocked: Bool?
    let blockedBy: String?
    let displayTone: String?
}

struct StatusRootCause: Codable, Equatable {
    let dimension: String?
    let gate: String?
    let code: String?
    let label: String?
    let reason: String?
}

struct StatusDimensions3D: Codable, Equatable {
    let schemaVersion: Int?
    let overallGate: String?
    let rootCause: StatusRootCause?
    let config: StatusDimension?
    let connection: StatusDimension?
    let execution: StatusDimension?
}

/// 统一 Agent Adapter 视图（/api/v1/monitor/agents/{id}，schemaVersion = 3，保留全部 v2 字段）
struct AgentAdapter: Codable, Equatable {
    let memberId: String?
    let agentId: String
    let displayName: String
    let type: String?
    let role: String?
    let description: String?
    let avatar: String?
    let enabled: Bool?
    let capabilities: [String]?
    let availableTools: [String]?
    let supportedTaskTypes: [String]?
    let notSuitableFor: [String]?
    let deliverables: [String]?
    let connectionType: String?
    let connectionStatus: String?
    let connectionSource: String?
    let connectionDetail: String?
    let webUrl: String?
    let modelStatus: String?
    let executionEnvironmentStatus: String?
    let statusDimensions: StatusDimensions3D?
    let provider: String?
    let apiUrl: String?
    let apiModel: String?
    let agentState: String?
    let currentTask: CurrentTask?
    let heartbeatAt: Double?
    let lastError: AgentError?
    let lastCompletedTask: CompletedTask?
    let usageStatistics: UsageStatistics?
    let permission: String?
    let permissionScope: [String]?
    let schemaVersion: Int?
    let generatedAt: Double?
}

struct Agent: Codable, Identifiable, Equatable {
    let agentId: String?
    let name: String
    let type: String?
    let role: String?
    let duty: String?
    let avatar: String?
    let enabled: Bool?
    let permission: String?
    let capabilities: [String]?
    let suitableFor: [String]?
    let notSuitableFor: [String]?
    let tools: [String]?
    let deliverables: [String]?

    let access: String?
    let conn: String?
    let connSource: String?
    let connDetail: String?
    let webUrl: String?

    let agentState: String?
    let taskStatus: String?
    let currentTask: CurrentTask?

    let lastHeartbeat: Double?
    let lastHeartbeatSource: String?
    let lastHeartbeatAgeSec: Int?
    let heartbeatApplicable: Bool?
    let heartbeatStale: Bool?
    let heartbeatThresholdSec: Int?

    let lastCompletedTask: CompletedTask?
    let lastError: AgentError?

    let completedCount: Int?
    let lastRunAt: Double?
    let updatedAt: Double?

    // AI Farm 2.0：三态状态与 adapter（v1 API 才有，旧端点为 nil）
    let modelStatus: String?
    let executionEnvironmentStatus: String?
    let statusDimensions: StatusDimensions3D?
    let connectionType: String?
    let provider: String?
    let permissionScope: [String]?
    let memberId: String?
    let adapter: AgentAdapter?

    var id: String { name }
    var displayState: String { agentState ?? "未连接" }
    var displayType: String { type ?? "成员" }

    enum CodingKeys: String, CodingKey {
        case agentId = "id"
        case memberId, statusDimensions
        case name, type, role, duty, avatar, enabled, permission
        case capabilities, suitableFor, notSuitableFor, tools, deliverables
        case access, conn, connSource, connDetail, webUrl
        case agentState, taskStatus, currentTask
        case lastHeartbeat, lastHeartbeatSource, lastHeartbeatAgeSec
        case heartbeatApplicable, heartbeatStale, heartbeatThresholdSec
        case lastCompletedTask, lastError, completedCount, lastRunAt, updatedAt
        case modelStatus, executionEnvironmentStatus, connectionType, provider, permissionScope, adapter
    }
}

struct AgentsResponse: Codable {
    let ok: Bool?
    let serverTime: Double?
    let items: [Agent]
    let counts: AgentCounts
}

// MARK: - 任务

struct TaskProgress: Codable, Equatable {
    let percent: Int
    let label: String?
    let basis: String?
}

struct FarmTask: Codable, Identifiable, Equatable {
    let id: String
    let projectId: String?
    let projectName: String?
    let title: String?
    let device: String?
    let owner: String?
    let status: String
    let stage: String?
    let progress: TaskProgress?
    let review: String?
    let assignedAt: Double?
    let startedAt: Double?
    let updatedAt: Double?
    let finishedAt: Double?
    let failReason: String?
    let hasOutput: Bool?
    let outputPreview: String?
    let outputTruncated: Bool?
    let elapsedSec: Int?
    // AI Farm 2.0：任务类型 / 父子任务 / 依赖
    let taskType: String?
    let parentTaskId: String?
    let dependsOn: [String]?
}

struct TasksResponse: Codable {
    let ok: Bool?
    let serverTime: Double?
    let items: [FarmTask]
    let page: Int
    let pageSize: Int
    let total: Int
    let totalPages: Int
    let counts: TaskCounts?
}

struct ProjectRef: Codable, Equatable {
    let id: String?
    let name: String?
    let root: String?
}

struct ProjectFile: Codable, Identifiable, Equatable {
    let name: String
    let rel: String
    let size: Double?
    let mtime: Double?
    let previewable: Bool?
    let matchedBy: String?
    var id: String { rel }
}

struct ResultPreview: Codable, Equatable {
    let name: String?
    let rel: String?
    let size: Double?
    let content: String?
    let truncated: Bool?
}

struct FinalResult: Codable, Equatable {
    let status: String?
    let review: String?
    let outputPath: String?
    let authRecord: String?
    let failReason: String?
    let finishedAt: Double?
    let log: String?
    let resultFiles: [ProjectFile]?
    let latestResult: ResultPreview?
}

struct HandoffEvent: Codable, Identifiable, Equatable {
    let at: Double?
    let type: String?
    let member: String?
    let content: String?
    var id: String { "\(at ?? 0)-\(type ?? "")-\(content ?? "")" }
}

struct HandoffStep: Codable, Identifiable, Equatable {
    let at: Double?
    let type: String?
    let agent: String?
    let content: String?
    var id: String { "\(at ?? 0)-\(type ?? "")-\(agent ?? "")-\(content ?? "")" }
}

struct TaskLogEvent: Codable, Identifiable, Equatable {
    let at: Double?
    let type: String?
    let level: String?
    let member: String?
    let content: String?
    var id: String { "\(at ?? 0)-\(type ?? "")-\(content ?? "")" }
}

struct TaskDetail: Codable, Equatable {
    let id: String
    let projectId: String?
    let projectName: String?
    let title: String?
    let device: String?
    let owner: String?
    let status: String
    let stage: String?
    let progress: TaskProgress?
    let review: String?
    let assignedAt: Double?
    let startedAt: Double?
    let updatedAt: Double?
    let finishedAt: Double?
    let failReason: String?
    let hasOutput: Bool?
    let outputPreview: String?
    let outputTruncated: Bool?
    let output: String?
    let log: String?
    let authRecord: String?
    let input: [String]?
    let expect: String?
    let basis: String?
    let taskType: String?
    let parentTaskId: String?
    let dependsOn: [String]?
    let project: ProjectRef?
    let finalResult: FinalResult?
    let handoffs: [HandoffEvent]?
    let handoffChain: [HandoffStep]?
    let logs: [TaskLogEvent]?
    let files: [ProjectFile]?
}

// MARK: - 日志 / 历史

struct LogEntry: Codable, Identifiable, Equatable {
    let id: String
    let ts: Double
    let iso: String?
    let level: String?
    let category: String?
    let agent: String?
    let taskId: String?
    let projectId: String?
    let message: String?
    let source: String?
}

struct LogsResponse: Codable {
    let ok: Bool?
    let serverTime: Double?
    let items: [LogEntry]
    let order: String?
    let total: Int?
    let nextSince: Double?
    let nextBefore: Double?
    let hasMore: Bool?
    let sources: [String]?
}

struct HistoryEntry: Codable, Identifiable, Equatable {
    let id: String
    let at: Double?
    let iso: String?
    let type: String?
    let content: String?
    let level: String?
    let member: String?
    let taskId: String?
    let projectId: String?
}

struct HistoryResponse: Codable {
    let ok: Bool?
    let items: [HistoryEntry]
    let page: Int
    let pageSize: Int
    let total: Int
    let totalPages: Int
    let types: [String]?
}

// MARK: - 结果

struct ResultItem: Codable, Identifiable, Equatable {
    let taskId: String
    let projectId: String?
    let projectName: String?
    let title: String?
    let owner: String?
    let status: String?
    let review: String?
    let finishedAt: Double?
    let updatedAt: Double?
    let output: String?
    let outputTruncated: Bool?
    let authRecord: String?
    let failReason: String?
    let files: [ProjectFile]?
    let resultPreview: ResultPreview?
    let readOnly: Bool?
    var id: String { taskId }
}

struct ResultCounts: Codable, Equatable {
    let done: Int
    let failed: Int
    let withOutput: Int
}

struct ResultsResponse: Codable {
    let ok: Bool?
    let items: [ResultItem]
    let page: Int
    let pageSize: Int
    let total: Int
    let totalPages: Int
    let counts: ResultCounts?
}

struct FilePreview: Codable, Equatable {
    let ok: Bool?
    let name: String?
    let rel: String?
    let size: Double?
    let mtime: Double?
    let readOnly: Bool?
    let previewable: Bool?
    let reason: String?
    let mime: String?
    let content: String?
    let truncated: Bool?
    let error: String?
}

// MARK: - 系统健康

struct TailscaleStatus: Codable, Equatable {
    let available: Bool?
    let ok: Bool?
    let backendState: String?
    let hostName: String?
    let dnsName: String?
    let ips: [String]?
    let online: Bool?
    let peersOnline: Int?
    let peersTotal: Int?
    let note: String?
}

struct NetIface: Codable, Identifiable, Equatable {
    let name: String
    let address: String
    let kind: String?
    var id: String { name + "|" + address }
}

struct NetworkInfo: Codable, Equatable {
    let interfaces: [NetIface]?
    let boundAddresses: [String]?
}

struct CpuInfo: Codable, Equatable {
    let model: String?
    let cores: Int?
    let usagePercent: Double?
    let loadavg: [Double]?
    let note: String?
}

struct MemoryInfo: Codable, Equatable {
    let totalBytes: Double?
    let freeBytes: Double?
    let usedBytes: Double?
    let usedPercent: Double?
}

struct DiskInfo: Codable, Equatable {
    let path: String?
    let totalBytes: Double?
    let freeBytes: Double?
    let usedPercent: Double?
}

struct AgentHealth: Codable, Identifiable, Equatable {
    let name: String
    let agentState: String?
    let conn: String?
    let lastHeartbeat: Double?
    let heartbeatStale: Bool?
    let currentTaskId: String?
    var id: String { name }
}

struct TlsInfo: Codable, Equatable {
    let enabled: Bool?
}

struct SystemHealth: Codable, Equatable {
    let serverTime: Double?
    let hostname: String?
    let platform: String?
    let osRelease: String?
    let arch: String?
    let hostOnline: Bool?
    let uptimeSec: Int?
    let processUptimeSec: Int?
    let dispatch: DispatchStatus?
    let tailscale: TailscaleStatus?
    let network: NetworkInfo?
    let cpu: CpuInfo?
    let memory: MemoryInfo?
    let disk: DiskInfo?
    let agents: [AgentHealth]?
    let dataUpdatedAt: Double?
    let dataAgeSec: Int?
    let stale: Bool?
    let staleThresholdSec: Int?
    let tls: TlsInfo?
    let modelUsage: ModelUsageSummary?
}

// MARK: - WebSocket 快照

struct TaskListBlock: Codable, Equatable {
    let items: [FarmTask]
    let total: Int
    let counts: TaskCounts?
    let truncated: Bool?
}

struct SnapshotData: Codable, Equatable {
    let serverTime: Double?
    let overview: Overview
    let agents: [Agent]
    let agentCounts: AgentCounts?
    let tasks: TaskListBlock
    let system: SystemHealth
}

struct HelloInfo: Codable, Equatable {
    let protocolVersion: Int?
    let serverTime: Double?
    let version: String?
    let tls: Bool?
    let hostname: String?
    let apiVersion: String?
    let schemaVersion: Int?
    let minimumClientVersion: String?
    let featureFlags: FeatureFlags?
    let heartbeatIntervalMs: Int?
    let heartbeatTimeoutMs: Int?
    let pollMs: Int?

    enum CodingKeys: String, CodingKey {
        case protocolVersion = "protocol"
        case serverTime, version, tls, hostname
        case apiVersion, schemaVersion, minimumClientVersion, featureFlags
        case heartbeatIntervalMs, heartbeatTimeoutMs, pollMs
    }
}

/// 服务端能力开关（v1 API / WS hello 下发）
struct FeatureFlags: Codable, Equatable {
    let agentsAdapter: Bool?
    let taskCancel: Bool?
    let parentTasks: Bool?
    let dependencies: Bool?
    let modelProviders: Bool?
    let filePreview: Bool?
    let logsIncrement: Bool?
}

/// /api/v1/monitor/agents/{id}/capabilities 响应
struct CapabilitiesResponse: Codable {
    let ok: Bool?
    let serverTime: Double?
    let agentId: String
    let displayName: String
    let capabilities: [String]?
    let availableTools: [String]?
    let supportedTaskTypes: [String]?
    let notSuitableFor: [String]?
    let deliverables: [String]?
    let permissionScope: [String]?
    let connectionType: String?
    let connectionStatus: String?
    let modelStatus: String?
    let executionEnvironmentStatus: String?
    let statusDimensions: StatusDimensions3D?
    let provider: String?
    let enabled: Bool?
}

// MARK: - 通用错误体

struct ErrorBody: Codable {
    let ok: Bool?
    let error: String?
}
