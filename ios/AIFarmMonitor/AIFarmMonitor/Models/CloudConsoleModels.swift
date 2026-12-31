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
    let ticketId: String?
    let taskId: String?
    let sessionId: String?
    let workdirKey: String?
    let targetExecutor: String?
    let workspace: String?
    let priority: Int?
    let tier: String?
    let hasPrompt: Bool?
    let promptChars: Int?
    let createdAt: Double?
    // 向后兼容旧字段名（仅当对应新字段在 JSON 中不存在时才回退）
    let id: String?
    let executorId: String?

    private let hasTicketIdKey: Bool
    private let hasTargetExecutorKey: Bool

    var effectiveTicketId: String? {
        if hasTicketIdKey {
            if let tid = ticketId, !tid.isEmpty { return tid }
            return nil
        }
        if let legacy = id, !legacy.isEmpty { return legacy }
        return nil
    }

    var effectiveExecutorId: String? {
        if hasTargetExecutorKey {
            if let target = targetExecutor, !target.isEmpty { return target }
            return nil
        }
        if let legacy = executorId, !legacy.isEmpty { return legacy }
        return nil
    }

    enum CodingKeys: String, CodingKey {
        case ticketId, taskId, sessionId, workdirKey, targetExecutor
        case workspace, priority, tier, hasPrompt, promptChars, createdAt
        case id, executorId
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        hasTicketIdKey = c.contains(.ticketId)
        hasTargetExecutorKey = c.contains(.targetExecutor)
        ticketId = try c.decodeIfPresent(String.self, forKey: .ticketId)
        taskId = try c.decodeIfPresent(String.self, forKey: .taskId)
        sessionId = try c.decodeIfPresent(String.self, forKey: .sessionId)
        workdirKey = try c.decodeIfPresent(String.self, forKey: .workdirKey)
        targetExecutor = try c.decodeIfPresent(String.self, forKey: .targetExecutor)
        workspace = try c.decodeIfPresent(String.self, forKey: .workspace)
        priority = try c.decodeIfPresent(Int.self, forKey: .priority)
        tier = try c.decodeIfPresent(String.self, forKey: .tier)
        hasPrompt = try c.decodeIfPresent(Bool.self, forKey: .hasPrompt)
        promptChars = try c.decodeIfPresent(Int.self, forKey: .promptChars)
        createdAt = try c.decodeIfPresent(Double.self, forKey: .createdAt)
        id = try c.decodeIfPresent(String.self, forKey: .id)
        executorId = try c.decodeIfPresent(String.self, forKey: .executorId)
    }

    func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        if hasTicketIdKey {
            try c.encode(ticketId, forKey: .ticketId)
        }
        try c.encodeIfPresent(taskId, forKey: .taskId)
        try c.encodeIfPresent(sessionId, forKey: .sessionId)
        try c.encodeIfPresent(workdirKey, forKey: .workdirKey)
        if hasTargetExecutorKey {
            try c.encode(targetExecutor, forKey: .targetExecutor)
        }
        try c.encodeIfPresent(workspace, forKey: .workspace)
        try c.encodeIfPresent(priority, forKey: .priority)
        try c.encodeIfPresent(tier, forKey: .tier)
        try c.encodeIfPresent(hasPrompt, forKey: .hasPrompt)
        try c.encodeIfPresent(promptChars, forKey: .promptChars)
        try c.encodeIfPresent(createdAt, forKey: .createdAt)
        try c.encodeIfPresent(id, forKey: .id)
        try c.encodeIfPresent(executorId, forKey: .executorId)
    }
}

struct CloudRoutingInfo: Codable, Equatable {
    let mode: String?
    let status: String?
    let actionable: Bool?
    let actionableReason: String?
    let allowlisted: Bool?
    let wouldDispatch: Bool?
    let dispatchEligible: Bool?
    let targetExecutor: String?
    let requestedPriority: Int?
    let priority: Int?
    let blockReason: String?
    // 向后兼容旧字段名（仅当 blockReason 在 JSON 中不存在时才回退）
    let reason: String?
    let approvedBy: String?
    let approvedAt: Double?
    let releasedBy: String?
    let releasedAt: Double?
    let decidedAt: Double?
    let plannedTicket: CloudTicketInfo?
    let ticket: CloudTicketInfo?

    private let hasBlockReasonKey: Bool

    var effectiveBlockReason: String? {
        if hasBlockReasonKey {
            if let br = blockReason, !br.isEmpty { return br }
            return nil
        }
        if let legacy = reason, !legacy.isEmpty { return legacy }
        return nil
    }

