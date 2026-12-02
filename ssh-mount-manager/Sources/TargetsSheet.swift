import SwiftUI

struct TargetsSheet: View {
    @EnvironmentObject private var store: Store
    @Environment(\.dismiss) private var dismiss

    @State private var editing: SSHTarget?
    @State private var isCreating = false
    @State private var pendingDelete: SSHTarget?
    @State private var errorText: String?

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 8) {
                Text("SSH 目标")
                    .font(.system(size: 15, weight: .bold))
                Text("定义一次，挂载里可直接复用；修改在下次挂载时生效")
                    .font(.system(size: 11))
                    .foregroundStyle(.secondary)
                Spacer()
                Button {
                    isCreating = true
                } label: {
                    Label("新建目标", systemImage: "plus")
                }
            }
            .padding(16)

            Divider()

            if let message = errorText ?? store.targetsError {
                Text(message).foregroundStyle(.red).padding(.horizontal, 16)
            }

            if store.targets.isEmpty {
                VStack(spacing: 6) {
                    Text("还没有 SSH 目标")
                        .foregroundStyle(.secondary)
                    Text("新建后，挂载编辑页的「SSH 目标」下拉里就能直接选")
                        .font(.system(size: 11))
                        .foregroundStyle(.secondary)
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity)
            } else {
                Table(store.targets) {
                    TableColumn("名称") { target in
                        Text(target.name).fontWeight(.medium)
                    }
                    .width(min: 120, ideal: 160)
                    TableColumn("SSH") { target in
                        Text(target.displayTarget)
                    }
                    .width(min: 180, ideal: 220)
                    TableColumn("私钥") { target in
                        Text(target.identity ?? "-")
                    }
                    .width(min: 140, ideal: 200)
                    TableColumn("操作") { target in
                        HStack(spacing: 12) {
                            Button("编辑") { editing = target }
                                .buttonStyle(.link)
                            Button("删除") { pendingDelete = target }
                                .buttonStyle(.link)
                                .foregroundStyle(.red)
                        }
                    }
                    .width(min: 110, ideal: 130)
                }
            }

            Divider()
            HStack {
                Spacer()
                Button("关闭") { dismiss() }
                    .keyboardShortcut(.cancelAction)
            }
            .padding(12)
        }
        .frame(width: 760, height: 460)
        .sheet(isPresented: $isCreating) {
            TargetEditSheet(target: nil)
                .environmentObject(store)
        }
        .sheet(item: $editing) { target in
            TargetEditSheet(target: target)
                .environmentObject(store)
        }
        .alert("删除 SSH 目标", isPresented: deleteBinding) {
            Button("删除", role: .destructive) {
                if let target = pendingDelete {
                    do {
                        try store.removeTarget(named: target.name)
                        errorText = nil
                    } catch {
                        errorText = error.localizedDescription
                    }
                }
                pendingDelete = nil
            }
            Button("取消", role: .cancel) { pendingDelete = nil }
        } message: {
            Text("仍被挂载引用时会被拒绝，需要先把引用它的挂载改成别的目标。")
        }
    }

    private var deleteBinding: Binding<Bool> {
        Binding(get: { pendingDelete != nil }, set: { if !$0 { pendingDelete = nil } })
    }
}

struct TargetEditSheet: View {
    @EnvironmentObject private var store: Store
    @Environment(\.dismiss) private var dismiss

    let original: SSHTarget?
    @State private var name: String
    @State private var target: String
    @State private var port: String
    @State private var identity: String
    @State private var options: String
    @State private var errorText: String?

    init(target: SSHTarget?) {
        original = target
        _name = State(initialValue: target?.name ?? "")
        _target = State(initialValue: target?.target ?? "")
        _port = State(initialValue: target?.port.map(String.init) ?? "")
        _identity = State(initialValue: target?.identity ?? "")
        _options = State(initialValue: target?.extraOptions.joined(separator: ", ") ?? "")
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            Text(original == nil ? "新建 SSH 目标" : "编辑 SSH 目标")
                .font(.headline)
            field("名称", text: $name, hint: "如 hhdev；创建后名称不可修改")
                .disabled(original != nil)
            field("SSH", text: $target, hint: "user@host 或 ~/.ssh/config 别名；端口在下方单独填写")
            field("端口", text: $port, hint: "留空遵循 SSH config，未配置时使用 22")
            field("私钥", text: $identity, hint: "可留空，例如 ~/.ssh/id_rsa")
            field("额外选项", text: $options, hint: "sshfs/SSH 的 -o 选项，逗号分隔，如 ProxyJump=bastion")
            Text("保存不打断现有挂载；引用此目标的挂载在下次挂载时使用新配置。")
                .font(.caption).foregroundStyle(.secondary)
            if let errorText { Text(errorText).foregroundStyle(.red).font(.caption) }
            HStack {
                Spacer()
                Button("取消") { dismiss() }.keyboardShortcut(.cancelAction)
                Button("保存") { save() }.keyboardShortcut(.defaultAction)
            }
        }
        .padding(20)
        .frame(width: 520)
    }

    private func field(_ title: String, text: Binding<String>, hint: String) -> some View {
        VStack(alignment: .leading, spacing: 3) {
            Text(title).font(.caption)
            TextField("", text: text).textFieldStyle(.roundedBorder)
            Text(hint).font(.caption2).foregroundStyle(.secondary)
        }
    }

    private func save() {
        let portText = port.trimmingCharacters(in: .whitespacesAndNewlines)
        guard portText.isEmpty || Int(portText) != nil else {
            errorText = "端口必须是数字"
            return
        }
        let key = identity.trimmingCharacters(in: .whitespacesAndNewlines)
        let spec = SSHTarget(
            name: name.trimmingCharacters(in: .whitespacesAndNewlines),
            target: target.trimmingCharacters(in: .whitespacesAndNewlines),
            port: Int(portText), identity: key.isEmpty ? nil : key,
            extraOptions: options.split(separator: ",").map { $0.trimmingCharacters(in: .whitespaces) }
                .filter { !$0.isEmpty }
        )
        do {
            try store.saveTarget(spec, isNew: original == nil)
            dismiss()
        } catch {
            errorText = error.localizedDescription
        }
    }
}
