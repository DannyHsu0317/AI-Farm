// AI Farm Monitor · WebSocket 客户端
// 功能：连接 /ws/monitor、自动重连（指数退避）、应用层心跳、45 秒无消息判定超时、重连后由服务端下发全量快照
import Foundation

final class WebSocketClient: NSObject {
    enum ConnectionState: Equatable {
        case idle
        case connecting
        case online
        case reconnecting(Int)
        case unauthorized
        case offline(String)

        var isOnline: Bool {
            if case .online = self { return true }
            return false
        }

        var shortLabel: String {
            switch self {
            case .idle: return "未连接"
            case .connecting: return "连接中"
            case .online: return "实时连接"
            case .reconnecting(let n): return "重连中（第 \(n) 次）"
            case .unauthorized: return "鉴权失败"
            case .offline: return "已离线"
            }
        }
    }

    var onMessage: ((String) -> Void)?
    var onStateChange: ((ConnectionState) -> Void)?
    var onFailure: ((String?) -> Void)?

    private let url: URL
    private let token: String
    private var session: URLSession?
    private var task: URLSessionWebSocketTask?
    private var pingTimer: Timer?
    private var watchdogTimer: Timer?
    private var lastReceivedAt: Date = Date()
    private var reconnectAttempt = 0
    private var reconnectWork: DispatchWorkItem?
    private var manualClose = false
    private var isConnected = false
    private var lastFailure: String?

    init(baseURL: URL, token: String) {
        var comps = URLComponents(url: baseURL, resolvingAgainstBaseURL: false) ?? URLComponents()
        comps.scheme = (baseURL.scheme?.lowercased() == "https") ? "wss" : "ws"
        var basePath = comps.path
        while basePath.hasSuffix("/") { basePath.removeLast() }
        comps.path = basePath + "/ws/monitor"
        self.url = comps.url ?? baseURL
        self.token = token
        super.init()
    }

    // MARK: 对外控制

    func connect() {
        DispatchQueue.main.async {
            self.manualClose = false
            self.reconnectAttempt = 0
            self.lastFailure = nil
            self.connectNow()
        }
    }

    func reconnectNow() {
        DispatchQueue.main.async {
            guard !self.manualClose else { return }
            self.reconnectWork?.cancel()
            self.reconnectWork = nil
            self.reconnectAttempt = 0
            self.connectNow()
        }
    }

    func disconnect() {
        DispatchQueue.main.async {
            self.manualClose = true
            self.reconnectWork?.cancel()
            self.reconnectWork = nil
            self.stopTimers()
            self.task?.cancel(with: .goingAway, reason: nil)
            self.task = nil
            self.session?.invalidateAndCancel()
            self.session = nil
            self.isConnected = false
            self.emit(.idle)
        }
    }

    func sendPing() {
        DispatchQueue.main.async {
            guard let t = self.task, self.isConnected else { return }
            let ts = Int(Date().timeIntervalSince1970 * 1000)
            t.send(.string("{\"type\":\"ping\",\"ts\":\(ts)}")) { [weak self] error in
                if error != nil {
                    DispatchQueue.main.async {
                        guard let self = self, !self.manualClose else { return }
                        self.handleFailure("发送心跳失败")
                    }
                }
            }
        }
    }

    func sendResync() {
        DispatchQueue.main.async {
            guard let t = self.task, self.isConnected else { return }
            t.send(.string("{\"type\":\"resync\"}")) { _ in }
        }
    }

    // MARK: 内部

    private func emit(_ state: ConnectionState) {
        DispatchQueue.main.async {
            self.onStateChange?(state)
        }
    }

    private func connectNow() {
        stopTimers()
        task?.cancel(with: .goingAway, reason: nil)
        task = nil
        session?.invalidateAndCancel()
        session = nil

        let cfg = URLSessionConfiguration.ephemeral
        cfg.timeoutIntervalForRequest = 30
        let s = URLSession(configuration: cfg, delegate: self, delegateQueue: nil)
        session = s

        var req = URLRequest(url: url)
        req.timeoutInterval = 15
        req.setValue("Bearer " + token, forHTTPHeaderField: "Authorization")
        req.setValue("AIFarmMonitor-iOS", forHTTPHeaderField: "User-Agent")

        let t = s.webSocketTask(with: req)
        task = t
        isConnected = false
        lastReceivedAt = Date()
        emit(reconnectAttempt > 0 ? .reconnecting(reconnectAttempt) : .connecting)
        t.resume()
        receiveLoop(t)
        startTimers()
    }

