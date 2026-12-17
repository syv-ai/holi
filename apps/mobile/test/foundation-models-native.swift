import Foundation

@MainActor
final class Signal {
  private var signalled = false
  private var waiters: [CheckedContinuation<Void, Never>] = []

  func wait() async {
    if signalled { return }
    await withCheckedContinuation { waiters.append($0) }
  }

  func send() {
    signalled = true
    let pending = waiters
    waiters = []
    pending.forEach { $0.resume() }
  }
}

@MainActor
final class Gate {
  private var continuation: CheckedContinuation<Void, Error>?
  private var result: Result<Void, Error>?

  func wait() async throws {
    try await withTaskCancellationHandler {
      try await withCheckedThrowingContinuation { continuation in
        if let result { continuation.resume(with: result) }
        else { self.continuation = continuation }
      }
    } onCancel: {
      Task { @MainActor in self.finish(.failure(CancellationError())) }
    }
  }

  func finish(_ result: Result<Void, Error> = .success(())) {
    guard self.result == nil else { return }
    self.result = result
    continuation?.resume(with: result)
    continuation = nil
  }
}

@MainActor
final class DeliveryQueue {
  private var pending: [@Sendable () -> Void] = []
  private var waiter: CheckedContinuation<Void, Never>?

  func append(_ operation: @escaping @Sendable () -> Void) {
    pending.append(operation)
    waiter?.resume()
    waiter = nil
  }

  func waitForWork() async {
    if !pending.isEmpty { return }
    await withCheckedContinuation { waiter = $0 }
  }

  func drain() {
    while !pending.isEmpty { pending.removeFirst()() }
  }
}

@MainActor
final class Turn {
  let entered = Signal()
  let cancelled = Signal()
  let gate = Gate()
}

@MainActor
final class Script {
  var turns: [String: Turn] = [:]
  weak var lastAdapter: ScriptedGeneration?
  var released: Signal?

  func turn(_ prompt: String) -> Turn {
    let turn = Turn()
    turns[prompt] = turn
    return turn
  }

  func make() -> any HoliTextGeneration {
    let adapter = ScriptedGeneration(script: self, released: released)
    lastAdapter = adapter
    return adapter
  }
}

@MainActor
final class ScriptedGeneration: HoliTextGeneration {
  private let script: Script
  private let released: Signal?
  private var history: [String] = []

  init(script: Script, released: Signal?) {
    self.script = script
    self.released = released
  }

  func respond(to prompt: String, snapshot: @escaping (String) -> Void) async throws -> String {
    guard let turn = script.turns[prompt] else { fatalError("Unscripted generation") }
    turn.entered.send()
    let text = (history + [prompt]).joined(separator: " / ")
    snapshot("draft: " + text)
    snapshot(text)
    do { try await turn.gate.wait() }
    catch {
      if error is CancellationError { turn.cancelled.send() }
      throw error
    }
    history.append(prompt)
    return text
  }

  deinit {
    let signal = released
    Task { @MainActor in signal?.send() }
  }
}

@MainActor
final class Events {
  var values: [[String: String]] = []
  var followUp: (([String: String]) -> Void)?

  func receive(_ raw: String) {
    require(Thread.isMainThread, "callback must run on main")
    let value = try! JSONSerialization.jsonObject(with: Data(raw.utf8)) as! [String: String]
    values.append(value)
    followUp?(value)
  }

  func terminal(_ request: HoliFoundationModelsRequest, _ kind: String, text: String? = nil, code: String? = nil) {
    let terminals = values.filter { $0["requestId"] == request.requestId && $0["kind"] != "snapshot" }
    require(terminals.count == 1, "exactly one terminal event: \(values)")
    require(terminals[0]["kind"] == kind, "terminal kind: \(terminals)")
    if let text { require(terminals[0]["text"] == text, "context/isolation: \(terminals)") }
    if let code { require(terminals[0]["code"] == code, "error code: \(terminals)") }
  }
}

func require(_ condition: @autoclosure () -> Bool, _ message: String) {
  if !condition() { fatalError(message) }
}

@MainActor
final class Environment {
  let script = Script()
  let queue = DeliveryQueue()
  var refusal: (code: String, reason: String?)?

  func session() -> HoliFoundationModelsTextSession {
    HoliFoundationModelsTextSession(
      factory: { [script] in script.make() },
      preflight: { [weak self] in self?.refusal },
      enqueue: { [queue] operation in MainActor.assumeIsolated { queue.append(operation) } }
    )
  }

  func begin(_ turn: Turn) async {
    queue.drain()
    await turn.entered.wait()
    queue.drain()
  }

  func complete(_ turn: Turn) async {
    turn.gate.finish()
    await queue.waitForWork()
    queue.drain()
  }
}

@MainActor
final class LifetimeToken {
  let released: Signal
  init(_ released: Signal) { self.released = released }
  deinit {
    let signal = released
    Task { @MainActor in signal.send() }
  }
}

@main
struct NativeContract {
  @MainActor
  static func main() async {
    await continuityAndIsolation()
    await overlapAndQueuedCompletion()
    await cancellationAndDisposal()
    await preflightAndFailure()
    await lifetimeRelease()
    await productionScheduling()
    print("foundation-models native contract passed")
  }

