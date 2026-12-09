import AppKit
import ServiceManagement
import SwiftUI

private let service = SMAppService.agent(plistName: "xin.dwy520ryj.magpiemobile.bridge.plist")

@main
struct MagpieMobileSetup: App {
    init() {
        if CommandLine.arguments.contains("--agent") {
            guard let resources = Bundle.main.resourceURL else { exit(EXIT_FAILURE) }
            let bun = resources.appendingPathComponent("bun").path
            var arguments: [UnsafeMutablePointer<CChar>?] = [
                bun, "--no-env-file", resources.appendingPathComponent("bridge-agent.js").path
            ].map { strdup($0) }
            arguments.append(nil)
            bun.withCString { executable in
                arguments.withUnsafeMutableBufferPointer { buffer in
                    _ = execv(executable, buffer.baseAddress!)
                }
            }
            exit(EXIT_FAILURE)
        }
    }

    var body: some Scene {
        WindowGroup("Magpie Mobile 安装助手") {
            SetupView()
        }
        .windowResizability(.contentSize)
    }
}

private struct SetupView: View {
    @State private var message = "安装独立后台桥接。Magpie 重载其他插件时，手机仍可保持连接。"
    @State private var installing = false
    @State private var needsApproval = false
    @State private var installed = false

    private var magpie: URL? {
        NSWorkspace.shared.urlForApplication(withBundleIdentifier: "com.yetone.magpie")
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            Text("安装 Magpie Mobile")
                .font(.title2.bold())
            Text(message)
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityLabel(message)
            HStack(spacing: 12) {
                if installing { ProgressView().controlSize(.small).accessibilityLabel("正在安装") }
                Spacer()
                if needsApproval {
                    Button("打开系统设置") { SMAppService.openSystemSettingsLoginItems() }
                }
                if installed {
                    Button("打开 Magpie") {
                        if let magpie { NSWorkspace.shared.open(magpie) }
                    }
                    .keyboardShortcut(.defaultAction)
                } else {
                    Button(needsApproval ? "继续安装" : "安装或升级", action: install)
                        .keyboardShortcut(.defaultAction)
                        .disabled(installing)
                }
            }
        }
        .padding(24)
        .frame(width: 460)
    }

    private func install() {
        guard let magpie, let resources = Bundle.main.resourceURL else {
            message = "请先安装并打开 Magpie，再继续安装。"
            return
        }
        do {
            if service.status == .notRegistered || service.status == .notFound {
                try service.register()
            }
        } catch {
            if service.status != .requiresApproval {
                message = "后台服务注册失败。请检查系统设置中的后台运行权限。"
                return
            }
        }
        if service.status == .requiresApproval {
            needsApproval = true
            message = "请在系统设置的「登录项与扩展」中允许 Magpie Mobile 在后台运行，然后继续安装。"
            return
        }
        guard service.status == .enabled else {
            message = "macOS 未能启动后台桥接。请重新打开安装助手再试。"
            return
        }
        needsApproval = false
        installing = true
        message = "正在安装并验证绑定页和已有配对。"
        let installer = Process()
        let output = Pipe()
        installer.executableURL = resources.appendingPathComponent("bun")
        installer.arguments = [
            "--no-env-file", resources.appendingPathComponent("bridge-install.js").path,
            resources.appendingPathComponent("plugin").path,
            magpie.appendingPathComponent("Contents/MacOS/magpie").path
        ]
        installer.standardOutput = output
        installer.standardError = output
        installer.terminationHandler = { child in
            let text = String(decoding: output.fileHandleForReading.readDataToEndOfFile(), as: UTF8.self)
                .trimmingCharacters(in: .whitespacesAndNewlines)
            DispatchQueue.main.async {
                installing = false
                installed = child.terminationStatus == 0
                message = text.isEmpty ? (installed ? "安装完成。" : "安装失败，请检查 Magpie 是否已启动。") : text
            }
        }
        do { try installer.run() }
        catch {
            installing = false
            message = "无法启动安装程序，请重新安装这个安装包。"
        }
    }
}
