import Foundation

struct SSHTarget: Codable, Identifiable, Hashable {
    var name: String
    var target: String
    var port: Int?
    var identity: String?
    var extraOptions: [String] = []

    var id: String { name }

    var displayTarget: String {
        guard let port else { return target }
        return "\(target):\(port)"
    }

    func validate() throws {
        let allowed = CharacterSet(charactersIn: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789._-")
        guard !name.isEmpty, name.unicodeScalars.allSatisfy({ allowed.contains($0) }) else {
            throw TargetError.invalid("名称只允许字母、数字、点、下划线和连字符")
        }
        guard !target.isEmpty, !target.hasPrefix("-"),
              target.rangeOfCharacter(from: .whitespacesAndNewlines) == nil else {
            throw TargetError.invalid("SSH 目标应为 user@host 或 SSH config 别名")
        }
        if let port, !(1...65535).contains(port) {
            throw TargetError.invalid("端口必须在 1–65535 之间")
        }
    }
}

enum TargetError: LocalizedError {
    case invalid(String)
    case missing(String)
    case inUse(String)

    var errorDescription: String? {
        switch self {
        case .invalid(let message): return message
        case .missing(let name): return "SSH 目标不存在：\(name)"
        case .inUse(let names): return "SSH 目标仍被挂载引用：\(names)"
        }
    }
}

struct MountSpec: Codable, Identifiable, Hashable {
    var id: UUID = UUID()
    var name: String
    var target: String
    var port: Int?
    var remotePath: String
    var mountPoint: String
    var identity: String?
    var extraOptions: [String] = []
    var targetRef: String?

    var displayTarget: String {
        guard let port, port != 22 else { return target }
        return "\(target):\(port)"
    }

    var source: String {
        "\(target):\(remotePath)"
    }

    var expandedMountPoint: String {
        (mountPoint as NSString).expandingTildeInPath
    }

    func sshfsArguments(sshfsPath: String) -> [String] {
        var args = [
            source,
            expandedMountPoint,
            "-f",
            "-o", "reconnect",
            "-o", "volname=\(name)",
            "-o", "noappledouble",
            "-o", "dcache_timeout=5",
        ]
        if let port {
            args += ["-p", String(port)]
        }
        if let identity, !identity.isEmpty {
            // sshfs 不认 -i，必须用 -o IdentityFile=
            args += ["-o", "IdentityFile=\((identity as NSString).expandingTildeInPath)"]
        }
        for option in extraOptions where !option.isEmpty {
            args += ["-o", option]
        }
        return args
    }
}

enum MountStatus: Equatable {
    case unmounted
    case mounting
    case mounted(external: Bool)
    case failed(String)

    var isMounted: Bool {
        if case .mounted = self { return true }
        return false
    }

    var label: String {
        switch self {
        case .unmounted: return "未挂载"
        case .mounting: return "挂载中…"
        case .mounted(let external): return external ? "已挂载(外部)" : "已挂载"
        case .failed(let reason): return "失败: \(reason)"
        }
    }
}

struct MountRecord: Identifiable, Hashable {
    var id: UUID
    var name: String
    var source: String
    var mountPoint: String
    var processID: Int32?
}
