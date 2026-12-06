import { randomBytes } from 'node:crypto'
import type { WebContents, WebFrameMain } from 'electron'
import { createFrameContextMetadata, type FrameContext } from './frame-context-metadata'
import { createFrameContextSessionOwner } from './frame-context-session-owner'
import { createFrameContextNativeProbes } from './frame-context-native-probes'
import { FRAME_HINT_MEASURE, type FrameHintMeasurement } from './frame-hint-measure'

type RuntimeContext = FrameContext

const worldNamesByContents = new WeakMap<WebContents, Map<string, string>>()

/** Adapter-local authenticated context indices plus a persistent, non-authoritative world namespace. */
function createFrameContextRuntime(contents: WebContents) {
  let names = worldNamesByContents.get(contents)
  if (!names) worldNamesByContents.set(contents, (names = new Map()))
  const metadata = createFrameContextMetadata()
  const worldNames = {
    forPurpose(purpose: string) {
      let name = names!.get(purpose)
      if (!name) {
        name = `holi-${purpose}-${randomBytes(24).toString('hex')}`
        names!.set(purpose, name)
      }
      return name
    },
  }
  return { metadata, worldNames }
}

/** Immutable host-owned identity that must change whenever its owner departs. */
export type FrameCapture = Readonly<{
  tab: object
  document: object
  presentation: object
}>

declare const addressBrand: unique symbol
export type FrameAddress = object & { readonly [addressBrand]: true }

type Context = RuntimeContext

type AddressState = {
  frame: WebFrameMain
  frameId: string
  nativeProcessId: number
  nativeUrl: string
  sessionId?: string
  contextId: number
  uniqueId: string
  generation: number
  backendNodeId: number
  ownerContext: Context
  ownerContextSession?: string
  ownerChain: Array<{
    context: Context
    sessionId?: string
    frame: WebFrameMain
    backendNodeId: number
  }>
  capture: FrameCapture
  epoch: number
  address?: FrameAddress
}

