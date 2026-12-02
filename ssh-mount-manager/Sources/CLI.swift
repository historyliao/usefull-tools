import Foundation

enum CLI {
    static var isInvocation: Bool {
        let args = CommandLine.arguments.dropFirst()
        guard let first = args.first else { return false }
        return first == "--cli"
    }

    static func run() -> Never {
        var args = Array(CommandLine.arguments.dropFirst())
        if args.first == "--cli" { args.removeFirst() }
        let store = Store(baseDir: takeDirectory(from: &args))
        let engine = MountEngine()
        guard let command = args.first else {
            printUsage()
            exit(2)
        }

        do {
            if let error = store.configError { throw TargetError.invalid(error) }
            switch command {
            case "list":
                list(store: store, engine: engine)
            case "status":
                list(store: store, engine: engine)
            case "add":
                try add(Array(args.dropFirst()), store: store)
            case "edit", "update":
                try edit(Array(args.dropFirst()), store: store, engine: engine)
            case "targets":
                try manageTargets(Array(args.dropFirst()), store: store)
            case "remove", "delete":
                try remove(Array(args.dropFirst()), store: store, engine: engine)
            case "mount":
                try mount(Array(args.dropFirst()), store: store, engine: engine)
            case "unmount":
                unmount(Array(args.dropFirst()), store: store, engine: engine)
            case "force-unmount":
                forceUnmount(Array(args.dropFirst()), store: store, engine: engine)
            default:
                printUsage()
                exit(2)
            }
        } catch {
            print(error.localizedDescription)
            exit(1)
        }
        exit(0)
    }

    private static func printUsage() {
        print("""
        usage: ssh-mount-manager --cli <command>
          list
          add --name N (--target user@host | --target-ref NAME) [--port P] --remote /path --mountpoint /local/path [--identity ~/.ssh/id_rsa] [--option o=...]
          edit --name N [--target user@host | --target-ref NAME] [--port P] [--remote /path] [--mountpoint /local/path]
          targets list
          targets add --name N --target user@host [--port P] [--identity PATH] [--option o=...]
          targets edit --name N [--target user@host] [--port P] [--identity PATH] [--option o=...]
          targets remove NAME
          mount <name> | unmount <name> | remove <name>

        通用参数: --dir <path>（或环境变量 SPM_DIR）指定状态目录，默认 ~/.ssh-mount-manager
        """)
    }

    /// 取 --dir / --dir= / SPM_DIR 指定的状态目录，并从参数里摘掉，便于隔离测试。
    private static func takeDirectory(from args: inout [String]) -> URL? {
        var index = 0
        while index < args.count {
            let arg = args[index]
            if arg == "--dir", index + 1 < args.count {
                let path = args[index + 1]
                args.removeSubrange(index...(index + 1))
                return URL(fileURLWithPath: (path as NSString).expandingTildeInPath)
            }
            if arg.hasPrefix("--dir=") {
                let path = String(arg.dropFirst("--dir=".count))
                args.remove(at: index)
                return URL(fileURLWithPath: (path as NSString).expandingTildeInPath)
            }
            index += 1
        }
        if let env = ProcessInfo.processInfo.environment["SPM_DIR"], !env.isEmpty {
            return URL(fileURLWithPath: (env as NSString).expandingTildeInPath)
        }
        return nil
    }

    private static func list(store: Store, engine: MountEngine) {
        if store.specs.isEmpty {
            print("暂无挂载定义")
            return
        }
        for spec in store.specs {
            let mounted = engine.isMounted(spec)
            let external = mounted && engine.runningProcessID(spec.id) == nil
            let state = mounted ? (external ? "mounted(external)" : "mounted") : "unmounted"
            print("\(spec.name)\t\(store.displayTarget(spec))\t\(spec.remotePath)\t\(spec.expandedMountPoint)\t\(state)")
        }
    }

    private static func add(_ args: [String], store: Store) throws {
        let parsed = try parseAddArgs(args)
        let name = parsed.name
        let remote = parsed.remote
        let mountPoint = parsed.mountPoint
        guard let name, let remote, let mountPoint, parsed.target != nil || parsed.targetRef != nil else {
            print("缺少参数: --name (--target 或 --target-ref) --remote --mountpoint")
            exit(2)
        }
        if store.spec(named: name) != nil {
            print("同名挂载已存在: \(name)")
            exit(1)
        }
        var spec = MountSpec(name: name, target: parsed.target ?? "", port: parsed.port, remotePath: remote,
                             mountPoint: mountPoint, identity: parsed.identity, extraOptions: parsed.options,
                             targetRef: parsed.targetRef)
        try applyTarget(to: &spec, store: store)
        try store.upsert(spec)
        print("已添加 \(name)")
    }

