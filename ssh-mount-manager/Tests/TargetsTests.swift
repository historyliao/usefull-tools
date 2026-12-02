import Foundation

@main
struct TargetsTests {
    static func check(_ condition: Bool) {
        precondition(condition)
    }

    static func expectFailure(_ action: () throws -> Void) {
        do {
            try action()
            fatalError("操作应当失败")
        } catch {}
    }

    static func main() throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: root) }
        let config = root.appendingPathComponent("mounts.json")
        let legacy = Data("""
        [{"id":"9281B220-B13F-453C-8512-D7EA13CF7F4F","name":"legacy","target":"old-host",
          "port":22,"identity":"~/.ssh/old","remotePath":"/data","mountPoint":"~/mnt/legacy","extraOptions":[]}]
        """.utf8)
        try legacy.write(to: config)
        let store = Store(baseDir: root)
        let original = store.specs[0]
        check(store.specs.count == 1 && original.targetRef == nil)
        check(try store.resolvedSpec(original) == original)
        var target = SSHTarget(name: "shared", target: "user@host", port: 12880,
                               identity: "~/.ssh/key", extraOptions: ["ProxyJump=bastion"])
        try store.saveTarget(target, isNew: true)
        check(try Data(contentsOf: config) == legacy)
        expectFailure { try store.saveTarget(target, isNew: true) }
        var first = original
        first.id = UUID()
        first.name = "first"
        first.targetRef = target.name
        first.extraOptions = ["cache=yes"]
        var second = first
        second.id = UUID()
        second.name = "second"
        second.mountPoint = "~/mnt/second"
        try store.upsert(first)
        try store.upsert(second)
        check(store.specs[0] == original)
        expectFailure { try store.removeTarget(named: target.name) }
        let savedMounts = try Data(contentsOf: config)
        target.target = "user@new-host"
        target.port = nil
        target.identity = nil
        try store.saveTarget(target, isNew: false)
        check(try Data(contentsOf: config) == savedMounts)
        for spec in [first, second] {
            let resolved = try store.resolvedSpec(spec)
            check(resolved.source == "user@new-host:/data")
            check(resolved.mountPoint == spec.mountPoint && resolved.id == spec.id)
            check(resolved.port == nil && resolved.identity == nil)
            check(resolved.extraOptions == ["ProxyJump=bastion", "cache=yes"])
            let args = resolved.sshfsArguments(sshfsPath: "/unused")
            check(!args.contains("-p") && args.contains("ProxyJump=bastion"))
        }
        let reloaded = Store(baseDir: root)
        check(reloaded.specs == store.specs && reloaded.targets == store.targets)
        first.targetRef = "missing"
        expectFailure { _ = try store.resolvedSpec(first) }
        try store.remove(id: first.id)
        try store.remove(id: second.id)
        try store.removeTarget(named: target.name)
        check(store.specs == [original] && store.targets.isEmpty)

        try FileManager.default.removeItem(at: config)
        try FileManager.default.createDirectory(at: config, withIntermediateDirectories: false)
        expectFailure { try store.upsert(second) }
        check(store.specs == [original])
        try FileManager.default.removeItem(at: config)
        let corrupt = Data("broken config".utf8)
        try corrupt.write(to: config)
        let damaged = Store(baseDir: root)
        check(damaged.configError != nil)
        expectFailure { try damaged.upsert(original) }
        check(try Data(contentsOf: config) == corrupt)

        let targetsURL = root.appendingPathComponent("targets.json")
        try corrupt.write(to: targetsURL)
        let damagedTargets = Store(baseDir: root)
        check(damagedTargets.targetsError != nil)
        expectFailure { try damagedTargets.saveTarget(target, isNew: true) }
        expectFailure { _ = try damagedTargets.resolvedSpec(second) }
        check(try Data(contentsOf: targetsURL) == corrupt)
        print("SSH 目标解析、共享更新、旧配置兼容、引用保护和写入失败保护通过")
    }
}
