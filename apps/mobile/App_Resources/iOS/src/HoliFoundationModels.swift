import Foundation
import FoundationModels

@MainActor
protocol HoliTextGeneration: AnyObject {
  func respond(to prompt: String, snapshot: @escaping (String) -> Void) async throws -> String
}

@MainActor
private final class HoliSystemTextGeneration: HoliTextGeneration {
  private let session = LanguageModelSession(model: SystemLanguageModel.default, tools: [])

  func respond(to prompt: String, snapshot: @escaping (String) -> Void) async throws -> String {
    var text = ""
    for try await value in session.streamResponse(to: prompt) {
      try Task.checkCancellation()
      text = value.content
      snapshot(text)
    }
    return text
  }
}

@objc(HoliFoundationModels)
public final class HoliFoundationModels: NSObject {
  static var textSessionFactory: () -> HoliFoundationModelsTextSession = { HoliFoundationModelsTextSession() }
  @objc(availabilityReason)
  public class func availabilityReason() -> String {
    switch SystemLanguageModel.default.availability {
    case .available:
      return "available"
    case .unavailable(.deviceNotEligible):
      return "device-not-eligible"
    case .unavailable(.appleIntelligenceNotEnabled):
      return "apple-intelligence-not-enabled"
    case .unavailable(.modelNotReady):
      return "model-not-ready"
    @unknown default:
      return "unknown"
    }
  }

  @objc(createTextSession)
  public class func createTextSession() -> HoliFoundationModelsTextSession {
    textSessionFactory()
  }

  @objc(createNoteSession)
  public class func createNoteSession() -> HoliFoundationModelsNoteSession {
    HoliFoundationModelsNoteSession()
  }

  @objc(startTextPrompt:callback:)
  public class func startTextPromptCallback(_ prompt: String, callback: @escaping (String) -> Void) -> HoliFoundationModelsRequest {
    createTextSession().startTextPromptCallback(prompt, callback: callback)
  }
}

@objc(HoliFoundationModelsTextSession)
public final class HoliFoundationModelsTextSession: NSObject, @unchecked Sendable {
  fileprivate let lock = NSLock()
  private var disposed = false
  private var active: HoliFoundationModelsRequest?
  private var generation: (any HoliTextGeneration)?
  private let factory: @MainActor () -> any HoliTextGeneration
  private let preflight: () -> (code: String, reason: String?)?
  fileprivate let enqueue: (@escaping @Sendable () -> Void) -> Void

  public override convenience init() {
    self.init(factory: { HoliSystemTextGeneration() }, preflight: {
      #if targetEnvironment(simulator)
      return ("simulator-inference-unavailable", nil)
      #else
      let reason = HoliFoundationModels.availabilityReason()
      return reason == "available" ? nil : ("unavailable", reason)
      #endif
    })
  }

  init(
    factory: @escaping @MainActor () -> any HoliTextGeneration,
    preflight: @escaping () -> (code: String, reason: String?)? = { nil },
    enqueue: @escaping (@escaping @Sendable () -> Void) -> Void = { DispatchQueue.main.async(execute: $0) }
  ) {
    self.factory = factory
    self.preflight = preflight
    self.enqueue = enqueue
    super.init()
  }

  @objc(startTextPrompt:callback:)
  public func startTextPromptCallback(_ prompt: String, callback: @escaping (String) -> Void) -> HoliFoundationModelsRequest {
    let request = HoliFoundationModelsRequest(owner: self, callback: callback)
    let rejection: String? = lock.withLock {
      if disposed { return "session-disposed" }
      if active != nil { return "session-busy" }
      active = request
      return nil
    }
    if let rejection {
      request.emit(kind: "error", code: rejection)
    } else {
      enqueue { [request] in request.start(prompt: prompt) }
    }
    return request
  }

