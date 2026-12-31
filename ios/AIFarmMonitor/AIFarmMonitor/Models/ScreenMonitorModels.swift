// AI Farm Monitor · 云端画面监测数据模型（与 src/server /api/screenshots 接口对应）
import Foundation

struct CloudScreenEntry: Codable, Identifiable, Equatable {
    let id: String
    let executorId: String?
    let workspace: String?
    let sha256: String?
    let sizeBytes: Int?
    let taskId: String?
    let captureTarget: String?
    let capturedAt: Double?
    let uploadedAt: Double?

    static let recentOnlineWindowMs: Double = 180_000

    func isRecent(nowMs: Double, maxAgeMs: Double = CloudScreenEntry.recentOnlineWindowMs) -> Bool {
        guard let ts = uploadedAt ?? capturedAt else { return false }
        let age = nowMs - ts
        return age >= -60_000 && age <= maxAgeMs
    }

    var shortHash: String {
        guard let h = sha256, !h.isEmpty else { return "—" }
        return String(h.prefix(12))
    }

    var sizeLabel: String {
        guard let b = sizeBytes, b > 0 else { return "—" }
        return "\(max(1, Int((Double(b) / 1024.0).rounded()))) KB"
    }
}

struct CloudScreenExecutor: Codable, Identifiable, Equatable {
    let executorId: String
    let workspace: String?
    let consecutiveSameHash: Int?
    let count: Int?
    let latest: CloudScreenEntry?
    let history: [CloudScreenEntry]?

    var id: String {
        return executorId
    }

    var safeHistory: [CloudScreenEntry] {
        return history ?? []
    }
}

struct CloudScreensListResponse: Codable {
    let ok: Bool?
    let ocrMode: String?
    let ocrAvailable: Bool?
    let maxPerExecutor: Int?
    let executors: [CloudScreenExecutor]?
}
