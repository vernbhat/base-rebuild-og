import AppKit
import Combine
import Foundation
import SwiftUI

@MainActor
final class CompanionModel: ObservableObject {
    @Published var projectURL: URL?
    @Published var status = "Choose the registered project copy to prepare the local build tools."
    @Published var isBusy = false
    @Published var isRunning = false

    private var server: Process?
    private let port = 8766

    init() {
        if let path = UserDefaults.standard.string(forKey: "projectPath") {
            projectURL = URL(fileURLWithPath: path, isDirectory: true)
        }
    }

    func chooseProject() {
        let panel = NSOpenPanel()
        panel.title = "Select the base-rebuild-og project copy"
        panel.prompt = "Use This Copy"
        panel.canChooseDirectories = true
        panel.canChooseFiles = false
        panel.allowsMultipleSelection = false
        if panel.runModal() == .OK, let url = panel.url {
            guard FileManager.default.fileExists(atPath: url.appendingPathComponent("web_server.py").path),
                  FileManager.default.fileExists(atPath: url.appendingPathComponent("web/index.html").path) else {
                status = "That folder does not contain web_server.py and web/index.html."
                return
            }
            projectURL = url
            UserDefaults.standard.set(url.path, forKey: "projectPath")
            status = "Project copy selected. Prepare tools once, then start the local editor."
        }
    }

    func prepareTools() {
        guard let projectURL else {
            status = "Select the project copy first."
            return
        }
        guard !isBusy else { return }
        isBusy = true
        status = "Preparing a private Python environment and Android platform tools…"
        Task.detached(priority: .userInitiated) {
            do {
                let adb = try await Self.prepareTools(in: projectURL)
                await MainActor.run {
                    self.isBusy = false
                    self.status = "Ready. Android platform tools installed locally at \(adb.deletingLastPathComponent().path)."
                }
            } catch {
                await MainActor.run {
                    self.isBusy = false
                    self.status = "Setup failed: \(error.localizedDescription)"
                }
            }
        }
    }

    func start() {
        guard let projectURL else {
            status = "Select the project copy first."
            return
        }
        guard !isRunning else { return }
        let python = projectURL.appendingPathComponent(".venv/bin/python")
        let serverScript = projectURL.appendingPathComponent("web_server.py")
        let adbDir = Self.platformToolsDirectory().appendingPathComponent("platform-tools")
        let ocrTool = Self.platformToolsDirectory().appendingPathComponent("ocr_levels")
        guard FileManager.default.isExecutableFile(atPath: python.path),
              FileManager.default.isExecutableFile(atPath: adbDir.appendingPathComponent("adb").path),
              FileManager.default.isExecutableFile(atPath: ocrTool.path) else {
            status = "Prepare local tools before starting. This keeps ADB and build controls on this Mac."
            return
        }

        let process = Process()
        process.executableURL = python
        process.arguments = [serverScript.path, String(port)]
        process.currentDirectoryURL = projectURL
        var env = ProcessInfo.processInfo.environment
        env["PATH"] = "\(adbDir.path):/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin"
        env["BASE_BUILD_OCR_BIN"] = ocrTool.path
        process.environment = env
        process.standardOutput = FileHandle.nullDevice
        process.standardError = FileHandle.nullDevice
        process.terminationHandler = { [weak self] child in
            Task { @MainActor in
                guard let self, self.server === child else { return }
                self.server = nil
                self.isRunning = false
                self.status = "Local editor stopped (exit \(child.terminationStatus))."
            }
        }
        do {
            try process.run()
            server = process
            isRunning = true
            status = "Local editor running on 127.0.0.1:\(port). ADB is reachable only from this Mac."
        } catch {
            status = "Could not start the local editor: \(error.localizedDescription)"
        }
    }

    func openEditor() {
        guard isRunning,
              let url = URL(string: "http://127.0.0.1:\(port)/") else {
            status = "Start the local editor first."
            return
        }
        NSWorkspace.shared.open(url)
    }

    func stop() {
        guard let server, server.isRunning else { return }
        server.terminate()
        status = "Stopping the local editor…"
    }

