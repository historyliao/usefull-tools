import Combine
import Foundation

final class Store: ObservableObject {
    @Published private(set) var specs: [MountSpec] = []
    @Published private(set) var configError: String?
    @Published private(set) var targets: [SSHTarget] = []
    @Published private(set) var targetsError: String?

    let baseDir: URL
    let logDir: URL
    let eventsURL: URL
    private let configURL: URL
    private let targetsURL: URL
    private let createdDirsURL: URL
    /// 本 App 挂载时新建出来的挂载点目录（删除时据此判断能否连带清理）。
    private var createdMountPoints: Set<String> = []

    init(baseDir base: URL? = nil) {
        let root = base ?? FileManager.default.homeDirectoryForCurrentUser
            .appendingPathComponent(".ssh-mount-manager", isDirectory: true)
        baseDir = root
        logDir = root.appendingPathComponent("logs", isDirectory: true)
        eventsURL = root.appendingPathComponent("events.log")
        configURL = root.appendingPathComponent("mounts.json")
        targetsURL = root.appendingPathComponent("targets.json")
        createdDirsURL = root.appendingPathComponent("created-mountpoints.json")
        try? FileManager.default.createDirectory(at: logDir, withIntermediateDirectories: true)
        load()
        loadTargets()
    }

    private func loadTargets() {
        guard FileManager.default.fileExists(atPath: targetsURL.path) else { return }
        do {
            targets = try JSONDecoder().decode([SSHTarget].self, from: Data(contentsOf: targetsURL))
                .sorted { $0.name < $1.name }
            for target in targets { try target.validate() }
            guard Set(targets.map(\.name)).count == targets.count else {
                throw TargetError.invalid("SSH 目标名称重复")
            }
        } catch {
            targetsError = "读取 targets.json 失败：\(error.localizedDescription)"
        }
    }

    func target(named name: String) -> SSHTarget? {
        targets.first { $0.name == name }
    }

    func resolvedSpec(_ spec: MountSpec) throws -> MountSpec {
        guard let ref = spec.targetRef, !ref.isEmpty else { return spec }
        if let targetsError { throw TargetError.invalid(targetsError) }
        guard let target = target(named: ref) else { throw TargetError.missing(ref) }
        var resolved = spec
        resolved.target = target.target
        resolved.port = target.port
        resolved.identity = target.identity
        resolved.extraOptions = target.extraOptions + spec.extraOptions
        return resolved
    }

    func displayTarget(_ spec: MountSpec) -> String {
        guard let ref = spec.targetRef, !ref.isEmpty else { return spec.displayTarget }
        guard let resolved = try? resolvedSpec(spec) else { return "\(ref)（目标不可用）" }
        return "\(ref) · \(resolved.displayTarget)"
    }

    func saveTarget(_ target: SSHTarget, isNew: Bool) throws {
        try target.validate()
        if isNew, self.target(named: target.name) != nil {
            throw TargetError.invalid("同名 SSH 目标已存在：\(target.name)")
        }
        if !isNew, self.target(named: target.name) == nil { throw TargetError.missing(target.name) }
        var updated = targets.filter { $0.name != target.name }
        updated.append(target)
        try saveTargets(updated.sorted { $0.name < $1.name })
    }

    func removeTarget(named name: String) throws {
        if let configError { throw TargetError.invalid(configError) }
        guard target(named: name) != nil else { throw TargetError.missing(name) }
        let references = specs.filter { $0.targetRef == name }.map(\.name)
        guard references.isEmpty else { throw TargetError.inUse(references.joined(separator: "、")) }
        try saveTargets(targets.filter { $0.name != name })
    }

    private func saveTargets(_ updated: [SSHTarget]) throws {
        if let targetsError { throw TargetError.invalid(targetsError) }
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
        let data = try encoder.encode(updated)
        try FileManager.default.createDirectory(at: baseDir, withIntermediateDirectories: true)
        try data.write(to: targetsURL, options: .atomic)
        targets = updated
    }

    func load() {
        guard FileManager.default.fileExists(atPath: configURL.path) else { return }
        do {
            specs = try JSONDecoder().decode([MountSpec].self, from: Data(contentsOf: configURL))
            configError = nil
        } catch {
            configError = "读取 mounts.json 失败：\(error.localizedDescription)"
        }
    }

    private func save(_ updated: [MountSpec]) throws {
        if let configError { throw TargetError.invalid(configError) }
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
        let data = try encoder.encode(updated)
        try FileManager.default.createDirectory(at: baseDir, withIntermediateDirectories: true)
        try data.write(to: configURL, options: .atomic)
        specs = updated
    }

    func upsert(_ spec: MountSpec) throws {
        var updated = specs
        if let index = updated.firstIndex(where: { $0.id == spec.id }) {
            updated[index] = spec
        } else {
            updated.append(spec)
        }
        try save(updated)
    }

    func remove(id: UUID) throws {
        try save(specs.filter { $0.id != id })
    }

    func spec(named name: String) -> MountSpec? {
        specs.first { $0.name == name }
    }

    func logPath(for spec: MountSpec) -> URL {
        logDir.appendingPathComponent("\(spec.name).log")
    }

    func loadCreatedMountPoints() {
        guard let data = try? Data(contentsOf: createdDirsURL),
              let list = try? JSONDecoder().decode([String].self, from: data) else { return }
        createdMountPoints = Set(list)
    }

    func noteMountPointCreated(_ path: String) {
        loadCreatedMountPoints()
        guard !createdMountPoints.contains(path) else { return }
        createdMountPoints.insert(path)
        saveCreatedMountPoints()
    }

    func wasMountPointCreated(_ path: String) -> Bool {
        loadCreatedMountPoints()
        return createdMountPoints.contains(path)
    }

    func forgetMountPoint(_ path: String) {
        loadCreatedMountPoints()
        guard createdMountPoints.contains(path) else { return }
        createdMountPoints.remove(path)
        saveCreatedMountPoints()
    }

    private func saveCreatedMountPoints() {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
        guard let data = try? encoder.encode(createdMountPoints.sorted()) else { return }
        try? FileManager.default.createDirectory(at: baseDir, withIntermediateDirectories: true)
        try? data.write(to: createdDirsURL, options: .atomic)
    }

    func appendEvent(_ text: String) {
        let formatter = DateFormatter()
        formatter.dateFormat = "yyyy-MM-dd HH:mm:ss"
        let line = "\(formatter.string(from: Date())) \(text)\n"
        guard let data = line.data(using: .utf8) else { return }
        try? FileManager.default.createDirectory(at: baseDir, withIntermediateDirectories: true)
        if let handle = try? FileHandle(forWritingTo: eventsURL) {
            handle.seekToEndOfFile()
            handle.write(data)
            try? handle.close()
        } else {
            try? data.write(to: eventsURL)
        }
    }
}
