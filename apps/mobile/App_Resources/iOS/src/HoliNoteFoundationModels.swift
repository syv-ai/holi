import Foundation
import FoundationModels

@Generable
private struct HoliReadArguments {}

@Generable
private struct HoliSearchArguments {
  var query: String
}

@Generable
private struct HoliProposeArguments {
  var replacement: String
}

@MainActor
private final class HoliNoteToolBridge {
  let requestId = UUID().uuidString
  var callback: ((String) -> Void)?
  var responses: [String: CheckedContinuation<String, Never>] = [:]
  var cancelled = false

  func invoke(_ kind: String, _ input: String) async throws -> String {
    try Task.checkCancellation()
    let toolId = UUID().uuidString
    return await withCheckedContinuation { continuation in
      guard !cancelled else { continuation.resume(returning: "{}"); return }
      responses[toolId] = continuation
      let event = ["requestId": requestId, "kind": "tool", "toolId": toolId, "input": input]
      guard let data = try? JSONSerialization.data(withJSONObject: event),
            let json = String(data: data, encoding: .utf8) else {
        responses.removeValue(forKey: toolId)?.resume(returning: "{}")
        return
      }
      callback?(json)
    }
  }

  func cancel() {
    cancelled = true
    let pending = responses.values
    responses.removeAll()
    pending.forEach { $0.resume(returning: "{}") }
  }
}

private struct HoliReadTool: Tool {
  let name = "read_note"
  let description = "Read the current target note."
  let bridge: HoliNoteToolBridge
  typealias Arguments = HoliReadArguments
  @MainActor func call(arguments: Arguments) async throws -> String {
    try await bridge.invoke("read", "{\"kind\":\"read\"}")
  }
}

private struct HoliSearchTool: Tool {
  let name = "search_note"
  let description = "Search the current vault for relevant notes."
  let bridge: HoliNoteToolBridge
  typealias Arguments = HoliSearchArguments
  @MainActor func call(arguments: Arguments) async throws -> String {
    let value = try JSONSerialization.data(withJSONObject: ["kind": "search", "query": arguments.query])
    return try await bridge.invoke("search", String(decoding: value, as: UTF8.self))
  }
}

private struct HoliProposeTool: Tool {
  let name = "propose_note_edit"
  let description = "Propose replacement text for the current note."
  let bridge: HoliNoteToolBridge
  typealias Arguments = HoliProposeArguments
  @MainActor func call(arguments: Arguments) async throws -> String {
    let value = try JSONSerialization.data(withJSONObject: ["kind": "propose", "replacement": arguments.replacement])
    return try await bridge.invoke("propose", String(decoding: value, as: UTF8.self))
  }
}

@objc(HoliFoundationModelsNoteSession)
public final class HoliFoundationModelsNoteSession: NSObject, @unchecked Sendable {
  private let lock = NSLock()
  private var disposed = false
  private var active: HoliFoundationModelsNoteRequest?

  @objc(startNotePrompt:callback:)
  public func startNotePromptCallback(_ prompt: String, callback: @escaping (String) -> Void) -> HoliFoundationModelsNoteRequest {
    let request = HoliFoundationModelsNoteRequest(owner: self, prompt: prompt, callback: callback)
    let accepted = lock.withLock {
      guard !disposed, active == nil else { return false }
      active = request
      return true
    }
    if !accepted {
      request.emit(["kind": "error", "code": disposed ? "session-disposed" : "session-busy"])
    } else {
      DispatchQueue.main.async { request.start() }
    }
    return request
  }

  fileprivate func release(_ request: HoliFoundationModelsNoteRequest) {
    lock.withLock { if active === request { active = nil } }
  }

  @objc(dispose)
  public func dispose() {
    let request = lock.withLock { () -> HoliFoundationModelsNoteRequest? in
      guard !disposed else { return nil }
      disposed = true
      return active
    }
    request?.cancel()
  }
}