    enum CodingKeys: String, CodingKey {
        case mode, status, actionable, actionableReason, allowlisted
        case wouldDispatch, dispatchEligible, targetExecutor
        case requestedPriority, priority, blockReason, reason
        case approvedBy, approvedAt, releasedBy, releasedAt, decidedAt
        case plannedTicket, ticket
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        hasBlockReasonKey = c.contains(.blockReason)
        mode = try c.decodeIfPresent(String.self, forKey: .mode)
        status = try c.decodeIfPresent(String.self, forKey: .status)
        actionable = try c.decodeIfPresent(Bool.self, forKey: .actionable)
        actionableReason = try c.decodeIfPresent(String.self, forKey: .actionableReason)
        allowlisted = try c.decodeIfPresent(Bool.self, forKey: .allowlisted)
        wouldDispatch = try c.decodeIfPresent(Bool.self, forKey: .wouldDispatch)
        dispatchEligible = try c.decodeIfPresent(Bool.self, forKey: .dispatchEligible)
        targetExecutor = try c.decodeIfPresent(String.self, forKey: .targetExecutor)
        requestedPriority = try c.decodeIfPresent(Int.self, forKey: .requestedPriority)
        priority = try c.decodeIfPresent(Int.self, forKey: .priority)
        blockReason = try c.decodeIfPresent(String.self, forKey: .blockReason)
        reason = try c.decodeIfPresent(String.self, forKey: .reason)
        approvedBy = try c.decodeIfPresent(String.self, forKey: .approvedBy)
        approvedAt = try c.decodeIfPresent(Double.self, forKey: .approvedAt)
        releasedBy = try c.decodeIfPresent(String.self, forKey: .releasedBy)
        releasedAt = try c.decodeIfPresent(Double.self, forKey: .releasedAt)
        decidedAt = try c.decodeIfPresent(Double.self, forKey: .decidedAt)
        plannedTicket = try c.decodeIfPresent(CloudTicketInfo.self, forKey: .plannedTicket)
        ticket = try c.decodeIfPresent(CloudTicketInfo.self, forKey: .ticket)
    }

    func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encodeIfPresent(mode, forKey: .mode)
        try c.encodeIfPresent(status, forKey: .status)
        try c.encodeIfPresent(actionable, forKey: .actionable)
        try c.encodeIfPresent(actionableReason, forKey: .actionableReason)
        try c.encodeIfPresent(allowlisted, forKey: .allowlisted)
        try c.encodeIfPresent(wouldDispatch, forKey: .wouldDispatch)
        try c.encodeIfPresent(dispatchEligible, forKey: .dispatchEligible)
        try c.encodeIfPresent(targetExecutor, forKey: .targetExecutor)
        try c.encodeIfPresent(requestedPriority, forKey: .requestedPriority)
        try c.encodeIfPresent(priority, forKey: .priority)
        if hasBlockReasonKey {
            try c.encode(blockReason, forKey: .blockReason)
        }
        try c.encodeIfPresent(reason, forKey: .reason)
        try c.encodeIfPresent(approvedBy, forKey: .approvedBy)
        try c.encodeIfPresent(approvedAt, forKey: .approvedAt)
        try c.encodeIfPresent(releasedBy, forKey: .releasedBy)
        try c.encodeIfPresent(releasedAt, forKey: .releasedAt)
        try c.encodeIfPresent(decidedAt, forKey: .decidedAt)
        try c.encodeIfPresent(plannedTicket, forKey: .plannedTicket)
        try c.encodeIfPresent(ticket, forKey: .ticket)
    }
}

struct CloudWatchdogFlag: Codable, Equatable {
    let kind: String?
    let flaggedAt: Double?
    let reason: String?
    let requiresHumanAction: Bool?
    // 向后兼容旧字段名（reason 存在时不再回退 message；autoRerunBlocked 不再推导 requiresHumanAction）
    let alertId: String?
    let message: String?
    let autoRerunBlocked: Bool?

    private let hasReasonKey: Bool

    var effectiveReason: String? {
        if hasReasonKey {
            if let r = reason, !r.isEmpty { return r }
            return nil
        }
        if let m = message, !m.isEmpty { return m }
        return nil
    }

    enum CodingKeys: String, CodingKey {
        case kind, flaggedAt, reason, requiresHumanAction
        case alertId, message, autoRerunBlocked
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        hasReasonKey = c.contains(.reason)
        kind = try c.decodeIfPresent(String.self, forKey: .kind)
        flaggedAt = try c.decodeIfPresent(Double.self, forKey: .flaggedAt)
        reason = try c.decodeIfPresent(String.self, forKey: .reason)
        requiresHumanAction = try c.decodeIfPresent(Bool.self, forKey: .requiresHumanAction)
        alertId = try c.decodeIfPresent(String.self, forKey: .alertId)
        message = try c.decodeIfPresent(String.self, forKey: .message)
        autoRerunBlocked = try c.decodeIfPresent(Bool.self, forKey: .autoRerunBlocked)
    }

    func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encodeIfPresent(kind, forKey: .kind)
        try c.encodeIfPresent(flaggedAt, forKey: .flaggedAt)
        if hasReasonKey {
            try c.encode(reason, forKey: .reason)
        }
        try c.encodeIfPresent(requiresHumanAction, forKey: .requiresHumanAction)
        try c.encodeIfPresent(alertId, forKey: .alertId)
        try c.encodeIfPresent(message, forKey: .message)
        try c.encodeIfPresent(autoRerunBlocked, forKey: .autoRerunBlocked)
    }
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

    var effectiveTicketId: String? {
        if let t = ticket { return t.effectiveTicketId }
        if let rt = routing?.ticket { return rt.effectiveTicketId }
        return routing?.plannedTicket?.effectiveTicketId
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
    let workerId: String?
    let ticketId: String?
    let kind: String?
    let severity: String?
    let status: String?
    let reason: String?
    let message: String?
    let autoRerunBlocked: Bool?
    let sideEffectTask: Bool?
    let requiresHumanAction: Bool?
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

enum CloudReviewVerdict: String {
    case approve
    case reject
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
