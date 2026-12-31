// AI Farm Monitor · 云端 HTTPS API 错误定义与诊断翻译
// 仅面向公开 HTTPS 域名（默认 https://farm.dannyhsu.top），绝不绕过系统 TLS 证书校验。
import Foundation

enum APIError: LocalizedError, Equatable {
    case badURL
    case unauthorized(String)
    case forbidden(String)
    case notFound(String)
    case rateLimited(String)
    case server(Int, String)
    case network(String)
    case tls(String)
    case decoding(String)
    case empty(String)

    var errorDescription: String? {
        switch self {
        case .badURL: return "云端服务器地址格式不正确"
        case .unauthorized(let m): return m
        case .forbidden(let m): return m
        case .notFound(let m): return m
        case .rateLimited(let m): return m
        case .server(let code, let m): return "服务端错误（\(code)）：\(m)"
        case .network(let m): return m
        case .tls(let m): return m
        case .decoding(let m): return "数据解析失败：\(m)"
        case .empty(let m): return m
        }
    }

    var isUnauthorized: Bool {
        if case .unauthorized = self { return true }
        return false
    }

    var isTLSProblem: Bool {
        if case .tls = self { return true }
        return false
    }

    static func mapURLError(_ error: URLError) -> APIError {
        switch error.code {
        case .notConnectedToInternet:
            return .network("手机未连接网络，请检查 Wi-Fi 或蜂窝数据连接")
        case .timedOut:
            return .network("连接超时：云端服务暂未响应，请稍后重试")
        case .cannotFindHost, .dnsLookupFailed:
            return .network("无法解析云端域名，请检查服务器地址与网络连接")
        case .cannotConnectToHost:
            return .network("无法连接到云端服务器，请确认服务在线且防火墙放行 443 端口")
        case .networkConnectionLost:
            return .network("网络连接中断，请下拉重试")
        case .appTransportSecurityRequiresSecureConnection:
            return .tls("系统禁止明文连接：云端遥控台仅允许 HTTPS 地址")
        case .serverCertificateUntrusted,
             .serverCertificateHasBadDate,
             .serverCertificateNotYetValid,
             .serverCertificateHasUnknownRoot:
            return .tls("HTTPS 证书校验失败：请检查云端域名的 TLS 证书是否有效且未过期")
        case .clientCertificateRejected, .clientCertificateRequired:
            return .tls("客户端证书被拒绝")
        case .secureConnectionFailed:
            return .tls("TLS 握手失败：云端证书无效、域名不匹配，或服务端未启用 HTTPS")
        case .cancelled:
            return .network("请求已取消")
        case .badURL, .unsupportedURL:
            return .badURL
        default:
            return .network("网络错误（\(error.errorCode)）：\(error.localizedDescription)")
        }
    }

    static func describeDecoding(_ error: Error) -> String {
        if let e = error as? DecodingError {
            switch e {
            case .keyNotFound(let key, _): return "缺少字段 \(key.stringValue)"
            case .typeMismatch(_, let ctx): return "字段类型不匹配（\(ctx.codingPath.map { $0.stringValue }.joined(separator: "."))）"
            case .valueNotFound(_, let ctx): return "字段为空（\(ctx.codingPath.map { $0.stringValue }.joined(separator: "."))）"
            case .dataCorrupted(let ctx): return "数据损坏（\(ctx.debugDescription)）"
            @unknown default: break
            }
        }
        return error.localizedDescription
    }
}
