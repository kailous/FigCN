import Foundation

struct PromptUpdate: Decodable {
    let version: String
    let template: String?
    let fetch: Bool
    let pinned: Bool
    let canRollback: Bool

    static func run(_ action: String) async throws -> Self {
        try await Task.detached {
            var args = ["prompt", action]
            let file = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
            defer { try? FileManager.default.removeItem(at: file) }
            if action == "install" {
                let url = URL(string: "https://figcn.rainforest.org.cn/prompts/manifest.json")!
                let request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 15)
                let (bytes, response) = try await URLSession.shared.bytes(for: request)
                guard response.url == url, (response as? HTTPURLResponse)?.statusCode == 200 else {
                    throw URLError(.badServerResponse)
                }
                var data = Data()
                for try await byte in bytes {
                    guard data.count < 131072 else { throw URLError(.dataLengthExceedsMaximum) }
                    data.append(byte)
                }
                try data.write(to: file, options: .atomic)
                args.append(file.path)
            }
            let output = try CoreProcessManager.runOneShot(args)
            return try JSONDecoder().decode(Self.self, from: Data(output.utf8))
        }.value
    }
}

extension AppState {
    func refreshPrompt(_ action: String = "auto") {
        guard !promptBusy else { return }
        promptBusy = true
        Task {
            defer { promptBusy = false }
            do {
                let local = try await PromptUpdate.run(action)
                prompt = local
                if local.fetch {
                    promptNote = "检查中…"
                    prompt = try await PromptUpdate.run("install")
                    promptNote = prompt?.version == local.version ? "已是最新版本" : "已更新"
                } else if local.pinned {
                    promptNote = "已回退，自动更新暂停"
                } else if promptNote.isEmpty {
                    promptNote = local.template == nil ? "内置版本" : "本地缓存"
                }
            } catch {
                promptNote = action == "rollback" ? "回退失败，保留当前版本" :
                    (action == "auto" ? (prompt?.template == nil ? "内置版本" : "本地缓存") : "检查失败，保留当前版本")
            }
        }
    }
}
