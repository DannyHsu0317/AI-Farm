// AI Farm Monitor · CloudConsoleModels 真实 Swift JSONDecoder 解码与边界验证夹具
// 由 ios/tools/api_contract_check.js 在具备 swiftc 的环境（如 macOS CI）调用：
//   swiftc -parse-as-library ios/AIFarmMonitor/AIFarmMonitor/Models/CloudConsoleModels.swift ios/tools/verify_cloud_decode.swift -o <bin>
//   <bin> <fixture-dir>
import Foundation

@main
struct CloudDecodeVerifier {
    static func main() {
        let args = CommandLine.arguments
        guard args.count >= 2 else {
            fputs("用法：verify_cloud_decode <fixture-dir>\n", stderr)
            exit(2)
        }
        let dirURL = URL(fileURLWithPath: args[1], isDirectory: true)
        let decoder = JSONDecoder()
        let encoder = JSONEncoder()
        var passed = 0
        var failed = 0

        func check(_ name: String, _ cond: Bool, _ detail: String = "") {
            if cond {
                passed += 1
                print("  OK   [swift] \(name)")
            } else {
                failed += 1
                let suffix = detail.isEmpty ? "" : " :: \(detail)"
                print("  FAIL [swift] \(name)\(suffix)")
            }
        }

        func loadData(_ filename: String) throws -> Data {
            return try Data(contentsOf: dirURL.appendingPathComponent(filename))
        }

        func decodeString<T: Decodable>(_ type: T.Type, _ json: String) throws -> T {
            return try decoder.decode(type, from: Data(json.utf8))
        }

        func roundTrip<T: Codable>(_ value: T) throws -> T {
            let data = try encoder.encode(value)
            return try decoder.decode(T.self, from: data)
        }

        // 1. 9 组真实云端服务端响应解码
        var approvedTicketId: String? = nil
        var expiredTaskId: String? = nil

        do {
            let health = try decoder.decode(CloudHealthResponse.self, from: loadData("healthz.json"))
            check("healthz.json -> CloudHealthResponse（含 CodingKeys done_unverified）",
                  health.ok == true && health.queue != nil && health.queue?.doneUnverified != nil,
                  "ok=\(String(describing: health.ok)) doneUnverified=\(String(describing: health.queue?.doneUnverified))")
        } catch {
            check("healthz.json -> CloudHealthResponse", false, "\(error)")
        }

        do {
            let pending = try decoder.decode(CloudActionResponse.self, from: loadData("pending_approval.json"))
            let r = pending.task?.routing
            let ptid = r?.plannedTicket?.ticketId
            check("pending_approval.json -> CloudActionResponse（blockReason 与 plannedTicket.ticketId）",
                  pending.ok == true &&
                  r?.status == "pending_approval" &&
                  r?.blockReason == "creator_not_in_allowlist" &&
                  r?.effectiveBlockReason == "creator_not_in_allowlist" &&
                  ptid != nil &&
                  pending.task?.effectiveTicketId == ptid,
                  "status=\(String(describing: r?.status)) blockReason=\(String(describing: r?.blockReason)) ptid=\(String(describing: ptid))")
        } catch {
            check("pending_approval.json -> CloudActionResponse", false, "\(error)")
        }

        do {
            let approved = try decoder.decode(CloudActionResponse.self, from: loadData("approved.json"))
            let t = approved.task
            let r = t?.routing
            approvedTicketId = t?.ticket?.ticketId
            expiredTaskId = t?.id
            check("approved.json -> CloudActionResponse（blockReason=\"\" -> nil，ticket.ticketId/targetExecutor 齐备）",
                  approved.ok == true &&
                  r?.status == "dispatched" &&
                  r?.blockReason == "" &&
                  r?.effectiveBlockReason == nil &&
                  r?.approvedBy == "admin" &&
                  r?.approvedAt != nil &&
                  t?.ticket?.ticketId != nil &&
                  t?.ticket?.targetExecutor != nil &&
                  t?.effectiveTicketId == t?.ticket?.ticketId,
                  "blockReason=\(String(describing: r?.blockReason)) ticketId=\(String(describing: approvedTicketId))")
        } catch {
            check("approved.json -> CloudActionResponse", false, "\(error)")
        }

        do {
            let detail = try decoder.decode(CloudTaskDetailResponse.self, from: loadData("lease_expired_detail.json"))
            let t = detail.task
            let wf = t.watchdogFlag
            check("lease_expired_detail.json -> CloudTaskDetailResponse（watchdogFlag 全部新字段且 autoRerunBlocked=nil）",
                  detail.ok == true &&
                  t.status == "failed" &&
                  wf != nil &&
                  wf?.kind == "lease_expired" &&
                  wf?.reason == "lease_expired_non_idempotent" &&
                  wf?.effectiveReason == "lease_expired_non_idempotent" &&
                  wf?.flaggedAt != nil &&
                  wf?.requiresHumanAction == true &&
                  wf?.autoRerunBlocked == nil,
                  "status=\(String(describing: t.status)) wf=\(String(describing: wf))")
        } catch {
            check("lease_expired_detail.json -> CloudTaskDetailResponse", false, "\(error)")
        }

        do {
            let list = try decoder.decode(CloudTasksResponse.self, from: loadData("tasks_list.json"))
            let hit = list.tasks.first(where: { $0.id == expiredTaskId })
            check("tasks_list.json -> CloudTasksResponse（含 routing/ticket/watchdogFlag）",
                  list.ok == true &&
                  hit != nil &&
                  hit?.routing != nil &&
                  hit?.ticket != nil &&
                  hit?.watchdogFlag != nil,
                  "total=\(list.tasks.count) hit=\(String(describing: hit?.id))")
        } catch {
            check("tasks_list.json -> CloudTasksResponse", false, "\(error)")
        }

        do {
            let alerts = try decoder.decode(CloudAlertsResponse.self, from: loadData("alerts_open.json"))
            let a = alerts.alerts.first(where: { $0.taskId == expiredTaskId })
            check("alerts_open.json -> CloudAlertsResponse（ticketId/workerId/reason/requiresHumanAction/autoRerunBlocked）",
                  alerts.ok == true &&
                  a != nil &&
                  a?.ticketId == approvedTicketId &&
                  a?.workerId == "win-eng-01" &&
                  a?.reason == "lease_expired_non_idempotent" &&
                  a?.requiresHumanAction == true &&
                  a?.autoRerunBlocked == true,
                  "alert=\(String(describing: a))")
        } catch {
            check("alerts_open.json -> CloudAlertsResponse", false, "\(error)")
        }

        do {
            let abnormal = try decoder.decode(CloudActionResponse.self, from: loadData("abnormal_exit.json"))
            let wf = abnormal.task?.watchdogFlag
            check("abnormal_exit.json -> CloudActionResponse（worker_abnormal_exit watchdogFlag）",
                  abnormal.ok == true &&
                  wf?.kind == "worker_abnormal_exit" &&
                  wf?.reason == "executor_shutdown" &&
                  wf?.requiresHumanAction == true,
                  "wf=\(String(describing: wf))")
        } catch {
            check("abnormal_exit.json -> CloudActionResponse", false, "\(error)")
        }

        do {
            let observed = try decoder.decode(CloudActionResponse.self, from: loadData("observed.json"))
            let r = observed.task?.routing
            check("observed.json -> CloudActionResponse（observe_mode blockReason 与 plannedTicket.ticketId）",
                  observed.ok == true &&
                  r?.status == "observed" &&
                  r?.blockReason == "observe_mode" &&
                  r?.effectiveBlockReason == "observe_mode" &&
                  r?.plannedTicket?.ticketId != nil,
                  "routing=\(String(describing: r))")
        } catch {
            check("observed.json -> CloudActionResponse", false, "\(error)")
        }

        do {
            let released = try decoder.decode(CloudTaskDetailResponse.self, from: loadData("released_detail.json"))
            let r = released.task.routing
            check("released_detail.json -> CloudTaskDetailResponse（releasedBy/releasedAt/ticketId 与 blockReason 清空）",
                  released.ok == true &&
                  r?.status == "dispatched" &&
                  r?.blockReason == "" &&
                  r?.effectiveBlockReason == nil &&
                  r?.releasedBy != nil &&
                  r?.releasedAt != nil &&
                  released.task.ticket?.ticketId != nil,
                  "routing=\(String(describing: r))")
        } catch {
            check("released_detail.json -> CloudTaskDetailResponse", false, "\(error)")
        }

        // 2. 新旧字段优先级与 round-trip 边界夹具
        do {
            let rEmpty = try decodeString(CloudRoutingInfo.self, #"{"blockReason":"","reason":"stale"}"#)
            check("CloudRoutingInfo: blockReason=\"\" 不回退 stale reason",
                  rEmpty.blockReason == "" && rEmpty.effectiveBlockReason == nil)

            let rNull = try decodeString(CloudRoutingInfo.self, #"{"blockReason":null,"reason":"stale"}"#)
            let rNullRT = try roundTrip(rNull)
            check("CloudRoutingInfo: blockReason=null 不回退 stale reason（含 round-trip）",
                  rNull.blockReason == nil && rNull.effectiveBlockReason == nil && rNullRT.effectiveBlockReason == nil)

            let rLegacy = try decodeString(CloudRoutingInfo.self, #"{"reason":"legacy_only"}"#)
            let rLegacyRT = try roundTrip(rLegacy)
            check("CloudRoutingInfo: 无 blockReason 键时回退 legacy reason（含 round-trip）",
                  rLegacy.effectiveBlockReason == "legacy_only" && rLegacyRT.effectiveBlockReason == "legacy_only")

            let rNew = try decodeString(CloudRoutingInfo.self, #"{"blockReason":"observe_mode","reason":"stale"}"#)
            check("CloudRoutingInfo: blockReason 非空优先于 stale reason",
                  rNew.effectiveBlockReason == "observe_mode")
        } catch {
            check("CloudRoutingInfo 优先级夹具", false, "\(error)")
        }

        do {
            let tEmpty = try decodeString(CloudTicketInfo.self, #"{"ticketId":"","id":"OLD-1","targetExecutor":"","executorId":"old-exec"}"#)
            check("CloudTicketInfo: 新字段空串不回退旧 id / executorId",
                  tEmpty.effectiveTicketId == nil && tEmpty.effectiveExecutorId == nil)

            let tNull = try decodeString(CloudTicketInfo.self, #"{"ticketId":null,"id":"OLD-1","targetExecutor":null,"executorId":"old-exec"}"#)
            let tNullRT = try roundTrip(tNull)
            check("CloudTicketInfo: 新字段 null 不回退旧 id / executorId（含 round-trip）",
                  tNull.effectiveTicketId == nil && tNull.effectiveExecutorId == nil &&
                  tNullRT.effectiveTicketId == nil && tNullRT.effectiveExecutorId == nil)

            let tLegacy = try decodeString(CloudTicketInfo.self, #"{"id":"OLD-1","executorId":"old-exec"}"#)
            let tLegacyRT = try roundTrip(tLegacy)
            check("CloudTicketInfo: 无新字段键时回退旧 id / executorId（含 round-trip）",
                  tLegacy.effectiveTicketId == "OLD-1" && tLegacy.effectiveExecutorId == "old-exec" &&
                  tLegacyRT.effectiveTicketId == "OLD-1" && tLegacyRT.effectiveExecutorId == "old-exec")
        } catch {
            check("CloudTicketInfo 优先级夹具", false, "\(error)")
        }

        do {
            let wEmpty = try decodeString(CloudWatchdogFlag.self, #"{"kind":"lease_expired","reason":"","message":"stale"}"#)
            check("CloudWatchdogFlag: reason=\"\" 不回退 stale message",
                  wEmpty.effectiveReason == nil)

            let wNull = try decodeString(CloudWatchdogFlag.self, #"{"kind":"lease_expired","reason":null,"message":"stale"}"#)
            let wNullRT = try roundTrip(wNull)
            check("CloudWatchdogFlag: reason=null 不回退 stale message（含 round-trip）",
                  wNull.effectiveReason == nil && wNullRT.effectiveReason == nil)

            let wLegacy = try decodeString(CloudWatchdogFlag.self, #"{"kind":"lease_expired","message":"legacy_msg"}"#)
            let wLegacyRT = try roundTrip(wLegacy)
            check("CloudWatchdogFlag: 无 reason 键时回退 legacy message（含 round-trip）",
                  wLegacy.effectiveReason == "legacy_msg" && wLegacyRT.effectiveReason == "legacy_msg")

            let wNoDerive = try decodeString(CloudWatchdogFlag.self, #"{"kind":"lease_expired","autoRerunBlocked":true}"#)
            check("CloudWatchdogFlag: autoRerunBlocked=true 不再推导 requiresHumanAction",
                  wNoDerive.requiresHumanAction == nil && wNoDerive.autoRerunBlocked == true)

            let wExplicitFalse = try decodeString(CloudWatchdogFlag.self, #"{"kind":"lease_expired","autoRerunBlocked":true,"requiresHumanAction":false}"#)
            check("CloudWatchdogFlag: requiresHumanAction=false 与 autoRerunBlocked=true 保持独立",
                  wExplicitFalse.requiresHumanAction == false && wExplicitFalse.autoRerunBlocked == true)
        } catch {
            check("CloudWatchdogFlag 优先级与解耦夹具", false, "\(error)")
        }

        do {
            let tWithEmptyTicket = try decodeString(
                CloudTaskItem.self,
                #"{"id":"Q-1","ticket":{"ticketId":"","id":"OLD"},"routing":{"plannedTicket":{"ticketId":"TKT-PLAN"}}}"#
            )
            check("CloudTaskItem: 显式 ticket（即使 effectiveTicketId=nil）优先于 plannedTicket",
                  tWithEmptyTicket.effectiveTicketId == nil)

            let tWithNullTicket = try decodeString(
                CloudTaskItem.self,
                #"{"id":"Q-2","ticket":null,"routing":{"ticket":null,"plannedTicket":{"ticketId":"TKT-PLAN"}}}"#
            )
            check("CloudTaskItem: ticket 与 routing.ticket 均为 null 时回退 plannedTicket",
                  tWithNullTicket.effectiveTicketId == "TKT-PLAN")
        } catch {
            check("CloudTaskItem effectiveTicketId 夹具", false, "\(error)")
        }

        // 3. 负向类型失配校验：flaggedAt 传入字符串必须抛出 DecodingError
        do {
            _ = try decodeString(CloudWatchdogFlag.self, #"{"kind":"lease_expired","flaggedAt":"not-a-number"}"#)
            check("负向测试：CloudWatchdogFlag.flaggedAt 字符串应抛出 DecodingError", false, "未抛出错误")
        } catch is DecodingError {
            check("负向测试：CloudWatchdogFlag.flaggedAt 字符串正确抛出 DecodingError", true)
        } catch {
            check("负向测试：CloudWatchdogFlag.flaggedAt 字符串抛出预期外错误", false, "\(error)")
        }

        // 4. 取消 / 告警确认 / 画面监测 / 错误体 真实响应解码
        do {
            let cancelled = try decoder.decode(CloudActionResponse.self, from: loadData("cancelled.json"))
            check("cancelled.json -> CloudActionResponse（status=cancelled）",
                  cancelled.ok == true && cancelled.task?.status == "cancelled",
                  "status=\(String(describing: cancelled.task?.status))")
        } catch {
            check("cancelled.json -> CloudActionResponse", false, "\(error)")
        }

        do {
            let acked = try decoder.decode(CloudAlertAckResponse.self, from: loadData("alert_ack.json"))
            check("alert_ack.json -> CloudAlertAckResponse（acknowledged / acknowledgedAt / acknowledgedBy）",
                  acked.ok == true &&
                  acked.alert?.status == "acknowledged" &&
                  acked.alert?.acknowledgedAt != nil &&
                  acked.alert?.acknowledgedBy == "admin",
                  "alert=\(String(describing: acked.alert))")
        } catch {
            check("alert_ack.json -> CloudAlertAckResponse", false, "\(error)")
        }

        do {
            let screens = try decoder.decode(CloudScreensListResponse.self, from: loadData("screens_list.json"))
            let first = screens.executors?.first
            check("screens_list.json -> CloudScreensListResponse（executors=1 / latest 元数据完整）",
                  screens.ok == true &&
                  screens.executors?.count == 1 &&
                  first?.latest?.id != nil &&
                  first?.latest?.executorId == "win-eng-01" &&
                  first?.latest?.sizeBytes != nil,
                  "executors=\(String(describing: screens.executors?.count))")
        } catch {
            check("screens_list.json -> CloudScreensListResponse", false, "\(error)")
        }

        do {
            let errBody = try decoder.decode(ErrorBody.self, from: loadData("error_401.json"))
            check("error_401.json -> ErrorBody（error 非空）",
                  errBody.error != nil && !(errBody.error!.isEmpty),
                  "error=\(String(describing: errBody.error))")
        } catch {
            check("error_401.json -> ErrorBody", false, "\(error)")
        }

        // 5. 执行器在线判定：CloudScreenEntry.isRecent(nowMs:) 时效性校验
        let refNowMs: Double = 1_700_000_000_000
        let freshEntry = CloudScreenEntry(
            id: "s-fresh", executorId: "win-eng-01", workspace: "engineering",
            sha256: "abc", sizeBytes: 1024, taskId: "Q-1",
            captureTarget: "window", capturedAt: refNowMs - 40_000, uploadedAt: refNowMs - 30_000
        )
        let staleEntry = CloudScreenEntry(
            id: "s-stale", executorId: "win-eng-01", workspace: "engineering",
            sha256: "abc", sizeBytes: 1024, taskId: "Q-1",
            captureTarget: "window", capturedAt: refNowMs - 600_000, uploadedAt: refNowMs - 600_000
        )
        let missingTsEntry = CloudScreenEntry(
            id: "s-notime", executorId: "win-eng-01", workspace: "engineering",
            sha256: "abc", sizeBytes: 1024, taskId: nil,
            captureTarget: "window", capturedAt: nil, uploadedAt: nil
        )
        let snapshotNowMs = refNowMs - 300_000
        let staleVsWallClockEntry = CloudScreenEntry(
            id: "s-stale-snapshot", executorId: "win-eng-01", workspace: "engineering",
            sha256: "abc", sizeBytes: 1024, taskId: "Q-1",
            captureTarget: "window", capturedAt: snapshotNowMs - 30_000, uploadedAt: snapshotNowMs - 20_000
        )
        check("CloudScreenEntry.isRecent: 30s 前上报返回 true", freshEntry.isRecent(nowMs: refNowMs) == true)
        check("CloudScreenEntry.isRecent: 10 分钟前历史截图返回 false", staleEntry.isRecent(nowMs: refNowMs) == false)
        check("CloudScreenEntry.isRecent: 相对 5 分钟前健康快照新鲜但相对当前时钟过期返回 false", staleVsWallClockEntry.isRecent(nowMs: refNowMs) == false)
        check("CloudScreenEntry.isRecent: 缺少时间戳返回 false", missingTsEntry.isRecent(nowMs: refNowMs) == false)

        print("Swift JSONDecoder 验证汇总：\(passed) 通过，\(failed) 失败")
        exit(failed == 0 ? 0 : 1)
    }
}
