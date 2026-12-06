import type { WebContents, WebFrameMain } from 'electron'
import { createFrameAddressing, type FrameAddress, type FrameCapture } from './frame-addressing'
import PAGE_SCRIPT from './page-script.js?raw'

type EditingState = { revision: number; mode: 'insert' | 'normal'; enabled: boolean }
type Child = {
  address: FrameAddress
  frame: WebFrameMain
  nonce: string
  focus: number
  unobserve?: () => void
  ready?: Promise<void>
}
type ModeSnapshot = EditingState & { current: () => boolean }

/** Owns editing-only child worlds; frame and protocol identities never leave main. */
export function createChildFrameVim(
  contents: WebContents,
  presented: () => boolean,
  releaseFocus: () => void,
) {
  const tab = {}
  let capture: FrameCapture | null = null
  let addressing: ReturnType<typeof createFrameAddressing> | null = null
  const children = new Map<WebFrameMain, Child>()
  let enabled = false
  let revision = 0
  let disposed = false
  let draining: Promise<void> = Promise.resolve()
  let sampling: Promise<ModeSnapshot | null> | null = null
  let samplingFrame: WebFrameMain | null = null
  const diagnostics = process.env.HOLI_BROWSER_VIM_DIAGNOSTICS === '1'
  let diagnosticLines = 0
  const trace = (event: string, detail: Record<string, unknown> = {}) => {
    if (!diagnostics || diagnosticLines >= 2000) return
    diagnosticLines++
    console.info('[browser-vim-diagnostic]', JSON.stringify({ event, ...detail }))
  }
  const frameIds = (frame: WebFrameMain | null) =>
    frame ? { processId: frame.processId, routingId: frame.routingId, detached: frame.detached } : null

  const current = (owner: FrameCapture): boolean =>
    !disposed && owner === capture && enabled && !contents.isDestroyed() && presented()

  function revoke(blur = false): Promise<void> {
    if (blur && children.size > 0 && !contents.isDestroyed()) releaseFocus()
    // evaluate dispatches synchronously before its first await. Send the disabling
    // revision before retiring addresses, including worlds whose initialization
    // was dispatched but whose nonce has not yet returned.
    const before = addressing
    const disabling = ++revision
    trace('revoke', { revision: disabling, enabled, children: children.size })
    const pending: Promise<unknown>[] = [draining]
    if (before) {
      for (const child of children.values()) {
        child.unobserve?.()
        pending.push(
          before
            .evaluate(
              child.address,
              `globalThis.__holiPage?.hints.reset(); globalThis.__holiPage?.vim.reset(${disabling}, globalThis.__holiPage.vim.documentNonce())`,
            )
            .catch(() => {}),
        )
      }
    }
    enabled = false
    const previous = capture
    capture = null
    sampling = null
    samplingFrame = null
    children.clear()
    if (previous) before?.revoke(previous)
    draining = Promise.allSettled(pending).then(() => {})
    return draining
  }

  async function configure(next: boolean): Promise<void> {
    const settled = revoke()
    const requested = revision
    trace('configure-request', { requested, next })
    await settled
    if (requested !== revision || !next || disposed || contents.isDestroyed() || !presented())
      return
    trace('configure-enabled', { revision })
    enabled = true
    capture = Object.freeze({ tab, document: {}, presentation: {} })
  }

  async function prepare(frame: WebFrameMain, owner: FrameCapture) {
    const adapter = (addressing ??= createFrameAddressing(contents, current))
    const address = await adapter.resolve(frame, owner)
    if (!current(owner) || !adapter.isCurrent(address)) throw new Error('child world departed')
    let child = children.get(frame)
    if (!child || child.address !== address) {
      child = { frame, address, nonce: '', focus: 0 }
      children.set(frame, child)
      const bound = child
      child.ready = adapter
        .evaluate<string>(address, `${PAGE_SCRIPT}\n__holiPage.vim.armChild()`)
        .then((nonce) => {
          bound.nonce = nonce
        })
    }
    await child.ready
    if (!current(owner) || children.get(frame) !== child || !adapter.isCurrent(address))
      throw new Error('child world departed')
    return child
  }

  async function sample(): Promise<ModeSnapshot | null> {
    await draining
    const owner = capture
    if (!owner || !current(owner)) return null
    const frame = contents.focusedFrame
    trace('sample-enter', { revision, ownerCurrent: current(owner), focused: frameIds(frame) })
    if (!frame || frame === contents.mainFrame || frame.detached) return null
    const adapter = (addressing ??= createFrameAddressing(contents, current))
    const focused = (): boolean =>
      current(owner) && contents.focusedFrame === frame && !frame.detached
    try {
      const child = await prepare(frame, owner)
      const address = child.address
      if (!focused()) return null
      if (!child.unobserve) {
        const observed = child
        child.unobserve = await adapter.observeFocus(address, () => {
          observed.focus++
        })
      }
      const observed = child
      const tenure = child.focus
      const live = () =>
        focused() &&
        children.get(frame) === observed &&
        observed.focus === tenure &&
        adapter.isCurrent(address)
      if (!live()) return null
      let state = await adapter.evaluate<EditingState>(address, '__holiPage.vim.editingState()')
      if (!live()) return null
      if (!state.enabled) {
        const applied = await adapter.evaluate<boolean>(
          address,
          `document.hasFocus() && __holiPage.vim.configure(true, ${++revision}, ${JSON.stringify(child.nonce)})`,
        )
        if (!live() || !applied) return null
        state = await adapter.evaluate<EditingState>(address, '__holiPage.vim.editingState()')
      }
      return live() ? { ...state, current: live } : null
    } catch (error) {
      trace('sample-error', { focused: frameIds(frame), error: String(error).slice(0, 180) })
      // A document can depart while resolving its native ownership. Do not use a
      // cached mode or a guessed frame after an addressing failure.
      if (current(owner)) {
        revoke(true)
        adapter.dispose()
        if (addressing === adapter) addressing = null
      }
      return null
    }
  }

  async function hintWorlds(onlyFocused = false) {
    await draining
    const owner = capture
    if (!owner || !current(owner)) return []
    const adapter = (addressing ??= createFrameAddressing(contents, current))
    const frames: WebFrameMain[] = []
    const seen = new Set<WebFrameMain>([contents.mainFrame])
    const pending: { frame: WebFrameMain; depth: number }[] = []
    for (const frame of contents.mainFrame.frames) {
      if (pending.length >= 199) break
      pending.push({ frame, depth: 1 })
    }
    while (pending.length > 0 && seen.size < 200) {
      const { frame, depth } = pending.shift()!
      if (seen.has(frame) || depth > 100) continue
      seen.add(frame)
      if (!frame.detached && /^https?:/i.test(frame.url)) frames.push(frame)
      if (depth < 100) {
        for (const child of frame.frames) {
          if (seen.size + pending.length >= 200) break
          if (!seen.has(child)) pending.push({ frame: child, depth: depth + 1 })
        }
      }
    }
    const eligible = onlyFocused
      ? frames.filter((frame) => frame === contents.focusedFrame)
      : frames
    const worlds = []
    for (const frame of eligible) {
      if (!current(owner)) break
      let captured: Awaited<ReturnType<typeof adapter.captureGeometry>> | null = null
      let geometryPromise: Promise<Awaited<ReturnType<typeof adapter.captureGeometry>>> | null =
        null
      let worldDisposed = false
      try {
        const child = await prepare(frame, owner)
        const address = child.address
        // Validate the direct-frame mapping before enabling child capture. This
        // measurement is observer-free and rejects rotated/skew/perspective frames.
        await adapter.projectDirectPoints(address, [])
        if (!current(owner) || !adapter.isCurrent(address)) continue
        const allowed = await adapter.evaluate<boolean>(
          address,
          '__holiPage.hints.enableChild(true)',
        )
        if (!allowed || !current(owner) || !adapter.isCurrent(address)) continue
        const bound = child
        const live = () =>
          !worldDisposed &&
          current(owner) &&
          children.get(frame) === bound &&
          adapter.isCurrent(address)
        const geometry = () => {
          if (!geometryPromise) {
            geometryPromise = adapter.captureGeometry(address).then((value) => {
              if (worldDisposed || !live()) value.dispose()
              else captured = value
              return value
            })
          }
          return geometryPromise
        }
        worlds.push(
          Object.freeze({
            key: address,
            address,
            current: () => live() && (!captured || captured.current()),
            visibleClip: async () => (await geometry()).visibleClip(),
            dispose: () => {
              worldDisposed = true
              captured?.dispose()
            },
            evaluate: <T>(expression: string) => adapter.evaluate<T>(address, expression),
            projectDirectPoints: async (points: ReadonlyArray<{ x: number; y: number }>) =>
              (await geometry()).projectDirectPoints(points),
            clickDirect: async (
              point: { x: number; y: number },
              guard: () => boolean,
              expected?: { x: number; y: number },
              validateTarget?: (actualLocalPoint: { x: number; y: number }) => Promise<boolean>,
            ) => {
              const captured = await geometry()
              return captured.clickDirect(
                point,
                () => live() && captured.current() && guard(),
                expected,
                validateTarget,
              )
            },
          }),
        )
      } catch {
        const child = children.get(frame)
        if (child && adapter.isCurrent(child.address))
          await adapter
            .evaluate(child.address, '__holiPage.hints.enableChild(false)')
            .catch(() => {})
      }
    }
    return worlds
  }

  function mode(): Promise<ModeSnapshot | null> {
    const focused = contents.focusedFrame
    if (sampling && focused === samplingFrame) return sampling
    // A previous frame's evaluation can still be pending after focus moves.
    // Do not let it suppress sampling the newly focused child.
    samplingFrame = focused
    const pending = sample()
    sampling = pending
    const clear = () => {
      if (sampling === pending) sampling = null
    }
    void pending.then(clear, clear)
    return pending
  }

  function dispose(): void {
    revoke()
    disposed = true
    addressing?.dispose()
    addressing = null
  }

  return { configure, mode, hintWorlds, revoke, dispose }
}
