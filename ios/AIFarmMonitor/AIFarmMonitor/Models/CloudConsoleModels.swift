// AI Farm Monitor · 云端遥控台数据模型（与 src/server HTTP API 对应）
import Foundation

struct ErrorBody: Decodable {
    let error: String?
}

// MARK: - 健康检查

struct CloudQueueCounts: Codable, Equatable {
    let total: Int?
    let pending: Int?
    let claimed: Int?
    let running: Int?
    let doneUnverified: Int?
    let verified: Int?
    let done: Int?
    let failed: Int?
    let cancelled: Int?

    enum CodingKeys: String, CodingKey {
        case total, pending, claimed, running
        case doneUnverified = "done_unverified"
        case verified, done, failed, cancelled
    }
}

struct CloudHealthResponse: Codable, Equatable {
    let ok: Bool?
    let status: String?
    let uptimeSec: Int?
    let now: Double?
    let memberId: String?
    let accessRole: String?
    let workspace: String?
    let dispatchMode: String?
    let openAlerts: Int?
    let queue: CloudQueueCounts?
}

// MARK: - 路由 / 工单 / Watchdog 标记

struct CloudTicketInfo: Codable, Equatable {
    let id: String?
    let executorId: String?
    let workdirKey: String?
    let createdAt: Double?
}

struct CloudRoutingInfo: Codable, Equatable {
    let mode: String?
    let status: String?
    let actionable: Bool?
    let allowlisted: Bool?
    let wouldDispatch: Bool?
    let dispatchEligible: Bool?
    let targetExecutor: String?
    let priority: Int?
    let reason: String?
    let approvedBy: String?
    let approvedAt: Double?
    let ticket: CloudTicketInfo?
}

struct CloudWatchdogFlag: Codable, Equatable {
    let kind: String?
    let alertId: String?
    let message: String?
    let flaggedAt: Double?
    let autoRerunBlocked: Bool?
}

// MARK: - 任务

struct CloudTaskItem: Codable, Identifiable, Equatable {
    let id: String
    let title: String?
    let description: String?
    let workspace: String?
    let status: String?
    let priority: Int?
    let tier: String?
    let modelTier: String?
    let createdBy: String?
    let owner: String?
    let workerId: String?
    let attempts: Int?
    let createdAt: Double?
    let updatedAt: Double?
    let startedAt: Double?
    let finishedAt: Double?
    let verifiedAt: Double?
    let verifiedBy: String?
    let leaseExpiresAt: Double?
    let error: String?
    let resultText: String?
    let routing: CloudRoutingInfo?
    let ticket: CloudTicketInfo?
    let watchdogFlag: CloudWatchdogFlag?

    var isPendingApproval: Bool {
        if let rs = routing?.status, rs == "pending_approval" {
            return true
        }
        return status == "pending_approval"
    }

    var effectivePriority: Int {
        if let p = priority { return p }
        return routing?.priority ?? 3
    }

    enum CodingKeys: String, CodingKey {
        case id, title, description, workspace, status, priority, tier, modelTier
        case createdBy, owner, workerId, attempts
        case createdAt, updatedAt, startedAt, finishedAt, verifiedAt, verifiedBy, leaseExpiresAt
        case error, result, payload, routing, ticket, watchdogFlag
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        title = try? c.decodeIfPresent(String.self, forKey: .title)
        workspace = try? c.decodeIfPresent(String.self, forKey: .workspace)
        status = try? c.decodeIfPresent(String.self, forKey: .status)
        priority = try? c.decodeIfPresent(Int.self, forKey: .priority)
        tier = try? c.decodeIfPresent(String.self, forKey: .tier)
        modelTier = try? c.decodeIfPresent(String.self, forKey: .modelTier)
        createdBy = try? c.decodeIfPresent(String.self, forKey: .createdBy)
        owner = try? c.decodeIfPresent(String.self, forKey: .owner)
        workerId = try? c.decodeIfPresent(String.self, forKey: .workerId)
        attempts = try? c.decodeIfPresent(Int.self, forKey: .attempts)
        createdAt = try? c.decodeIfPresent(Double.self, forKey: .createdAt)
        updatedAt = try? c.decodeIfPresent(Double.self, forKey: .updatedAt)
        startedAt = try? c.decodeIfPresent(Double.self, forKey: .startedAt)
        finishedAt = try? c.decodeIfPresent(Double.self, forKey: .finishedAt)
        verifiedAt = try? c.decodeIfPresent(Double.self, forKey: .verifiedAt)
        verifiedBy = try? c.decodeIfPresent(String.self, forKey: .verifiedBy)
        leaseExpiresAt = try? c.decodeIfPresent(Double.self, forKey: .leaseExpiresAt)
        error = try? c.decodeIfPresent(String.self, forKey: .error)
        routing = try? c.decodeIfPresent(CloudRoutingInfo.self, forKey: .routing)
        ticket = try? c.decodeIfPresent(CloudTicketInfo.self, forKey: .ticket)
        watchdogFlag = try? c.decodeIfPresent(CloudWatchdogFlag.self, forKey: .watchdogFlag)

        var decodedDesc = try? c.decodeIfPresent(String.self, forKey: .description)
        if decodedDesc == nil, let payloadDict = try? c.decodeIfPresent([String: CloudJSONValue].self, forKey: .payload) {
            decodedDesc = payloadDict["description"]?.stringRepresentation
        }
        description = decodedDesc

