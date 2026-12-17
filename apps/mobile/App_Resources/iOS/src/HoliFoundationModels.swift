import Foundation
import FoundationModels

@objc(HoliFoundationModels)
public final class HoliFoundationModels: NSObject {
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

  @objc(startTextPrompt:callback:)
  public class func startTextPromptCallback(_ prompt: String, callback: @escaping (String) -> Void) -> HoliFoundationModelsRequest {
    let request = HoliFoundationModelsRequest(callback: callback)
    DispatchQueue.main.async { request.start(prompt: prompt) }
    return request
  }
}

@objc(HoliFoundationModelsRequest)
public final class HoliFoundationModelsRequest: NSObject, @unchecked Sendable {
  @objc public let requestId = UUID().uuidString
  private let lock = NSLock()
  private var task: Task<Void, Never>?
  private var callback: ((String) -> Void)?
  private var cancelled = false

  init(callback: @escaping (String) -> Void) {
    self.callback = callback
    super.init()
  }

  @objc(cancel)
  public func cancel() {
    let shouldDeliver = lock.withLock {
      guard callback != nil, !cancelled else { return false }
      cancelled = true
      task?.cancel()
      return true
    }
    if shouldDeliver { emit(kind: "cancelled") }
  }

  fileprivate func start(prompt: String) {
    guard lock.withLock({ callback != nil && !cancelled }) else { return }
    guard !prompt.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
      emit(kind: "error", code: "blank-prompt")
      return
    }
    #if targetEnvironment(simulator)
    emit(kind: "error", code: "simulator-inference-unavailable")
    #else
    guard case .available = SystemLanguageModel.default.availability else {
      emit(kind: "error", code: "unavailable", reason: HoliFoundationModels.availabilityReason())
      return
    }
    let generation = Task { @MainActor in
      do {
        try Task.checkCancellation()
        let session = LanguageModelSession(model: SystemLanguageModel.default, tools: [])
        let stream = session.streamResponse(to: prompt)
        var text = ""
        for try await snapshot in stream {
          try Task.checkCancellation()
          text = snapshot.content
          self.emit(kind: "snapshot", text: text)
        }
        try Task.checkCancellation()
        self.emit(kind: "complete", text: text)
      } catch is CancellationError {
        self.cancel()
      } catch {
        self.emit(kind: "error", code: "generation-failed")
      }
    }
    lock.withLock {
      if cancelled || callback == nil { generation.cancel() }
      else { task = generation }
    }
    #endif
  }

  private func emit(kind: String, text: String? = nil, code: String? = nil, reason: String? = nil) {
    var event = ["requestId": requestId, "kind": kind]
    event["text"] = text
    event["code"] = code
    event["reason"] = reason
    guard let data = try? JSONSerialization.data(withJSONObject: event),
          let json = String(data: data, encoding: .utf8) else { return }
    DispatchQueue.main.async {
      let deliver: ((String) -> Void)? = self.lock.withLock {
        guard let callback = self.callback,
              !self.cancelled || kind == "cancelled" else { return nil }
        if kind != "snapshot" {
          self.callback = nil
          self.task = nil
        }
        return callback
      }
      deliver?(json)
    }
  }
}