  @MainActor
  static func continuityAndIsolation() async {
    let env = Environment()
    HoliFoundationModels.textSessionFactory = { env.session() }
    defer { HoliFoundationModels.textSessionFactory = { HoliFoundationModelsTextSession() } }
    let session = HoliFoundationModels.createTextSession()
    let other = HoliFoundationModels.createTextSession()
    let events = Events()
    let first = env.script.turn("first")
    let follow = env.script.turn("follow")
    let isolated = env.script.turn("isolated")
    var next: HoliFoundationModelsRequest?
    events.followUp = { value in
      if value["kind"] == "complete" && value["text"] == "first" {
        next = session.startTextPromptCallback("follow", callback: events.receive)
      }
    }
    let a = session.startTextPromptCallback("first", callback: events.receive)
    let b = other.startTextPromptCallback("isolated", callback: events.receive)
    require(events.values.isEmpty, "start must be asynchronous")
    env.queue.drain()
    await first.entered.wait()
    await isolated.entered.wait()
    env.queue.drain()
    await env.complete(first)
    await follow.entered.wait()
    env.queue.drain()
    await env.complete(follow)
    await env.complete(isolated)
    events.terminal(a, "complete", text: "first")
    events.terminal(next!, "complete", text: "first / follow")
    events.terminal(b, "complete", text: "isolated")
    require(Set(events.values.compactMap { $0["requestId"] }).count == 3, "unique request identities")
    require(events.values.contains { $0["kind"] == "snapshot" && $0["text"] == "first / follow" }, "cumulative revised snapshot")
    events.followUp = nil
    session.dispose()
    other.dispose()

    let one = env.script.turn("one")
    let two = env.script.turn("two")
    let x = HoliFoundationModels.startTextPromptCallback("one", callback: events.receive)
    let y = HoliFoundationModels.startTextPromptCallback("two", callback: events.receive)
    env.queue.drain()
    await one.entered.wait()
    await two.entered.wait()
    env.queue.drain()
    await env.complete(one)
    await env.complete(two)
    events.terminal(x, "complete", text: "one")
    events.terminal(y, "complete", text: "two")
    let cancelled = env.script.turn("cancel-one")
    let survivor = env.script.turn("survive-one")
    let c = HoliFoundationModels.startTextPromptCallback("cancel-one", callback: events.receive)
    let d = HoliFoundationModels.startTextPromptCallback("survive-one", callback: events.receive)
    env.queue.drain()
    await cancelled.entered.wait()
    await survivor.entered.wait()
    c.cancel()
    env.queue.drain()
    await cancelled.cancelled.wait()
    await env.complete(survivor)
    events.terminal(c, "cancelled")
    events.terminal(d, "complete", text: "survive-one")
  }

  @MainActor
  static func overlapAndQueuedCompletion() async {
    let env = Environment()
    let session = env.session()
    let events = Events()
    let turn = env.script.turn("active")
    let active = session.startTextPromptCallback("active", callback: events.receive)
    let rejected = session.startTextPromptCallback("rejected", callback: events.receive)
    rejected.cancel()
    await env.begin(turn)
    events.terminal(rejected, "cancelled")
    turn.gate.finish()
    await env.queue.waitForWork()
    let overlap = session.startTextPromptCallback("queued-complete-overlap", callback: events.receive)
    active.cancel()
    env.queue.drain()
    events.terminal(overlap, "error", code: "session-busy")
    events.terminal(active, "cancelled")
    require(!events.values.contains { $0["kind"] == "complete" }, "cancel overrides queued completion")
    let later = session.startTextPromptCallback("later", callback: events.receive)
    env.queue.drain()
    events.terminal(later, "error", code: "session-disposed")

    let fresh = env.session()
    let survivor = env.script.turn("survivor")
    let a = fresh.startTextPromptCallback("survivor", callback: events.receive)
    let busy = fresh.startTextPromptCallback("busy", callback: events.receive)
    await env.begin(survivor)
    events.terminal(busy, "error", code: "session-busy")
    busy.cancel()
    await env.complete(survivor)
    events.terminal(a, "complete", text: "survivor")
    fresh.dispose()
  }

