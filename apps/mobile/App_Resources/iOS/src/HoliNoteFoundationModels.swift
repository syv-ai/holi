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
  var requestId = ""
  var callback: ((String) -> Void)?
  var responses: [String: CheckedContinuation<String, Never>] = [:]
  var cancelled = false

  func bind(requestId: String, callback: @escaping (String) -> Void) {
    self.requestId = requestId
    self.callback = callback
    cancelled = false
  }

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
  let description = "Read only the current note or selected passage."
  let bridge: HoliNoteToolBridge
  typealias Arguments = HoliReadArguments
  @MainActor func call(arguments: Arguments) async throws -> String {
    try await bridge.invoke("read", "{\"kind\":\"read\"}")
  }
}

private struct HoliSearchTool: Tool {
  let name = "search_note"
  let description = "Search the current note or selected passage for relevant text."
  let bridge: HoliNoteToolBridge
  typealias Arguments = HoliSearchArguments
  @MainActor func call(arguments: Arguments) async throws -> String {
    let value = try JSONSerialization.data(withJSONObject: ["kind": "search", "query": arguments.query])
    return try await bridge.invoke("search", String(decoding: value, as: UTF8.self))
  }
}

private struct HoliProposeTool: Tool {
  let name = "propose_note_edit"
  let description = "Propose the revised text for only the supplied passage. Omit source references."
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
  @MainActor private var toolBridge: HoliNoteToolBridge?
  @MainActor private var modelSession: LanguageModelSession?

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

  @MainActor fileprivate func generation(for request: HoliFoundationModelsNoteRequest) -> (LanguageModelSession, HoliNoteToolBridge)? {
    guard lock.withLock({ active === request && !disposed && !request.isCancelled }) else { return nil }
    let bridge: HoliNoteToolBridge
    if let toolBridge { bridge = toolBridge }
    else {
      bridge = HoliNoteToolBridge()
      toolBridge = bridge
    }
    bridge.bind(requestId: request.requestId) { [weak request] value in request?.deliver(value) }
    let model: LanguageModelSession
    if let modelSession { model = modelSession }
    else {
      model = LanguageModelSession(model: SystemLanguageModel.default, tools: [HoliReadTool(bridge: bridge), HoliSearchTool(bridge: bridge), HoliProposeTool(bridge: bridge)], instructions: "You are a note editor. Use tools only when needed. Never repeat a tool call. Use propose_note_edit exactly once when asked to improve the passage. Then acknowledge the proposal briefly.")
      modelSession = model
    }
    return (model, bridge)
  }

  @MainActor fileprivate func invalidate() {
    modelSession = nil
    toolBridge?.cancel()
    toolBridge = nil
  }

  @objc(dispose)
  public func dispose() {
    let request = lock.withLock { () -> HoliFoundationModelsNoteRequest? in
      guard !disposed else { return nil }
      disposed = true
      return active
    }
    request?.cancel()
    Task { @MainActor [weak self] in self?.invalidate() }
  }
}

@objc(HoliFoundationModelsNoteRequest)
public final class HoliFoundationModelsNoteRequest: NSObject, @unchecked Sendable {
  @objc public let requestId = UUID().uuidString
  private var owner: HoliFoundationModelsNoteSession?
  private let lock = NSLock()
  private let prompt: String
  private var callback: ((String) -> Void)?
  private var task: Task<Void, Never>?
  private var bridge: HoliNoteToolBridge?
  private var cancelled = false
  private var started = false

  fileprivate init(owner: HoliFoundationModelsNoteSession, prompt: String, callback: @escaping (String) -> Void) {
    self.owner = owner
    self.prompt = prompt
    self.callback = callback
  }

  @MainActor fileprivate func start() {
    let mayStart = lock.withLock { () -> Bool in
      guard !cancelled, callback != nil, !started else { return false }
      started = true
      return true
    }
    guard mayStart else { return }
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
    guard let owner, let (session, bridge) = owner.generation(for: self) else { return }
    self.bridge = bridge
    let requestPrompt = prompt
    let task = Task { @MainActor [self, session] in
      do {
        try Task.checkCancellation()
        var text = ""
        for try await part in session.streamResponse(to: requestPrompt) {
          try Task.checkCancellation()
          text = part.content
          emit(["kind": "snapshot", "text": text])
        }
        try Task.checkCancellation()
        emit(["kind": "complete", "text": text])
      } catch is CancellationError {
        emit(["kind": "cancelled"])
      } catch {
        emit(["kind": "error", "code": "generation-failed"])
      }
    }
    let installed = lock.withLock { () -> Bool in
      guard !cancelled, callback != nil else { return false }
      self.task = task
      return true
    }
    if !installed { task.cancel() }
    #endif
  }

  @objc(respondTool:result:)
  public func respondToolResult(_ toolId: String, result: String) {
    guard let bridge else { return }
    Task { @MainActor [bridge] in
      bridge.responses.removeValue(forKey: toolId)?.resume(returning: result)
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
    Task { @MainActor [weak owner] in owner?.invalidate() }
    emit(["kind": "cancelled"])
  }

  fileprivate var isCancelled: Bool { lock.withLock { cancelled } }

  fileprivate func deliver(_ value: String) {
    guard !isCancelled,
          let data = value.data(using: .utf8),
          let event = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
          event["requestId"] as? String == requestId,
          event["kind"] as? String == "tool",
          let toolId = event["toolId"] as? String,
          let input = event["input"] as? String else { return }
    Task { @MainActor [self] in
      guard !isCancelled, let json = ["requestId": requestId, "kind": "tool", "toolId": toolId, "input": input].jsonString else { return }
      callback?(json)
    }
  }

  fileprivate func emit(_ fields: [String: Any]) {
    var event = fields
    event["requestId"] = requestId
    guard let json = event.jsonString else { return }
    let terminal = fields["kind"] as? String != "snapshot" && fields["kind"] as? String != "tool"
    DispatchQueue.main.async { [self] in
      let listener = lock.withLock { () -> ((String) -> Void)? in
        guard callback != nil else { return nil }
        if cancelled && fields["kind"] as? String != "cancelled" { return nil }
        let listener = callback
        if terminal {
          callback = nil
          task = nil
          bridge = nil
        }
        return listener
      }
      if terminal { owner?.release(self); owner = nil }
      listener?(json)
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