    private struct ParsedArgs {
        var name: String?
        var target: String?
        var targetRef: String?
        var port: Int?
        var remote: String?
        var mountPoint: String?
        var identity: String?
        var options: [String] = []
    }

    private static func parseAddArgs(_ args: [String]) throws -> ParsedArgs {
        var parsed = ParsedArgs()
        var index = 0
        while index < args.count {
            let key = args[index]
            func value() throws -> String {
                guard index + 1 < args.count else { throw TargetError.invalid("缺少参数值：\(key)") }
                index += 1
                return args[index]
            }
            switch key {
            case "--name": parsed.name = try value()
            case "--target": parsed.target = try value()
            case "--target-ref": parsed.targetRef = try value()
            case "--port":
                guard let port = Int(try value()), (1...65535).contains(port) else {
                    throw TargetError.invalid("端口必须在 1–65535 之间")
                }
                parsed.port = port
            case "--remote": parsed.remote = try value()
            case "--mountpoint": parsed.mountPoint = try value()
            case "--identity": parsed.identity = try value()
            case "--option": parsed.options.append(try value())
            default: throw TargetError.invalid("未知参数：\(key)")
            }
            index += 1
        }
        if let ref = parsed.targetRef {
            guard !ref.isEmpty, parsed.target == nil, parsed.port == nil, parsed.identity == nil else {
                throw TargetError.invalid("--target-ref 不能留空或与 --target / --port / --identity 同时使用")
            }
        }
        return parsed
    }

    private static func applyTarget(to spec: inout MountSpec, store: Store) throws {
        if spec.targetRef != nil {
            let resolved = try store.resolvedSpec(spec)
            spec.target = resolved.target
            spec.port = resolved.port
            spec.identity = resolved.identity
        } else {
            try SSHTarget(name: "custom", target: spec.target, port: spec.port).validate()
        }
    }

    private static func edit(_ args: [String], store: Store, engine: MountEngine) throws {
        let parsed = try parseAddArgs(args)
        guard let name = parsed.name, let existing = store.spec(named: name) else {
            print("找不到挂载定义（--name 必填）")
            exit(1)
        }
        if existing.targetRef != nil, parsed.target == nil, parsed.targetRef == nil,
           parsed.port != nil || parsed.identity != nil {
            throw TargetError.invalid("引用 SSH 目标时请修改公共目标，或用 --target 切换为自定义")
        }
        var updated = MountSpec(
            id: existing.id,
            name: name,
            target: parsed.target ?? existing.target,
            port: parsed.port ?? existing.port,
            remotePath: parsed.remote ?? existing.remotePath,
            mountPoint: parsed.mountPoint ?? existing.mountPoint,
            identity: parsed.identity ?? existing.identity,
            extraOptions: parsed.options.isEmpty ? existing.extraOptions : parsed.options,
            targetRef: parsed.target != nil ? nil : (parsed.targetRef ?? existing.targetRef)
        )
        try applyTarget(to: &updated, store: store)
        let resolved = try store.resolvedSpec(updated)
        try store.upsert(updated)

        let active = engine.isMounted(existing) || engine.runningProcessID(existing.id) != nil
        guard active else {
            store.appendEvent("edit \(name) 已保存（未运行，未重挂）")
            print("已更新定义 \(name)（当前未挂载，未重挂）")
            return
        }
        do {
            try engine.remount(resolved, previous: existing, logURL: store.logPath(for: updated))
        } catch {
            store.appendEvent("edit \(name) 重挂失败: \(error.localizedDescription)")
            print("重挂失败: \(error.localizedDescription)")
            exit(1)
        }
        let deadline = Date().addingTimeInterval(8)
        while Date() < deadline {
            if engine.isMounted(updated) {
                store.appendEvent("edit \(name) 已按新定义重挂")
                print("已按新定义重挂 \(name) → \(updated.source)")
                return
            }
            usleep(300_000)
        }
        print("重挂超时，日志:")
        engine.logTail(updated, logURL: store.logPath(for: updated)).forEach { print($0) }
        exit(1)
    }