  @MainActor
  fileprivate func start(_ request: HoliFoundationModelsRequest, prompt: String) {
    guard lock.withLock({ active === request && !disposed && !request.cancelled }) else { return }
    guard !prompt.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
      request.emit(kind: "error", code: "blank-prompt")
      return
    }
    if let refusal = preflight() {
      request.emit(kind: "error", code: refusal.code, reason: refusal.reason)
      return
    }
    guard let adapter = lock.withLock({ () -> (any HoliTextGeneration)? in
      guard active === request && !disposed && !request.cancelled else { return nil }
      if generation == nil { generation = factory() }
      return generation
    }) else { return }
    let task = Task { @MainActor [request, adapter] in
      do {
        try Task.checkCancellation()
        let text = try await adapter.respond(to: prompt) { request.emit(kind: "snapshot", text: $0) }
        try Task.checkCancellation()
        request.emit(kind: "complete", text: text)
      } catch is CancellationError {
        request.cancel()
      } catch {
        request.emit(kind: "error", code: "generation-failed")
      }
    }
    let installed = lock.withLock {
      guard request.callback != nil && !request.cancelled else { return false }
      request.task = task
      return true
    }
    if !installed { task.cancel() }
  }

  fileprivate func closeLocked(_ request: HoliFoundationModelsRequest) {
    guard active === request else { return }
    disposed = true
    generation = nil
  }

  fileprivate func commitLocked(_ request: HoliFoundationModelsRequest, code: String?) {
    guard active === request else { return }
    if code == "generation-failed" { closeLocked(request) }
    active = nil
  }

  @objc(dispose)
  public func dispose() {
    let result = lock.withLock { () -> (HoliFoundationModelsRequest?, Task<Void, Never>?) in
      guard !disposed else { return (nil, nil) }
      disposed = true
      generation = nil
      guard let active else { return (nil, nil) }
      let cancellation = active.cancelLocked()
      return (cancellation.0 ? active : nil, cancellation.1)
    }
    result.1?.cancel()
    result.0?.emit(kind: "cancelled")
  }
}

@objc(HoliFoundationModelsRequest)
public final class HoliFoundationModelsRequest: NSObject, @unchecked Sendable {
  @objc public let requestId = UUID().uuidString
  private let lock: NSLock
  private var owner: HoliFoundationModelsTextSession?
  private let enqueue: (@escaping @Sendable () -> Void) -> Void
  fileprivate var task: Task<Void, Never>?
  fileprivate var callback: ((String) -> Void)?
  fileprivate var cancelled = false

  fileprivate init(owner: HoliFoundationModelsTextSession, callback: @escaping (String) -> Void) {
    self.owner = owner
    self.lock = owner.lock
    self.enqueue = owner.enqueue
    self.callback = callback
    super.init()
  }

  fileprivate func start(prompt: String) {
    let session = lock.withLock { callback != nil && !cancelled ? owner : nil }
    MainActor.assumeIsolated { session?.start(self, prompt: prompt) }
  }

  @objc(cancel)
  public func cancel() {
    let result = lock.withLock { cancelLocked() }
    result.1?.cancel()
    if result.0 { emit(kind: "cancelled") }
  }

  fileprivate func cancelLocked() -> (Bool, Task<Void, Never>?) {
    guard callback != nil, !cancelled else { return (false, nil) }
    cancelled = true
    owner?.closeLocked(self)
    let running = task
    task = nil
    return (true, running)
  }

  fileprivate func emit(kind: String, text: String? = nil, code: String? = nil, reason: String? = nil) {
    var event = ["requestId": requestId, "kind": kind]
    event["text"] = text
    event["code"] = code
    event["reason"] = reason
    guard let data = try? JSONSerialization.data(withJSONObject: event),
          let json = String(data: data, encoding: .utf8) else { return }
    enqueue { [self] in
      let deliver: ((String) -> Void)? = lock.withLock {
        guard let callback, !cancelled || kind == "cancelled" else { return nil }
        if kind != "snapshot" {
          owner?.commitLocked(self, code: code)
          owner = nil
          self.callback = nil
          task = nil
        }
        return callback
      }
      deliver?(json)
    }
  }
}