    private func receiveLoop(_ t: URLSessionWebSocketTask) {
        t.receive { [weak self] result in
            guard let self = self else { return }
            DispatchQueue.main.async {
                guard self.task === t else { return }
                switch result {
                case .success(let message):
                    self.lastReceivedAt = Date()
                    var text: String?
                    switch message {
                    case .string(let s): text = s
                    case .data(let d): text = String(data: d, encoding: .utf8)
                    @unknown default: text = nil
                    }
                    if let text = text { self.onMessage?(text) }
                    self.receiveLoop(t)
                case .failure(let error):
                    if !self.manualClose {
                        self.handleFailure(error.localizedDescription)
                    }
                }
            }
        }
    }

    private func startTimers() {
        stopTimers()
        let ping = Timer(timeInterval: 20.0, repeats: true) { [weak self] _ in
            self?.sendPing()
        }
        let watch = Timer(timeInterval: 5.0, repeats: true) { [weak self] _ in
            guard let self = self, self.isConnected, !self.manualClose else { return }
            if Date().timeIntervalSince(self.lastReceivedAt) > 45.0 {
                self.handleFailure("超过 45 秒未收到服务端心跳")
            }
        }
        RunLoop.main.add(ping, forMode: .common)
        RunLoop.main.add(watch, forMode: .common)
        pingTimer = ping
        watchdogTimer = watch
    }

    private func stopTimers() {
        pingTimer?.invalidate()
        pingTimer = nil
        watchdogTimer?.invalidate()
        watchdogTimer = nil
    }

    private func handleFailure(_ reason: String?) {
        guard !manualClose else { return }
        stopTimers()
        task?.cancel(with: .goingAway, reason: nil)
        task = nil
        session?.invalidateAndCancel()
        session = nil
        let wasConnected = isConnected
        isConnected = false
        lastFailure = reason
        reconnectAttempt += 1
        let exp = pow(2.0, Double(min(reconnectAttempt - 1, 4)))
        let delay = min(15.0, exp) + Double.random(in: 0.0...0.6)
        if wasConnected || reconnectAttempt == 1 {
            onFailure?(reason)
        }
        emit(.reconnecting(reconnectAttempt))
        reconnectWork?.cancel()
        let work = DispatchWorkItem { [weak self] in
            guard let self = self, !self.manualClose else { return }
            self.connectNow()
        }
        reconnectWork = work
        DispatchQueue.main.asyncAfter(deadline: .now() + delay, execute: work)
    }
}

// MARK: - URLSessionWebSocketDelegate

extension WebSocketClient: URLSessionWebSocketDelegate {
    func urlSession(_ session: URLSession, webSocketTask: URLSessionWebSocketTask, didOpenWithProtocol protocol: String?) {
        DispatchQueue.main.async {
            guard self.task === webSocketTask, !self.manualClose else { return }
            self.isConnected = true
            self.lastReceivedAt = Date()
            self.reconnectAttempt = 0
            self.emit(.online)
        }
    }

    func urlSession(_ session: URLSession, webSocketTask: URLSessionWebSocketTask, didCloseWith closeCode: URLSessionWebSocketTask.CloseCode, reason: Data?) {
        DispatchQueue.main.async {
            guard self.task === webSocketTask, !self.manualClose else { return }
            let code = closeCode.rawValue
            if code == 4001 {
                self.handleFailure("服务端心跳超时（4001）")
            } else {
                self.handleFailure("连接已关闭（\(code)）")
            }
        }
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        DispatchQueue.main.async {
            guard self.session === session, self.task != nil, !self.manualClose else { return }
            if let e = error {
                self.handleFailure(e.localizedDescription)
            }
        }
    }
}