        if let strResult = try? c.decodeIfPresent(String.self, forKey: .result) {
            resultText = strResult
        } else if let anyResult = try? c.decodeIfPresent(CloudJSONValue.self, forKey: .result) {
            resultText = anyResult.stringRepresentation
        } else {
            resultText = nil
        }
    }

    func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(id, forKey: .id)
        try c.encodeIfPresent(title, forKey: .title)
        try c.encodeIfPresent(description, forKey: .description)
        try c.encodeIfPresent(workspace, forKey: .workspace)
        try c.encodeIfPresent(status, forKey: .status)
        try c.encodeIfPresent(priority, forKey: .priority)
        try c.encodeIfPresent(tier, forKey: .tier)
        try c.encodeIfPresent(modelTier, forKey: .modelTier)
        try c.encodeIfPresent(createdBy, forKey: .createdBy)
        try c.encodeIfPresent(owner, forKey: .owner)
        try c.encodeIfPresent(workerId, forKey: .workerId)
        try c.encodeIfPresent(attempts, forKey: .attempts)
        try c.encodeIfPresent(createdAt, forKey: .createdAt)
        try c.encodeIfPresent(updatedAt, forKey: .updatedAt)
        try c.encodeIfPresent(startedAt, forKey: .startedAt)
        try c.encodeIfPresent(finishedAt, forKey: .finishedAt)
        try c.encodeIfPresent(verifiedAt, forKey: .verifiedAt)
        try c.encodeIfPresent(verifiedBy, forKey: .verifiedBy)
        try c.encodeIfPresent(leaseExpiresAt, forKey: .leaseExpiresAt)
        try c.encodeIfPresent(error, forKey: .error)
        try c.encodeIfPresent(resultText, forKey: .result)
        try c.encodeIfPresent(routing, forKey: .routing)
        try c.encodeIfPresent(ticket, forKey: .ticket)
        try c.encodeIfPresent(watchdogFlag, forKey: .watchdogFlag)
    }
}

/// 轻量 JSON 值容器，用于把任意 JSON object/array 安全转为展示字符串
enum CloudJSONValue: Codable, Equatable {
    case string(String)
    case number(Double)
    case bool(Bool)
    case object([String: CloudJSONValue])
    case array([CloudJSONValue])
    case null

    init(from decoder: Decoder) throws {
        let c = try decoder.singleValueContainer()
        if c.decodeNil() {
            self = .null
        } else if let b = try? c.decode(Bool.self) {
            self = .bool(b)
        } else if let n = try? c.decode(Double.self) {
            self = .number(n)
        } else if let s = try? c.decode(String.self) {
            self = .string(s)
        } else if let a = try? c.decode([CloudJSONValue].self) {
            self = .array(a)
        } else if let o = try? c.decode([String: CloudJSONValue].self) {
            self = .object(o)
        } else {
            self = .null
        }
    }

    func encode(to encoder: Encoder) throws {
        var c = encoder.singleValueContainer()
        switch self {
        case .string(let s): try c.encode(s)
        case .number(let n): try c.encode(n)
        case .bool(let b): try c.encode(b)
        case .array(let a): try c.encode(a)
        case .object(let o): try c.encode(o)
        case .null: try c.encodeNil()
        }
    }

    var stringRepresentation: String {
        switch self {
        case .string(let s): return s
        case .number(let n): return n.rounded() == n ? String(Int(n)) : String(n)
        case .bool(let b): return b ? "true" : "false"
        case .null: return ""
        case .array, .object:
            guard let data = try? JSONEncoder().encode(self),
                  let obj = try? JSONSerialization.jsonObject(with: data),
                  let pretty = try? JSONSerialization.data(withJSONObject: obj, options: [.prettyPrinted, .sortedKeys]),
                  let str = String(data: pretty, encoding: .utf8) else {
                return ""
            }
            return str
        }
    }
}

struct CloudTasksResponse: Codable {
    let ok: Bool?
    let tasks: [CloudTaskItem]
    let total: Int?
    let limit: Int?
    let offset: Int?
    let hasMore: Bool?
    let counts: CloudQueueCounts?
}

struct CloudTaskDetailResponse: Codable {
    let ok: Bool?
    let task: CloudTaskItem
}

struct CloudCreateTaskPayload: Codable {
    let description: String
}

struct CloudCreateTaskRequest: Codable {
    let title: String
    let workspace: String
    let priority: Int
    let payload: CloudCreateTaskPayload
}

// MARK: - Watchdog 告警

struct CloudAlertItem: Codable, Identifiable, Equatable {
    let id: String
    let taskId: String?
    let workspace: String?
    let kind: String?
    let severity: String?
    let status: String?
    let message: String?
    let autoRerunBlocked: Bool?
    let sideEffectTask: Bool?
    let createdAt: Double?
    let acknowledgedAt: Double?
    let acknowledgedBy: String?
    let note: String?
}

struct CloudAlertsResponse: Codable {
    let ok: Bool?
    let alerts: [CloudAlertItem]
    let openCount: Int?
}

struct CloudAlertAckResponse: Codable {
    let ok: Bool?
    let alert: CloudAlertItem?
}

struct CloudActionResponse: Codable {
    let ok: Bool?
    let task: CloudTaskItem?
    let error: String?
}

// MARK: - 执行器 / Agent 状态摘要

struct CloudExecutorSummary: Identifiable, Equatable {
    let id: String
    let name: String
    let source: String
    let stateLabel: String
    let isOnline: Bool
    let isBusy: Bool
    let currentTaskId: String?
    let currentTaskTitle: String?
    let workspace: String?
}