@objc(HoliFoundationModelsNoteRequest)
public final class HoliFoundationModelsNoteRequest: NSObject, @unchecked Sendable {
  @objc public let requestId = UUID().uuidString
  private weak var owner: HoliFoundationModelsNoteSession?
  private let lock = NSLock()
  private let prompt: String
  private var callback: ((String) -> Void)?
  private var task: Task<Void, Never>?
  private var bridge: HoliNoteToolBridge?
  private var cancelled = false

  fileprivate init(owner: HoliFoundationModelsNoteSession, prompt: String, callback: @escaping (String) -> Void) {
    self.owner = owner
    self.prompt = prompt
    self.callback = callback
  }

  @MainActor fileprivate func start() {
    guard !prompt.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
      emit(["kind": "error", "code": "blank-prompt"])
      return
    }
    #if targetEnvironment(simulator)
    emit(["kind": "error", "code": "simulator-inference-unavailable"])
    return
    #else
    let reason = HoliFoundationModels.availabilityReason()
    guard reason == "available" else {
      emit(["kind": "error", "code": "unavailable", "reason": reason])
      return
    }
    let bridge = HoliNoteToolBridge()
    bridge.callback = { [weak self] value in self?.deliver(value) }
    self.bridge = bridge
    let requestPrompt = prompt
    let task = Task { @MainActor [weak self, bridge] in
      do {
        let session = LanguageModelSession(model: SystemLanguageModel.default, tools: [HoliReadTool(bridge: bridge), HoliSearchTool(bridge: bridge), HoliProposeTool(bridge: bridge)])
        var text = ""
        for try await part in session.streamResponse(to: requestPrompt) {
          try Task.checkCancellation()
          text = part.content
          self?.emit(["kind": "snapshot", "text": text])
        }
        self?.emit(["kind": "complete", "text": text])
      } catch is CancellationError {
        self?.emit(["kind": "cancelled"])
      } catch {
        self?.emit(["kind": "error", "code": "generation-failed"])
      }
    }
    self.task = task
    #endif
  }

  @objc(respondTool:result:)
  public func respondTool(_ toolId: String, result: String) {
    guard bridge != nil else { return }
    Task { @MainActor [bridge] in
      bridge?.responses.removeValue(forKey: toolId)?.resume(returning: result)
    }
  }

  @objc(cancel)
  public func cancel() {
    let running = lock.withLock { () -> Task<Void, Never>? in
      guard !cancelled else { return nil }
      cancelled = true
      return task
    }
    running?.cancel()
    if let bridge { Task { @MainActor in bridge.cancel() } }
    emit(["kind": "cancelled"])
  }

  private func deliver(_ value: String) {
    guard let data = value.data(using: .utf8),
          let event = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
          let toolId = event["toolId"] as? String else { return }
    Task { @MainActor [weak self] in
      guard let self, let json = ["requestId": requestId, "kind": "tool", "toolId": toolId, "input": event["input"] ?? "{}"].jsonString else { return }
      callback?(json)
    }
  }

  fileprivate func emit(_ fields: [String: Any]) {
    var event = fields
    event["requestId"] = requestId
    guard let json = event.jsonString else { return }
    let terminal = fields["kind"] as? String != "snapshot" && fields["kind"] as? String != "tool"
    DispatchQueue.main.async { [weak self] in
      guard let self else { return }
      let listener = self.lock.withLock { () -> ((String) -> Void)? in
        let listener = self.callback
        if terminal { self.callback = nil }
        return listener
      }
      listener?(json)
      if terminal { self.owner?.release(self) }
    }
  }
}

private extension Dictionary where Key == String, Value == Any {
  var jsonString: String? {
    guard JSONSerialization.isValidJSONObject(self),
          let data = try? JSONSerialization.data(withJSONObject: self) else { return nil }
    return String(data: data, encoding: .utf8)
  }
}