    private static func prepareTools(in project: URL) async throws -> URL {
        let fm = FileManager.default
        guard let python = ["/opt/homebrew/bin/python3", "/usr/local/bin/python3", "/usr/bin/python3"]
            .first(where: { fm.isExecutableFile(atPath: $0) }) else {
            throw CompanionError.message("Install Python 3 for macOS, then choose Prepare tools again.")
        }

        let venvPython = project.appendingPathComponent(".venv/bin/python")
        if !fm.isExecutableFile(atPath: venvPython.path) {
            try run(python, ["-m", "venv", project.appendingPathComponent(".venv").path], cwd: project)
        }
        try run(venvPython.path, [
            "-m", "pip", "install", "--disable-pip-version-check", "-r",
            project.appendingPathComponent("requirements.txt").path
        ], cwd: project)

        let tools = platformToolsDirectory()
        let platformTools = tools.appendingPathComponent("platform-tools")
        let adb = platformTools.appendingPathComponent("adb")
        try fm.createDirectory(at: tools, withIntermediateDirectories: true)
        if !fm.isExecutableFile(atPath: adb.path) {
            let (archive, _) = try await URLSession.shared.download(
                from: URL(string: "https://dl.google.com/android/repository/platform-tools-latest-darwin.zip")!
            )
            try fm.createDirectory(at: tools, withIntermediateDirectories: true)
            let destination = tools.appendingPathComponent("platform-tools.zip")
            if fm.fileExists(atPath: destination.path) { try fm.removeItem(at: destination) }
            try fm.moveItem(at: archive, to: destination)
            try run("/usr/bin/unzip", ["-q", "-o", destination.path, "-d", tools.path], cwd: tools)
            try? fm.removeItem(at: destination)
        }
        let ocr = tools.appendingPathComponent("ocr_levels")
        try run("/usr/bin/xcrun", [
            "swiftc", "-O", project.appendingPathComponent("ocr_levels.swift").path, "-o", ocr.path
        ], cwd: project)
        guard fm.isExecutableFile(atPath: adb.path) else {
            throw CompanionError.message("Android platform tools downloaded, but adb was not found in the archive.")
        }
        return adb
    }

    private static func platformToolsDirectory() -> URL {
        FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("BaseBuildCompanion", isDirectory: true)
    }

    private static func run(_ executable: String, _ arguments: [String], cwd: URL) throws {
        let process = Process()
        process.executableURL = URL(fileURLWithPath: executable)
        process.arguments = arguments
        process.currentDirectoryURL = cwd
        let outputURL = FileManager.default.temporaryDirectory
            .appendingPathComponent("base-build-setup-\(UUID().uuidString).log")
        guard FileManager.default.createFile(atPath: outputURL.path, contents: nil) else {
            throw CompanionError.message("Could not create a temporary setup log.")
        }
        let output = try FileHandle(forWritingTo: outputURL)
        defer {
            try? output.close()
            try? FileManager.default.removeItem(at: outputURL)
        }
        process.standardOutput = output
        process.standardError = output
        try process.run()
        process.waitUntilExit()
        guard process.terminationStatus == 0 else {
            try output.close()
            let data = try Data(contentsOf: outputURL)
            let detail = String(data: data, encoding: .utf8)?.trimmingCharacters(in: .whitespacesAndNewlines)
            let message = detail.flatMap { $0.isEmpty ? nil : $0 }
                ?? "\(URL(fileURLWithPath: executable).lastPathComponent) exited \(process.terminationStatus)."
            throw CompanionError.message(message)
        }
    }
}

enum CompanionError: LocalizedError {
    case message(String)
    var errorDescription: String? {
        if case let .message(value) = self { return value }
        return nil
    }
}

struct CompanionView: View {
    @StateObject private var model = CompanionModel()

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            Text("base build companion")
                .font(.largeTitle.bold())
            Text("Phone automation runs only on this Mac. The hosted editor and public API never receive ADB access.")
                .foregroundStyle(.secondary)
            HStack {
                Button("Choose project copy…", action: model.chooseProject)
                if let projectURL = model.projectURL {
                    Text(projectURL.path)
                        .font(.caption)
                        .lineLimit(1)
                        .truncationMode(.middle)
                        .foregroundStyle(.secondary)
                }
            }
            HStack {
                Button("Prepare local tools", action: model.prepareTools)
                    .disabled(model.isBusy || model.projectURL == nil)
                Button("Start local editor", action: model.start)
                    .disabled(model.isRunning || model.isBusy)
                Button("Open editor", action: model.openEditor)
                    .disabled(!model.isRunning)
                Button("Stop", action: model.stop)
                    .disabled(!model.isRunning)
            }
            GroupBox("Connect Android") {
                VStack(alignment: .leading, spacing: 7) {
                    Text("USB: enable Developer options → USB debugging, connect the phone, and accept its authorization prompt.")
                    Text("Wi-Fi (Android 11+): Developer options → Wireless debugging → Pair device with pairing code. Enter that pairing IP:port and code in the local editor, then connect using the separate IP:port shown on the Wireless debugging screen.")
                    Text("Keep the phone in Clash of Clans Village Edit Mode, landscape, fully zoomed out. Verify the preview before starting a build.")
                }
                .font(.callout)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.vertical, 4)
            }
            Text(model.status)
                .font(.callout)
                .textSelection(.enabled)
                .frame(maxWidth: .infinity, alignment: .leading)
            Spacer(minLength: 0)
        }
        .padding(22)
        .frame(minWidth: 650, minHeight: 420)
        .onDisappear { model.stop() }
    }
}

@main
struct BaseBuildCompanion: App {
    var body: some Scene {
        WindowGroup {
            CompanionView()
        }
    }
}
