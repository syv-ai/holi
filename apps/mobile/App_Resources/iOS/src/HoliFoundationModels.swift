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

  @objc(startTextPromptCallback:callback:)
  public class func startTextPromptCallback(_ prompt: String, callback: @escaping (NSDictionary) -> Void) -> NSObject {
    let requestId = UUID().uuidString
    let request = HoliFoundationModelsRequest(requestId: requestId)
    DispatchQueue.main.async {
      guard !request.isCancelled else {
        callback(["requestId": requestId, "kind": "cancelled", "mainThread": Thread.isMainThread])
        return
      }
      guard !prompt.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
        callback(["requestId": requestId, "kind": "error", "code": "blank-prompt", "mainThread": Thread.isMainThread])
        return
      }
      guard case .available = SystemLanguageModel.default.availability else {
        callback(["requestId": requestId, "kind": "error", "code": "unavailable", "reason": availabilityReason(), "mainThread": Thread.isMainThread])
        return
      }
      request.start(prompt: prompt, callback: callback)
    }
    return request
  }
}

@objc(HoliFoundationModelsRequest)
public final class HoliFoundationModelsRequest: NSObject {
  @objc public let requestId: String
  private var task: Task<Void, Never>?
  private var callback: ((NSDictionary) -> Void)?
  private var cancelled = false

  init(requestId: String) { self.requestId = requestId }

  @objc(cancel)
  public func cancel() {
    DispatchQueue.main.async {
      guard !self.cancelled else { return }
      self.cancelled = true
      self.task?.cancel()
      self.finish(["requestId": self.requestId, "kind": "cancelled", "mainThread": Thread.isMainThread])
    }
  }

  func getCancelled() -> Bool { cancelled }

  func start(prompt: String, callback: @escaping (NSDictionary) -> Void) {
    self.callback = callback
    let session = LanguageModelSession(model: SystemLanguageModel.default)
    task = Task { @MainActor in
      do {
        let response = try await session.respond(to: prompt)
        guard !cancelled else { return }
        finish(["requestId": requestId, "kind": "complete", "text": response.content, "mainThread": Thread.isMainThread])
      } catch {
        guard !cancelled else { return }
        finish(["requestId": requestId, "kind": "error", "code": "generation-failed", "reason": HoliFoundationModels.availabilityReason(), "mainThread": Thread.isMainThread])
      }
    }
  }

  private func finish(_ event: NSDictionary) {
    guard let callback else { return }
    self.callback = nil
    callback(event)
  }
}