    private static func remove(_ args: [String], store: Store, engine: MountEngine) throws {
        guard let name = args.first, let spec = store.spec(named: name) else {
            print("找不到挂载定义")
            exit(1)
        }
        if let error = engine.unmount(spec) {
            print("卸载失败: \(error)")
            exit(1)
        }
        try store.remove(id: spec.id)
        let createdByApp = store.wasMountPointCreated(spec.expandedMountPoint)
        if let note = engine.removeMountPointIfEmpty(spec, createdByApp: createdByApp) {
            print("已删除 \(name)（\(note)）")
        } else {
            store.forgetMountPoint(spec.expandedMountPoint)
            print("已删除 \(name)，本地挂载点已清理")
        }
    }

    private static func mount(_ args: [String], store: Store, engine: MountEngine) throws {
        guard let name = args.first, let definition = store.spec(named: name) else {
            print("找不到挂载定义")
            exit(1)
        }
        let spec = try store.resolvedSpec(definition)
        if engine.isMounted(spec) {
            print("\(name) 已挂载")
            return
        }
        do {
            let existedBefore = engine.mountPointExists(spec)
            try engine.mount(spec, logURL: store.logPath(for: spec))
            if !existedBefore {
                store.noteMountPointCreated(spec.expandedMountPoint)
            }
        } catch {
            store.appendEvent("mount \(name) 失败: \(error.localizedDescription)")
            print("挂载失败: \(error.localizedDescription)")
            exit(1)
        }
        let deadline = Date().addingTimeInterval(8)
        while Date() < deadline {
            if engine.isMounted(spec) {
                store.appendEvent("mount \(name) 完成")
                print("已挂载 \(spec.expandedMountPoint)")
                return
            }
            usleep(300_000)
        }
        print("挂载超时，日志:")
        engine.logTail(spec, logURL: store.logPath(for: spec)).forEach { print($0) }
        exit(1)
    }

    private static func manageTargets(_ args: [String], store: Store) throws {
        guard let command = args.first else { throw TargetError.invalid("需要 targets list/add/edit/remove") }
        if let error = store.targetsError { throw TargetError.invalid(error) }
        switch command {
        case "list":
            for target in store.targets {
                print("\(target.name)\t\(target.displayTarget)\t\(target.identity ?? "默认")")
            }
        case "add", "edit":
            let parsed = try parseAddArgs(Array(args.dropFirst()))
            guard let name = parsed.name else { throw TargetError.invalid("缺少 --name") }
            guard parsed.targetRef == nil, parsed.remote == nil, parsed.mountPoint == nil else {
                throw TargetError.invalid("SSH 目标不支持 --target-ref / --remote / --mountpoint")
            }
            let existing = store.target(named: name)
            if command == "edit", existing == nil { throw TargetError.missing(name) }
            let target = SSHTarget(
                name: name, target: parsed.target ?? existing?.target ?? "",
                port: parsed.port ?? existing?.port,
                identity: parsed.identity ?? existing?.identity,
                extraOptions: parsed.options.isEmpty ? (existing?.extraOptions ?? []) : parsed.options
            )
            try store.saveTarget(target, isNew: command == "add")
            print("SSH 目标已保存：\(name)；下次挂载时生效")
        case "remove", "delete":
            guard args.count == 2 else { throw TargetError.invalid("用法：targets remove NAME") }
            try store.removeTarget(named: args[1])
            print("SSH 目标已删除：\(args[1])")
        default:
            throw TargetError.invalid("未知 SSH 目标命令：\(command)")
        }
    }

    private static func unmount(_ args: [String], store: Store, engine: MountEngine) {
        guard let name = args.first, let spec = store.spec(named: name) else {
            print("找不到挂载定义")
            exit(1)
        }
        if let error = engine.unmount(spec) {
            store.appendEvent("unmount \(name) 失败: \(error)")
            print("卸载失败: \(error)")
            exit(1)
        }
        store.appendEvent("unmount \(name) 完成")
        print("已卸载 \(spec.expandedMountPoint)")
    }

    private static func forceUnmount(_ args: [String], store: Store, engine: MountEngine) {
        guard let name = args.first, let spec = store.spec(named: name) else {
            print("找不到挂载定义")
            exit(1)
        }
        if let error = engine.forceUnmount(spec) {
            store.appendEvent("force-unmount \(name) 失败: \(error)")
            print("强制清理失败: \(error)")
            exit(1)
        }
        store.appendEvent("force-unmount \(name) 完成")
        print("已强制清理 \(spec.expandedMountPoint)")
    }
}