  @MainActor
  static func cancellationAndDisposal() async {
    for mode in ["before-start", "during", "queued-progress", "dispose-active", "dispose-queued-progress", "dispose-queued-complete"] {
      let env = Environment()
      let session = env.session()
      let events = Events()
      let turn = env.script.turn(mode)
      let request = session.startTextPromptCallback(mode, callback: events.receive)
      if mode != "before-start" {
        if mode.contains("queued-progress") {
          env.queue.drain()
          await turn.entered.wait()
        } else {
          await env.begin(turn)
        }
        if mode == "dispose-queued-complete" {
          turn.gate.finish()
          await env.queue.waitForWork()
        }
      }
      let count = events.values.count
      if mode.hasPrefix("dispose") { session.dispose(); session.dispose() }
      else { request.cancel(); request.cancel() }
      require(events.values.count == count, "cancellation callback is asynchronous")
      env.queue.drain()
      if mode == "during" || mode == "dispose-active" || mode.contains("queued-progress") {
        await turn.cancelled.wait()
        env.queue.drain()
      }
      events.terminal(request, "cancelled")
      if mode.contains("queued-progress") { require(events.values.count == 1, "queued snapshots are fenced") }
      let later = session.startTextPromptCallback("later", callback: events.receive)
      env.queue.drain()
      events.terminal(later, "error", code: "session-disposed")
      require(!events.values.contains { $0["kind"] == "complete" }, "no completion after cancellation")
    }
    let env = Environment()
    let idle = env.session()
    idle.dispose()
    idle.dispose()
    let events = Events()
    let request = idle.startTextPromptCallback("later", callback: events.receive)
    require(events.values.isEmpty, "disposed start is asynchronous")
    env.queue.drain()
    events.terminal(request, "error", code: "session-disposed")
  }

  @MainActor
  static func preflightAndFailure() async {
    let env = Environment()
    let session = env.session()
    let events = Events()
    for code in ["blank-prompt", "unavailable", "simulator-inference-unavailable"] {
      env.refusal = code == "blank-prompt" ? nil : (code, code == "unavailable" ? "model-not-ready" : nil)
      let request = session.startTextPromptCallback(code == "blank-prompt" ? " \n" : "refused", callback: events.receive)
      env.queue.drain()
      events.terminal(request, "error", code: code)
      require(env.script.lastAdapter == nil, "preflight must not create generation")
      if code == "unavailable" { require(events.values.last?["reason"] == "model-not-ready", "availability reason") }
    }
    env.refusal = nil
    let good = env.script.turn("good")
    let a = session.startTextPromptCallback("good", callback: events.receive)
    await env.begin(good)
    await env.complete(good)
    events.terminal(a, "complete", text: "good")
    for code in ["blank-prompt", "unavailable", "simulator-inference-unavailable"] {
      env.refusal = code == "blank-prompt" ? nil : (code, code == "unavailable" ? "model-not-ready" : nil)
      let refused = session.startTextPromptCallback(code == "blank-prompt" ? " \n" : "refused", callback: events.receive)
      env.queue.drain()
      events.terminal(refused, "error", code: code)
    }
    env.refusal = nil
    let retained = env.script.turn("retained")
    let retainedRequest = session.startTextPromptCallback("retained", callback: events.receive)
    await env.begin(retained)
    await env.complete(retained)
    events.terminal(retainedRequest, "complete", text: "good / retained")
    let bad = env.script.turn("bad")
    let b = session.startTextPromptCallback("bad", callback: events.receive)
    await env.begin(bad)
    bad.gate.finish(.failure(NSError(domain: "scripted-generation", code: 1)))
    await env.queue.waitForWork()
    env.queue.drain()
    events.terminal(b, "error", code: "generation-failed")
    let c = session.startTextPromptCallback("later", callback: events.receive)
    env.queue.drain()
    events.terminal(c, "error", code: "session-disposed")
  }

  @MainActor
  static func lifetimeRelease() async {
    let env = Environment()
    let adapterReleased = Signal()
    let callbackReleased = Signal()
    env.script.released = adapterReleased
    var session: HoliFoundationModelsTextSession? = env.session()
    weak var weakSession = session
    var token: LifetimeToken? = LifetimeToken(callbackReleased)
    weak var weakToken = token
    let events = Events()
    let turn = env.script.turn("lifetime")
    let request = session!.startTextPromptCallback("lifetime") { [token] raw in
      _ = token
      events.receive(raw)
    }
    token = nil
    await env.begin(turn)
    request.cancel()
    session = nil
    env.queue.drain()
    await turn.cancelled.wait()
    env.queue.drain()
    await adapterReleased.wait()
    await callbackReleased.wait()
    require(weakSession == nil, "retained request must release dead session")
    require(weakToken == nil && env.script.lastAdapter == nil, "callback and generation lifetime drained")
    events.terminal(request, "cancelled")
    request.cancel()

    let idleEnv = Environment()
    let idleReleased = Signal()
    idleEnv.script.released = idleReleased
    let idle = idleEnv.session()
    let idleTurn = idleEnv.script.turn("idle")
    let completed = idle.startTextPromptCallback("idle", callback: events.receive)
    await idleEnv.begin(idleTurn)
    await idleEnv.complete(idleTurn)
    idle.dispose()
    idle.dispose()
    await idleReleased.wait()
    require(idleEnv.script.lastAdapter == nil, "idle disposal releases retained context")
    events.terminal(completed, "complete", text: "idle")
  }

  @MainActor
  static func productionScheduling() async {
    let terminal = Signal()
    let events = Events()
    let session = HoliFoundationModelsTextSession(factory: { fatalError("blank prompt generated") })
    let request = session.startTextPromptCallback(" \n") { raw in
      events.receive(raw)
      terminal.send()
    }
    require(events.values.isEmpty, "default dispatch is asynchronous")
    await terminal.wait()
    events.terminal(request, "error", code: "blank-prompt")
    session.dispose()
  }
}