/** Main-private correlation between native frames and their browser-authenticated CDP identities. */
export function createFrameAddressingRuntime(
  contents: WebContents,
  current: (capture: FrameCapture) => boolean,
) {
  const runtime = createFrameContextRuntime(contents)
  const { metadata } = runtime
  const states = new WeakMap<FrameAddress, AddressState>()
  const leases = new WeakMap<object, Map<WebFrameMain, FrameAddress>>()
  const captureStates = new Map<object, Set<AddressState>>()
  const revoked = new WeakSet<object>()
  const focusObservers = new WeakMap<FrameAddress, Set<(focused: boolean) => void>>()
  const focusInitialized = new WeakSet<FrameAddress>()
  const focusBindings = new Map<string, { state: AddressState; token: string }>()
  const focusBindingName = `__holi_focus_${randomBytes(16).toString('hex')}`
  const geometryBindingName = `__holi_geometry_${randomBytes(16).toString('hex')}`
  const geometryBindings = new Map<
    string,
    {
      state: AddressState
      token: string
      source: {
        sessionId?: string
        contextId: number
        uniqueId: string
        frameId: string
        generation: number
      }
      dirty: () => void
    }
  >()
  const geometryHandles = new Set<{ dispose(): void }>()
  const worldWaiters = new Map<string, { context: Context; resolve: (context: Context) => void }>()
  let queue: Promise<unknown> = Promise.resolve()
  let disposed = false
  let owner!: ReturnType<typeof createFrameContextSessionOwner>
  let nativeProbes!: ReturnType<typeof createFrameContextNativeProbes>
  const identity = (sessionId?: string) => sessionId ?? ''
  const isolatedWorld = async (
    context: Context,
    sessionId: string | undefined,
    purpose: string,
  ): Promise<{ contextId: number; uniqueId: string }> => {
    return metadata.getOrCreateWorld(context, purpose, async () => {
      const worldName = runtime.worldNames.forPurpose(purpose)
      const currentDefault = metadata.lookup(sessionId, context.contextId)
      if (
        !currentDefault ||
        !currentDefault.isDefault ||
        currentDefault.frameId !== context.frameId ||
        currentDefault.uniqueId !== context.uniqueId ||
        currentDefault.generation !== context.generation ||
        !metadata.isLive(sessionId, context.contextId)
      )
        throw new Error('frame document context is no longer current')
      // Bind even a replayed world through Chromium's current-document lookup.
      // Reusing its stable name does not allocate another native world.
      const waiterKey = `${identity(sessionId)}\0${context.frameId}\0${worldName}`
      let resolveWorld!: (world: Context) => void
      const worldReady = new Promise<Context>((resolve) => {
        resolveWorld = resolve
      })
      const waiter = { context, resolve: resolveWorld }
      worldWaiters.set(waiterKey, waiter)
      let timeout: ReturnType<typeof setTimeout> | undefined
      try {
        const created = (await send(
          'Page.createIsolatedWorld',
          {
            frameId: context.frameId,
            worldName,
            grantUniveralAccess: false,
          },
          sessionId,
        )) as { executionContextId?: number } | undefined
        if (!created || typeof created.executionContextId !== 'number')
          throw new Error('frame document context is no longer current')

        // Chromium may reuse a named world and return its ID without emitting a new
        // executionContextCreated event. Runtime.enable can also replay that event
        // before this waiter is installed; bind by the exact response ID first.
        const existing = metadata.lookup(sessionId, created.executionContextId)
        const worldContext =
          existing ??
          (await sessionOwner.run(
            Promise.race([
              worldReady,
              new Promise<never>((_, reject) => {
                timeout = setTimeout(
                  () => reject(new Error('isolated world context event was not observed')),
                  1_000,
                )
              }),
            ]),
          ))
        if (created.executionContextId !== worldContext.contextId)
          throw new Error('isolated world response did not match its context event')
        const defaultContext = metadata.findContext(
          (candidate) =>
            (candidate.sessionId ?? '') === (sessionId ?? '') &&
            candidate.frameId === context.frameId &&
            candidate.isDefault &&
            candidate.uniqueId === context.uniqueId &&
            candidate.generation === context.generation &&
            metadata.isLive(sessionId, candidate.contextId),
        )
        if (
          !defaultContext ||
          worldContext.isDefault ||
          worldContext.frameId !== context.frameId ||
          worldContext.generation !== context.generation ||
          !worldContext.uniqueId ||
          !metadata.isLive(sessionId, worldContext.contextId) ||
          metadata.generation(sessionId, context.frameId) !== context.generation
        )
          throw new Error('isolated world belongs to a departed document')
        return { contextId: worldContext.contextId, uniqueId: worldContext.uniqueId }
      } finally {
        if (timeout) clearTimeout(timeout)
        if (worldWaiters.get(waiterKey) === waiter) worldWaiters.delete(waiterKey)
      }
    })
  }

  function removeFocusBinding(state: AddressState): void {
    const key = `${identity(state.sessionId)}\0${state.contextId}`
    const binding = focusBindings.get(key)
    if (binding?.state !== state) return
    focusBindings.delete(key)
    if (state.address) focusInitialized.delete(state.address)
    // Unique context and registration token prevent delayed cleanup from
    // removing a replacement document's or returning owner's observation.
    void send(
      'Runtime.evaluate',
      {
        expression: `(() => { const hook = globalThis.__holiFrameFocusObserver; if (hook?.token === ${JSON.stringify(binding.token)}) { hook.cleanup(); delete globalThis.__holiFrameFocusObserver; } })()`,
        uniqueContextId: state.uniqueId,
      },
      state.sessionId,
      false,
    ).catch(() => {})
  }

  const retire = (state: AddressState) => {
    for (const handle of [...geometryHandles])
      if ((handle as any).address === state.address) handle.dispose()
    if (state.address) {
      states.delete(state.address)
      focusObservers.get(state.address)?.clear()
      focusObservers.delete(state.address)
      removeFocusBinding(state)
    }
    const group = captureStates.get(state.capture as object)
    group?.delete(state)
    if (!group?.size) captureStates.delete(state.capture as object)
    const map = leases.get(state.capture as object)
    if (state.address && map?.get(state.frame) === state.address) map.delete(state.frame)
    if (map?.size === 0) leases.delete(state.capture as object)
  }
  const retireContext = (sessionId: string | undefined, contextId: number) => {
    for (const group of captureStates.values())
      for (const state of [...group])
        if (
          ((state.sessionId ?? '') === (sessionId ?? '') && state.contextId === contextId) ||
          state.ownerChain.some(
            (owner) =>
              (owner.sessionId ?? '') === (sessionId ?? '') &&
              owner.context.contextId === contextId,
          )
        )
          retire(state)
  }
  const invalidate = () => {
    for (const group of captureStates.values()) for (const state of [...group]) retire(state)
    metadata.clear()
    nativeProbes?.clear()
    worldWaiters.clear()
  }
  const fail = (reason: string) => owner.fail(reason)
  const assertOpen = () => owner.assertAvailable()
  const send = (...args: Parameters<typeof owner.send>) => owner.send(...args)

  const rememberWorld = (sessionId: string | undefined, frameId: string, c: any) => {
    const parent = metadata.findContext(
      (item) =>
        (item.sessionId ?? '') === (sessionId ?? '') &&
        item.frameId === frameId &&
        item.isDefault &&
        metadata.isLive(sessionId, item.contextId),
    )
    if (!parent) {
      metadata.queuePending(sessionId, frameId, c)
      return
    }
    if (typeof c.uniqueId !== 'string' || !c.uniqueId) {
      fail('isolated execution context has no unique identity')
      return
    }
    const worldContext: Context = {
      frameId,
      contextId: c.id,
      uniqueId: c.uniqueId,
      generation: parent.generation,
      sessionId,
      isDefault: false,
      name: typeof c.name === 'string' ? c.name : undefined,
    }
    metadata.ingest(worldContext)
    if (typeof c.name === 'string') {
      const waiter = worldWaiters.get(`${identity(sessionId)}\0${frameId}\0${c.name}`)
      if (
        waiter &&
        waiter.context.generation === parent.generation &&
        waiter.context.uniqueId === parent.uniqueId &&
        metadata.generation(sessionId, frameId) === parent.generation
      )
        waiter.resolve(worldContext)
    }
  }
  const onMessage = (method: string, params: any, session?: string) => {
    if (owner.terminal || disposed) return
    if (method === 'Runtime.executionContextCreated') {
      const c = params.context
      if (c.auxData?.isDefault && typeof c.auxData.frameId === 'string') {
        const generation = metadata.nextGeneration(session, c.auxData.frameId, c.uniqueId)
        for (const group of captureStates.values())
          for (const state of [...group])
            if (
              (state.sessionId ?? '') === (session ?? '') &&
              state.frameId === c.auxData.frameId &&
              state.generation !== generation
            )
              retire(state)
        if (typeof c.uniqueId !== 'string' || !c.uniqueId) {
          fail('execution context has no unique identity')
          return
        }
        metadata.ingest({
          frameId: c.auxData.frameId,
          contextId: c.id,
          uniqueId: c.uniqueId,
          generation,
          sessionId: session,
          isDefault: true,
        })
        for (const descriptor of metadata.takePending(session, c.auxData.frameId))
          rememberWorld(session, c.auxData.frameId, descriptor)
      } else if (typeof c.auxData?.frameId === 'string') {
        // CDP can replay an isolated world before its authenticated default descriptor.
        rememberWorld(session, c.auxData.frameId, c)
      }
    } else if (method === 'Runtime.bindingCalled') {
      if (params.name === geometryBindingName && typeof params.executionContextId === 'number') {
        const key = `${identity(session)}\\0${params.executionContextId}`
        const context = metadata.lookup(session, params.executionContextId)
        try {
          const token = JSON.parse(params.payload)?.token
          const binding = geometryBindings.get(`${key}\\0${token}`)
          if (
            binding &&
            context &&
            binding.source.sessionId === session &&
            context.sessionId === binding.source.sessionId &&
            context.contextId === binding.source.contextId &&
            !context.isDefault &&
            context.frameId === binding.source.frameId &&
            context.uniqueId === binding.source.uniqueId &&
            context.generation === binding.source.generation &&
            metadata.isLive(session, context.contextId) &&
            isCurrentAddress(binding.state.address!)
          ) {
            const event = JSON.parse(params.payload)
            if (event?.token === binding.token) binding.dirty()
          }
        } catch {}
        return
      }
      if (params.name !== focusBindingName || typeof params.executionContextId !== 'number') return
      const key = `${identity(session)}\0${params.executionContextId}`
      const binding = focusBindings.get(key)
      if (
        !binding ||
        binding.state.sessionId !== session ||
        !isCurrentAddress(binding.state.address!)
      )
        return
      const context = metadata.lookup(session, params.executionContextId)
      if (
        !context ||
        context.isDefault ||
        context.frameId !== binding.state.frameId ||
        context.uniqueId !== binding.state.uniqueId ||
        context.generation !== binding.state.generation
      )
        return
      try {
        const event = JSON.parse(params.payload)
        if (event?.token !== binding.token || (event.type !== 'focus' && event.type !== 'blur'))
          return
        for (const observer of focusObservers.get(binding.state.address!) ?? [])
          observer(event.type === 'focus')
      } catch {
        // A malformed page-world payload has no effect.
      }
    } else if (method === 'Page.frameResized') {
      // A viewport can change and return before DOM geometry observers report it.
      for (const binding of [...geometryBindings.values()])
        if (binding.source.sessionId === session && isCurrentAddress(binding.state.address!))
          binding.dirty()
    } else if (method === 'Page.frameDetached') {
      const frameId = params.frameId
      if (typeof frameId === 'string') {
        for (const context of metadata.contextsForSession(session))
          if (context.frameId === frameId) retireContext(session, context.contextId)
        metadata.dropFrame(session, frameId)
      }
    } else if (method === 'Runtime.executionContextDestroyed') {
      const contextId = params.executionContextId
      const departed = metadata.lookup(session, contextId)
      if (departed?.isDefault) {
        for (const group of captureStates.values())
          for (const state of [...group])
            if ((state.sessionId ?? '') === (session ?? '') && state.frameId === departed.frameId)
              retire(state)
        metadata.dropFrame(session, departed.frameId)
      } else if (departed) {
        metadata.dropWorldsForContext(departed)
      }
      if (departed) metadata.removeContext(session, contextId)
      else metadata.removePendingContext(session, contextId)
      retireContext(session, contextId)
    } else if (method === 'Runtime.executionContextsCleared') {
      for (const context of metadata.contextsForSession(session))
        for (const group of captureStates.values())
          for (const state of [...group])
            if (
              ((state.sessionId ?? '') === (session ?? '') && state.frameId === context.frameId) ||
              state.ownerChain.some(
                (owner) =>
                  (owner.sessionId ?? '') === (session ?? '') &&
                  owner.context.frameId === context.frameId,
              )
            )
              retire(state)
      metadata.dropSession(session)
    } else if (method === 'Target.detachedFromTarget') {
      const id = params.sessionId
      metadata.dropSession(id)
      for (const group of captureStates.values())
        for (const state of [...group])
          if (state.sessionId === id || state.ownerChain.some((item) => item.sessionId === id))
            retire(state)
    }
    nativeProbes?.acceptProtocolEvent(method, params, session)
  }

  owner = createFrameContextSessionOwner(contents, onMessage, invalidate)
  const sessionOwner = owner
  nativeProbes = createFrameContextNativeProbes(owner, metadata)
  const isLive = (frame: WebFrameMain) => {
    if (disposed || contents.isDestroyed() || frame.detached) return false
    const visit = (candidate: WebFrameMain): boolean =>
      candidate === frame || candidate.frames.some(visit)
    try {
      return visit(contents.mainFrame)
    } catch {
      return false
    }
  }
  const assertCurrent = (frame: WebFrameMain, capture: FrameCapture) => {
    if (
      !Object.isFrozen(capture) ||
      revoked.has(capture as object) ||
      !current(capture) ||
      !isLive(frame)
    )
      throw new Error('frame address capture is no longer current')
    // The first resolve validates a native handle before attaching this adapter's debugger.
    // Once owned or externally attached, retain the strict ownership check.
    if (disposed) throw new Error('frame addressing is no longer available')
    if (owner.owned) assertOpen()
    else if (owner.terminal) throw new Error('frame addressing is no longer available')
  }
  const assertContext = (capture: FrameCapture, context: Context, sessionId?: string) => {
    assertCurrent(captureFrame.get(context)!, capture)
    if (
      !metadata.isLive(sessionId, context.contextId) ||
      metadata.lookup(sessionId, context.contextId)?.generation !== context.generation ||
      metadata.lookup(sessionId, context.contextId)?.uniqueId !== context.uniqueId
    )
      throw new Error('frame document context is no longer current')
  }
  const captureFrame = new WeakMap<Context, WebFrameMain>()
  const assertTargetWorld = (state: AddressState) => {
    const world = metadata.lookup(state.sessionId, state.contextId)
    if (
      !world ||
      !metadata.isLive(state.sessionId, state.contextId) ||
      world.isDefault ||
      world.frameId !== state.frameId ||
      world.uniqueId !== state.uniqueId ||
      world.generation !== state.generation ||
      metadata.generation(state.sessionId, state.frameId) !== state.generation
    )
      throw new Error('frame address lease is no longer current')
    return world
  }
  async function probe(frame: WebFrameMain, capture: FrameCapture): Promise<Context> {
    const context = await nativeProbes.probe(frame, () => assertCurrent(frame, capture))
    captureFrame.set(context, frame)
    assertContext(capture, context, findSession(context))
    return context
  }
  const enqueue = <T>(work: () => Promise<T>) => {
    const pending = queue.then(work, work)
    queue = pending.then(
      () => undefined,
      () => undefined,
    )
    return pending
  }

  async function resolve(frame: WebFrameMain, capture: FrameCapture): Promise<FrameAddress> {
    assertCurrent(frame, capture)
    return enqueue(async () => {
      assertCurrent(frame, capture)
      const cached = leases.get(capture as object)?.get(frame)
      if (cached) {
        const state = states.get(cached)
        if (!state) {
          leases.get(capture as object)?.delete(frame)
          throw new Error('frame address lease is no longer current')
        }
        try {
          assertCurrent(frame, capture)
          const context = metadata.lookup(state.sessionId, state.contextId)
          if (
            !context ||
            context.frameId !== state.frameId ||
            context.generation !== state.generation ||
            !metadata.isLive(state.sessionId, state.contextId)
          )
            throw new Error('frame document context is no longer current')
          for (const owner of state.ownerChain)
            assertContext(capture, owner.context, owner.sessionId)
          if (state.epoch !== owner.epoch)
            throw new Error('frame address lease is no longer current')
          return cached
        } catch (error) {
          retire(state)
          throw error
        }
      }
      const parent = frame.parent
      if (!parent) throw new Error('top-level frame has no embedding owner')
      let startEpoch: number
      try {
        await sessionOwner.ensureReady()
        startEpoch = sessionOwner.epoch
        assertCurrent(frame, capture)
        const target = await probe(frame, capture)
        const ownerChain: AddressState['ownerChain'] = []
        let childContext = target
        for (let ancestor: WebFrameMain | null = parent; ancestor; ancestor = ancestor.parent) {
          const context = await probe(ancestor, capture)
          const sessionId = findSession(context)
          assertContext(capture, childContext, findSession(childContext))
          assertContext(capture, context, sessionId)
          const frameOwner = (await send(
            'DOM.getFrameOwner',
            { frameId: childContext.frameId },
            sessionId,
          )) as { backendNodeId?: number }
          assertContext(capture, childContext, findSession(childContext))
          assertContext(capture, context, sessionId)
          if (!frameOwner.backendNodeId)
            throw new Error('browser-authenticated frame owner was not resolved')
          ownerChain.push({
            context,
            sessionId,
            frame: ancestor,
            backendNodeId: frameOwner.backendNodeId,
          })
          childContext = context
          assertContext(capture, target, findSession(target))
          for (const owner of ownerChain) assertContext(capture, owner.context, owner.sessionId)
        }
        const immediateOwner = ownerChain[0]
        if (!immediateOwner) throw new Error('frame owner chain was not captured')
        const ownerContext = immediateOwner.context
        assertContext(capture, target, findSession(target))
        const sessionId = findSession(target)
        const ownerSessionId = immediateOwner.sessionId
        const world = await isolatedWorld(target, sessionId, 'frame')
        assertContext(capture, target, sessionId)
        for (const owner of ownerChain) assertContext(capture, owner.context, owner.sessionId)
        const worldContext = metadata.lookup(sessionId, world.contextId)
        if (!worldContext) throw new Error('isolated frame world context was lost')
        assertContext(capture, target, sessionId)
        for (const owner of ownerChain) assertContext(capture, owner.context, owner.sessionId)
        const state: AddressState = {
          frame,
          frameId: target.frameId,
          nativeProcessId: frame.processId,
          nativeUrl: frame.url,
          sessionId,
          contextId: world.contextId,
          uniqueId: world.uniqueId,
          generation: target.generation,
          backendNodeId: immediateOwner.backendNodeId,
          ownerContext,
          ownerContextSession: ownerSessionId,
          ownerChain,
          capture,
          epoch: startEpoch,
        }
        const address = Object.freeze({}) as FrameAddress
        state.address = address
        states.set(address, state)
        let map = leases.get(capture as object)
        if (!map) leases.set(capture as object, (map = new Map()))
        map.set(frame, address)
        let group = captureStates.get(capture as object)
        if (!group) captureStates.set(capture as object, (group = new Set()))
        group.add(state)
        return address
      } catch (error) {
        // A revoked capture may still have an in-flight CDP command. Its late
        // failure must not make the session unavailable to a replacement capture.
        if (
          !revoked.has(capture as object) &&
          current(capture) &&
          isLive(frame) &&
          sessionOwner.owned &&
          !sessionOwner.terminal
        )
          fail('frame initialization failed')
        throw error
      }
    })
  }
  function findSession(context: Context): string | undefined {
    return context.sessionId
  }
  const assertDirectGeometry = (state: AddressState) => {
    if (!isCurrentAddress(state.address!))
      throw new Error('frame address lease is no longer current')
    let child = state.frame
    for (const edge of state.ownerChain) {
      if (child.parent !== edge.frame)
        throw new Error('authenticated frame owner chain is no longer native')
      child = edge.frame
    }
  }
  type Geometry = {
    projected: Array<{ x: number; y: number } | null>
    visibleClip: { left: number; top: number; right: number; bottom: number }
    map: { a: number; b: number; c: number; d: number }
  }
  async function measureDirect(
    state: AddressState,
    points: ReadonlyArray<{ x: number; y: number }>,
  ): Promise<Geometry> {
    assertDirectGeometry(state)
    const viewport = await evaluate<{ width: number; height: number }>(
      state.address!,
      '({width:innerWidth,height:innerHeight})',
    )
    assertDirectGeometry(state)
    let childViewport = viewport
    let map = { a: 1, b: 0, c: 1, d: 0 }
    let localClip = { left: 0, top: 0, right: viewport.width, bottom: viewport.height }
    let projected: Array<{ x: number; y: number } | null> = points.map((p) => ({ ...p }))
    for (const edge of state.ownerChain) {
      assertDirectGeometry(state)
      const world = await isolatedWorld(edge.context, edge.sessionId, 'owner')
      assertDirectGeometry(state)
      const resolved = (await send(
        'DOM.resolveNode',
        {
          backendNodeId: edge.backendNodeId,
          executionContextId: world.contextId,
        },
        edge.sessionId,
      )) as { object?: { objectId?: string } }
      assertDirectGeometry(state)
      const objectId = resolved.object?.objectId
      if (!objectId) throw new Error('authenticated frame owner is unavailable')
      try {
        const response = (await send(
          'Runtime.callFunctionOn',
          {
            objectId,
            functionDeclaration: FRAME_HINT_MEASURE,
            arguments: [{ value: { points: projected, childViewport } }],
            returnByValue: true,
          },
          edge.sessionId,
        )) as { result?: { value?: FrameHintMeasurement | null } }
        assertDirectGeometry(state)
        const measured = response.result?.value
        if (!measured || !Array.isArray(measured.points))
          throw new Error('direct frame geometry is unsupported')
        const content = measured.content
        const sx = content.width / childViewport.width,
          sy = content.height / childViewport.height
        if (!(sx > 0) || !(sy > 0) || !Number.isFinite(sx) || !Number.isFinite(sy))
          throw new Error('direct frame geometry is unsupported')
        const edgeMap = {
          a: map.a * sx,
          b: map.b * sx + content.left,
          c: map.c * sy,
          d: map.d * sy + content.top,
        }
        const clip = measured.clip
        const local = {
          left: (clip.left - edgeMap.b) / edgeMap.a,
          top: (clip.top - edgeMap.d) / edgeMap.c,
          right: (clip.right - edgeMap.b) / edgeMap.a,
          bottom: (clip.bottom - edgeMap.d) / edgeMap.c,
        }
        localClip = {
          left: Math.max(localClip.left, local.left),
          top: Math.max(localClip.top, local.top),
          right: Math.min(localClip.right, local.right),
          bottom: Math.min(localClip.bottom, local.bottom),
        }
        projected = measured.points
        childViewport = measured.viewport
        map = edgeMap
      } finally {
        await send('Runtime.releaseObject', { objectId }, edge.sessionId)
        assertDirectGeometry(state)
      }
    }
    if (localClip.right <= localClip.left || localClip.bottom <= localClip.top)
      throw new Error('direct frame geometry is unsupported')
    return { projected, visibleClip: localClip, map }
  }
  async function captureGeometry(address: FrameAddress) {
    const state = states.get(address)
    if (!state || !isCurrentAddress(address)) throw new Error('unknown frame address lease')
    let dirty = false,
      disposedHandle = false
    const registrations: Array<{
      edge: AddressState['ownerChain'][number]
      world: { contextId: number; uniqueId: string }
      token: string
    }> = []
    const token = () => randomBytes(16).toString('hex')
    const cleanup = () => {
      if (disposedHandle) return
      disposedHandle = true
      for (const item of registrations.splice(0)) {
        geometryBindings.delete(
          `${identity(item.edge.sessionId)}\\0${item.world.contextId}\\0${item.token}`,
        )
        void send(
          'Runtime.evaluate',
          {
            expression: `(${FRAME_HINT_MEASURE}).call(null,{observation:{operation:'release',token:${JSON.stringify(item.token)}}})`,
            uniqueContextId: item.world.uniqueId,
          },
          item.edge.sessionId,
          false,
        ).catch(() => {})
      }
      geometryHandles.delete(handle)
    }
    const valid = () =>
      !dirty && !disposedHandle && isCurrentAddress(address) && states.get(address) === state
    const handle = {
      address,
      current: () => valid(),
      dispose: cleanup,
      visibleClip: async () => {
        if (!valid()) return null
        const clip = await visibleClip(address)
        return valid() ? clip : null
      },
      projectDirectPoints: async (points: ReadonlyArray<{ x: number; y: number }>) => {
        if (!valid()) return points.map(() => null)
        const projected = await projectDirectPoints(address, points)
        return valid() ? projected : points.map(() => null)
      },
      clickDirect: async (
        point: { x: number; y: number },
        guard: () => boolean,
        expected?: { x: number; y: number },
        validateTarget?: (actualLocalPoint: { x: number; y: number }) => Promise<boolean>,
      ) =>
        valid() && guard()
          ? clickDirect(address, point, () => valid() && guard(), expected, validateTarget)
          : false,
    }
    geometryHandles.add(handle)
    try {
      for (const edge of state.ownerChain) {
        if (!valid()) throw new Error('frame geometry capture retired')
        const world = await isolatedWorld(edge.context, edge.sessionId, 'owner')
        const resolved = (await send(
          'DOM.resolveNode',
          { backendNodeId: edge.backendNodeId, executionContextId: world.contextId },
          edge.sessionId,
        )) as { object?: { objectId?: string } }
        const objectId = resolved.object?.objectId
        if (!valid()) throw new Error('frame geometry capture retired')
        if (!objectId) throw new Error('frame owner unavailable')
        const registrationToken = token()
        const key = `${identity(edge.sessionId)}\\0${world.contextId}\\0${registrationToken}`
        geometryBindings.set(key, {
          state,
          token: registrationToken,
          source: {
            sessionId: edge.sessionId,
            contextId: world.contextId,
            uniqueId: world.uniqueId,
            frameId: edge.context.frameId,
            generation: edge.context.generation,
          },
          dirty: () => {
            dirty = true
          },
        })
        registrations.push({ edge, world, token: registrationToken })
        try {
          await send(
            'Runtime.addBinding',
            {
              name: geometryBindingName,
              executionContextName: runtime.worldNames.forPurpose('owner'),
            },
            edge.sessionId,
          )
          if (!valid()) throw new Error('frame geometry capture retired')
          const installed = (await send(
            'Runtime.callFunctionOn',
            {
              objectId,
              functionDeclaration: FRAME_HINT_MEASURE,
              arguments: [
                {
                  value: {
                    observation: {
                      operation: 'observe',
                      token: registrationToken,
                      binding: geometryBindingName,
                    },
                  },
                },
              ],
              returnByValue: true,
            },
            edge.sessionId,
          )) as { result?: { value?: boolean } }
          if (!valid()) throw new Error('frame geometry capture retired')
          if (!installed.result?.value) throw new Error('geometry observation unavailable')
        } finally {
          await send('Runtime.releaseObject', { objectId }, edge.sessionId).catch(() => {})
        }
        if (!valid()) throw new Error('frame geometry capture retired')
      }
      if (!valid()) throw new Error('frame geometry capture retired')
      return Object.freeze(handle)
    } catch (error) {
      cleanup()
      throw error
    }
  }
  async function visibleClip(
    address: FrameAddress,
  ): Promise<{ left: number; top: number; right: number; bottom: number } | null> {
    const state = states.get(address)
    if (!state) return null
    try {
      return await enqueue(async () => (await measureDirect(state, [])).visibleClip)
    } catch {
      return null
    }
  }
  async function projectDirectPoints(
    address: FrameAddress,
    points: ReadonlyArray<{ x: number; y: number }>,
  ): Promise<Array<{ x: number; y: number } | null>> {
    const state = states.get(address)
    if (!state) throw new Error('unknown frame address lease')
    if (points.some(({ x, y }) => !Number.isFinite(x) || !Number.isFinite(y)))
      throw new Error('frame points must be finite')
    return enqueue(async () => (await measureDirect(state, points)).projected)
  }
  const sameRootCoordinate = (actual: number, expected: number) =>
    Math.abs(actual - expected) <= 1e-7
  async function clickDirect(
    address: FrameAddress,
    point: { x: number; y: number },
    currentGuard: () => boolean,
    expected?: { x: number; y: number },
    validateTarget?: (actualLocalPoint: { x: number; y: number }) => Promise<boolean>,
  ): Promise<boolean> {
    const state = states.get(address)
    if (!state) return false
    const initial = await enqueue(() => measureDirect(state, [point]))
    const rootPoint = initial.projected[0]
    if (!rootPoint || !currentGuard() || !isCurrentAddress(address)) return false
    const x = Math.round(rootPoint.x),
      y = Math.round(rootPoint.y)
    if (!Number.isInteger(x) || !Number.isInteger(y)) return false
    const actualLocalPoint = {
      x: (x - initial.map.b) / initial.map.a,
      y: (y - initial.map.d) / initial.map.c,
    }
    if (validateTarget && !(await validateTarget(actualLocalPoint))) return false
    if (!currentGuard() || !isCurrentAddress(address)) return false
    const checked = await enqueue(() => measureDirect(state, [actualLocalPoint]))
    if (
      !checked.projected[0] ||
      !sameRootCoordinate(checked.projected[0].x, x) ||
      !sameRootCoordinate(checked.projected[0].y, y) ||
      checked.map.a !== initial.map.a ||
      checked.map.b !== initial.map.b ||
      checked.map.c !== initial.map.c ||
      checked.map.d !== initial.map.d
    )
      return false
    if (!currentGuard() || !isCurrentAddress(address)) return false
    if (expected && (rootPoint.x !== expected.x || rootPoint.y !== expected.y)) return false
    // The caller must verify its target hit/nonce before invoking this method.
    contents.focus()
    if (!currentGuard() || !isCurrentAddress(address)) return false
    const finalGeometry = await enqueue(() => measureDirect(state, [actualLocalPoint]))
    if (
      !finalGeometry.projected[0] ||
      !sameRootCoordinate(finalGeometry.projected[0].x, x) ||
      !sameRootCoordinate(finalGeometry.projected[0].y, y) ||
      finalGeometry.map.a !== initial.map.a ||
      finalGeometry.map.b !== initial.map.b ||
      finalGeometry.map.c !== initial.map.c ||
      finalGeometry.map.d !== initial.map.d ||
      !currentGuard() ||
      !isCurrentAddress(address)
    )
      return false
    if (validateTarget && !(await validateTarget(actualLocalPoint))) return false
    if (!currentGuard() || !isCurrentAddress(address)) return false
    const input = (type: 'mouseMoved' | 'mousePressed' | 'mouseReleased', x: number, y: number) =>
      owner.sendInput(
        'Input.dispatchMouseEvent',
        { type, x, y, button: 'left', clickCount: 1 },
        undefined,
      )
    let pressMayBeDown = false
    let released = false
    try {
      if (!currentGuard() || !isCurrentAddress(address)) return false
      // Set before dispatch: Chromium may deliver the press even if its command
      // acknowledgement rejects or cancellation wins the acknowledgement race.
      pressMayBeDown = true
      await input('mousePressed', x, y)
      if (!currentGuard() || !isCurrentAddress(address)) return false
      await input('mouseReleased', x, y)
      released = true
      return true
    } finally {
      if (pressMayBeDown && !released) {
        // This path runs after cancellation or an uncertain input acknowledgement.
        // The press may have reached Chromium, so never release over the target.
        // Move the held pointer outside the viewport before draining the button.
        try {
          await input('mouseMoved', -1, -1)
        } finally {
          await input('mouseReleased', -1, -1)
        }
      }
    }
  }
  async function verifyOwner(address: FrameAddress, selector: string): Promise<boolean> {
    const state = states.get(address)
    if (!state) throw new Error('unknown frame address lease')
    return enqueue(async () => {
      const verify = () => {
        if (states.get(address) !== state)
          throw new Error('frame address lease is no longer current')
        assertCurrent(state.frame, state.capture)
        if (state.frame.processId !== state.nativeProcessId || state.frame.url !== state.nativeUrl)
          throw new Error('frame document or renderer process is no longer current')
        assertTargetWorld(state)
        const owner = metadata.lookup(state.ownerContextSession, state.ownerContext.contextId)
        if (!owner || owner.generation !== state.ownerContext.generation)
          throw new Error('parent frame document context is no longer current')
        for (const owner of state.ownerChain) {
          assertCurrent(owner.frame, state.capture)
          assertContext(state.capture, owner.context, owner.sessionId)
        }
        if (state.epoch !== sessionOwner.epoch)
          throw new Error('frame address lease is no longer current')
      }
      verify()
      const world = await isolatedWorld(state.ownerContext, state.ownerContextSession, 'owner')
      verify()
      const result = (await send(
        'Runtime.evaluate',
        {
          expression: `document.querySelector(${JSON.stringify(selector)})`,
          uniqueContextId: world.uniqueId,
          returnByValue: false,
        },
        state.ownerContextSession,
      )) as { result?: { objectId?: string } }
      const objectId = result.result?.objectId
      if (!objectId) {
        verify()
        return false
      }
      let described: { node?: { backendNodeId?: number } }
      try {
        verify()
        described = (await send('DOM.describeNode', { objectId }, state.ownerContextSession)) as {
          node?: { backendNodeId?: number }
        }
        verify()
      } finally {
        await send('Runtime.releaseObject', { objectId }, state.ownerContextSession)
      }
      verify()
      return described.node?.backendNodeId === state.backendNodeId
    })
  }
  function isCurrentAddress(address: FrameAddress): boolean {
    const state = states.get(address)
    if (!state || disposed || states.get(address) !== state) return false
    try {
      assertCurrent(state.frame, state.capture)
      if (state.frame.processId !== state.nativeProcessId || state.frame.url !== state.nativeUrl)
        return false
      assertTargetWorld(state)
      for (const ancestor of state.ownerChain) {
        assertCurrent(ancestor.frame, state.capture)
        assertContext(state.capture, ancestor.context, ancestor.sessionId)
      }
      return state.epoch === owner.epoch && states.get(address) === state
    } catch {
      return false
    }
  }
  async function observeFocus(address: FrameAddress, onChange: (focused: boolean) => void) {
    const state = states.get(address)
    if (!state) throw new Error('unknown frame address lease')
    const assertLease = () => {
      if (states.get(address) !== state || !isCurrentAddress(address))
        throw new Error('frame address lease is no longer current')
    }
    assertLease()
    let observers = focusObservers.get(address)
    if (!observers) focusObservers.set(address, (observers = new Set()))
    observers.add(onChange)
    try {
      if (!focusInitialized.has(address)) {
        await send(
          'Runtime.addBinding',
          { name: focusBindingName, executionContextName: runtime.worldNames.forPurpose('frame') },
          state.sessionId,
        )
        assertLease()
        const key = `${identity(state.sessionId)}\0${state.contextId}`
        const token = randomBytes(16).toString('hex')
        focusBindings.set(key, { state, token })
        const installed = await evaluate<boolean>(
          address,
          `(() => {
            const name = ${JSON.stringify(focusBindingName)};
            const remembered = globalThis.__holiFrameFocusBinding;
            const send = globalThis[name] ?? (remembered?.name === name ? remembered.send : undefined);
            if (typeof send !== 'function') throw new Error('focus binding missing');
            globalThis.__holiFrameFocusBinding = { name, send };
            globalThis.__holiFrameFocusObserver?.cleanup();
            const token = ${JSON.stringify(token)};
            const report = event => { if (event.isTrusted) send(JSON.stringify({type:event.type,token})); };
            addEventListener('focus', report, true); addEventListener('blur', report, true);
            globalThis.__holiFrameFocusObserver = { token, cleanup() {
              removeEventListener('focus', report, true); removeEventListener('blur', report, true);
            }};
            delete globalThis[${JSON.stringify(focusBindingName)}]; return true;
          })()`,
        )
        if (!installed) throw new Error('native focus observation was not installed')
        assertLease()
        focusInitialized.add(address)
      }
    } catch (error) {
      observers.delete(onChange)
      if (!observers.size) focusObservers.delete(address)
      throw error
    }
    return () => {
      const ownObservers = focusObservers.get(address)
      ownObservers?.delete(onChange)
      if (!ownObservers?.size) {
        focusObservers.delete(address)
        removeFocusBinding(state)
      }
    }
  }
  async function evaluate<T>(address: FrameAddress, expression: string): Promise<T> {
    const state = states.get(address)
    if (!state) throw new Error('unknown frame address lease')
    assertCurrent(state.frame, state.capture)
    if (state.frame.processId !== state.nativeProcessId || state.frame.url !== state.nativeUrl)
      throw new Error('frame document or renderer process is no longer current')
    for (const owner of state.ownerChain)
      assertContext(state.capture, owner.context, owner.sessionId)
    const initialWorld = assertTargetWorld(state)
    if (state.epoch !== owner.epoch) throw new Error('frame address lease is no longer current')
    const result = (await send(
      'Runtime.evaluate',
      {
        expression,
        uniqueContextId: initialWorld.uniqueId,
        returnByValue: true,
        awaitPromise: true,
      },
      state.sessionId,
      false,
    )) as { result?: { value?: T }; exceptionDetails?: unknown }
    if (states.get(address) !== state) throw new Error('frame address lease is no longer current')
    assertCurrent(state.frame, state.capture)
    assertTargetWorld(state)
    if (state.frame.processId !== state.nativeProcessId || state.frame.url !== state.nativeUrl)
      throw new Error('frame document or renderer process is no longer current')
    for (const owner of state.ownerChain)
      assertContext(state.capture, owner.context, owner.sessionId)
    assertTargetWorld(state)
    if (state.epoch !== owner.epoch) throw new Error('frame address lease is no longer current')
    if (result.exceptionDetails) throw new Error('isolated frame evaluation failed')
    return result.result?.value as T
  }
  function revoke(capture: FrameCapture) {
    revoked.add(capture as object)
    for (const state of [...(captureStates.get(capture as object) ?? [])]) retire(state)
    leases.delete(capture as object)
  }
  function dispose() {
    if (disposed) return
    disposed = true
    owner.dispose()
    contents.removeListener('render-process-gone', revokeAll)
    contents.removeListener('destroyed', revokeAll)
    invalidate()
  }
  const revokeAll = () => {
    for (const capture of [...captureStates.keys()]) revoke(capture as FrameCapture)
  }
  contents.on('render-process-gone', revokeAll)
  contents.on('destroyed', revokeAll)
  return Object.freeze({
    resolve,
    evaluate,
    verifyOwner,
    projectDirectPoints,
    visibleClip,
    clickDirect,
    captureGeometry,
    isCurrent: (address: FrameAddress) => isCurrentAddress(address),
    observeFocus,
    revoke,
    dispose,
  })
}
