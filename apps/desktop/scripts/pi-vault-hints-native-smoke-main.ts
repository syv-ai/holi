import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { app, BrowserWindow, ipcMain, session } from 'electron'
import { Terminal as HeadlessTerminal } from '@xterm/headless'
import { createBridgeServer } from '../src/main/bridge/server'
import { createPiTuiContext } from '../src/plugins/agent/test/fixtures/pi-tui-context'
import {
  agentCapabilities,
  type AgentCapabilitiesDeps,
} from '../src/plugins/agent/main/host/capabilities'

const root = process.env.HOLI_1366_ROOT!
const evidence = process.env.HOLI_1366_EVIDENCE!
const bin = process.env.HOLI_1366_BIN!
const nodeBin = process.env.HOLI_1366_NODE!
const helper = process.env.HOLI_1366_HELPERS!
const ptyHelper = process.env.HOLI_1366_PTY_HELPER!
assert(
  root && evidence && bin && nodeBin && helper && ptyHelper,
  'Native fixture admission missing',
)
let helpers: Parameters<typeof createPiTuiContext>[0]['helpers']
type NativeHandle = Awaited<
  ReturnType<NonNullable<Parameters<typeof createPiTuiContext>[0]['startOwned']>>
>
let startOwnedPty: (
  options: Record<string, unknown>,
) => Promise<NativeHandle & { waitForNativePid(timeout: number): Promise<number> }>
const primaryRemote = 'native-fixture/pi-links'
const allowedRemotes = new Set([primaryRemote, 'native-fixture/pi-links-other'])
const bridge = createBridgeServer()
const abort = new AbortController()
type Context = Awaited<ReturnType<typeof createPiTuiContext>>
type OwnedContext = {
  remote: string
  sessionId: string
  terminalId: string | null
  terminalIds: string[]
  context: Context
  registered: boolean
  closeWork?: Promise<void>
}
type Presentation = {
  owner: OwnedContext
  terminalId: string | null
  epoch: number
  lease(): boolean
  detach(): void
  mirror: string
  attachmentEpoch: number
}
const contexts: OwnedContext[] = []
const retained = new Map<string, OwnedContext>()
const owners: Array<{ directory: string | null; removed: boolean; nativeDrained: boolean }> = []
const launches: Array<{
  remote: string
  pid: number
  stateDirectory: string
  argv: string[]
  handle: NativeHandle
  receipt?: { drained: boolean }
}> = []
const writes: Array<{
  id: string
  data: string
  remote: string
  sessionId: string
  presentationEpoch: number
  leaseId: string
  attachmentEpoch: number
  order: number
  at: number
  applied: boolean
  protocol: { replay: number; kind: string; queryIndex: number | null } | null
}> = []
let navigationWitness = false
let eventOrder = 0
const stamp = () => ({ order: ++eventOrder, at: Date.now() })
const binding = (presentation: Presentation) => ({
  remote: presentation.owner.remote,
  sessionId: presentation.owner.sessionId,
  terminalId: presentation.terminalId,
  epoch: presentation.epoch,
  leaseId: `presentation-${presentation.epoch}`,
  attachmentEpoch: presentation.attachmentEpoch,
  live: presentation.lease(),
})
const protocolReplays: Array<
  ReturnType<typeof binding> & {
    outputBytes: number
    focusMode: string | null
    queries: Array<{ query: string; reply: string }>
  }
> = []
const deliveries: Array<
  ReturnType<typeof binding> & {
    order: number
    at: number
    bytes: number
    nativeBytes: number
  }
> = []
const redraws: Array<
  ReturnType<typeof binding> & {
    order: number
    at: number
    input: string
    applied: boolean
    outputBefore: number
    deliveryBefore: number
    provenance: string
  }
> = []
type HeldAttachment = {
  receipt: ReturnType<typeof binding> & {
    id: string
    physicalIds: ReturnType<typeof contextProof>['physicalIds']
    captured?: ReturnType<typeof stamp>
    released?: ReturnType<typeof stamp>
    disposed?: ReturnType<typeof stamp>
    releaseReason?: string
    leaseLiveAtCapture?: boolean
    leaseLiveAtRelease?: boolean
    staleRefused?: boolean
    detached?: boolean
    currentBefore?: ReturnType<typeof binding>
    currentAfter?: ReturnType<typeof binding>
  }
  wait: Promise<void>
  release(reason: string): void
  captured: Promise<void>
  capture(): void
  work?: Promise<string>
}
const heldAttachments: HeldAttachment[] = []
const opened: string[] = []
const operations: string[] = []
const operationOwners: Array<{
  name: string
  remote: string
  sessionId: string
  terminalId: string | null
  presentationEpoch: number
}> = []
let win: BrowserWindow
let selected: Presentation | undefined
let presentationEpoch = 0
let cleanupWork: Promise<void> | undefined
let starting: Promise<unknown> | undefined
let failure: string | undefined
let geometry: { cols: number; rows: number } | undefined
const resizeReceipts: Array<{
  requested: { cols: number; rows: number }
  applied: { columns: number; rows: number }
  outputBefore: number
  nativePid: number
  terminalId: string
  remote: string
  sessionId: string
  presentationEpoch: number
}> = []
let resizeTail: Promise<void> = Promise.resolve()
const pending = new Set<Promise<unknown>>()
const track = async <T>(work: Promise<T>): Promise<T> => {
  pending.add(work)
  try {
    return await work
  } finally {
    pending.delete(work)
  }
}
const lease = () => !abort.signal.aborted && !cleanupWork
const ownerLease = (owner: OwnedContext) =>
  lease() && owner.registered && retained.get(owner.remote) === owner && !owner.closeWork
const nativeEvents: string[] = []
const nativePids: number[] = []
const state = (owner: OwnedContext) => ({
  remote: owner.remote,
  sessionId: owner.sessionId,
  terminalId: owner.terminalId,
  sessions: owner.context.sessions.sessions(),
  terminals: owner.context.terminals.list(),
})
const contextProof = (owner: OwnedContext) => ({
  ...owner.context.snapshot(),
  ...state(owner),
  registered: owner.registered,
  nativePids: owner.context
    .snapshot()
    .native.filter((native) => native.hostSession === owner.sessionId)
    .map((native) => native.nativePid),
  output: owner.terminalId ? owner.context.terminals.snapshot(owner.terminalId).output : '',
  terminalSnapshots: owner.terminalIds.map((id) => ({
    id,
    ...owner.context.terminals.snapshot(id),
  })),
  physicalIds: owner.context
    .snapshot()
    .native.filter((native) => native.hostSession === owner.sessionId)
    .map((native) => {
      const launch = launches.find(
        (launch) =>
          launch.remote === owner.remote && launch.stateDirectory === native.stateDirectory,
      )
      assert(launch && launch.pid === native.nativePid, 'Provider process receipt mismatch')
      return {
        remote: owner.remote,
        sessionId: native.hostSession,
        terminalId: owner.terminalId,
        nativePid: native.nativePid,
        stateDirectory: native.stateDirectory,
        argv: native.argv,
        receipt: native.receipt ?? null,
        failure: native.failure ?? null,
      }
    }),
  writes: writes.filter((write) => write.sessionId === owner.sessionId),
  modelRequests: owner.context.model.requests,
  modelStreams: owner.context.model.streams,
  snapshot: owner.context.snapshot(),
})
const proof = async () => {
  await new Promise<void>((resolve) => setImmediate(resolve))
  const owner = selected?.owner
  const output = owner?.terminalId ? owner.context.terminals.snapshot(owner.terminalId).output : ''
  return {
    native:
      win && !win.isDestroyed()
        ? { visible: win.isVisible(), focused: win.isFocused(), events: nativeEvents }
        : null,
    offset: Buffer.byteLength(output),
    output,
    writes,
    opened,
    operations,
    operationOwners,
    terminalId: owner?.terminalId ?? null,
    sessionId: owner?.sessionId ?? null,
    modelRequests: owner?.context.model.requests ?? [],
    modelStreams: owner?.context.model.streams ?? [],
    remote: owner?.remote ?? primaryRemote,
    owners,
    containment: contexts.map((owner) => ({
      remote: owner.remote,
      probes: owner.context.snapshot().native.filter((native) => !native.hostSession),
    })),
    launches: launches.map(({ handle, ...launch }) => ({
      ...launch,
      failure: handle.failure?.message,
    })),
    geometry,
    resizeReceipts,
    protocolReplays,
    deliveries,
    redraws,
    delayedAttachments: heldAttachments.map((held) => held.receipt),
    nativePids,
    presentationEpoch,
    presentation: selected && {
      ...binding(selected),
      mirror: selected.mirror,
    },
    remotes: Object.fromEntries(
      [...retained].map(([remote, owner]) => [remote, contextProof(owner)]),
    ),
    contexts: contexts.map(contextProof),
    error: failure,
    snapshot: owner?.context.snapshot(),
  }
}
const closeContext = (owner: OwnedContext) => {
  owner.registered = false
  if (retained.get(owner.remote) === owner) retained.delete(owner.remote)
  return (owner.closeWork ??= owner.context.close())
}
const cleanup = () => {
  abort.abort(new Error('Native fixture closing'))
  for (const held of heldAttachments) held.release('shutdown')
  selected?.detach()
  presentationEpoch++
  return (cleanupWork ??= (async () => {
    const errors: unknown[] = []
    await starting?.catch(() => {})
    await Promise.allSettled([...pending])
    await resizeTail
    for (const owner of [...contexts].reverse()) {
      try {
        await closeContext(owner)
      } catch (error) {
        errors.push(error)
      }
    }
    let bridgeClosed = false
    try {
      await bridge.stop()
      bridgeClosed = true
    } catch (error) {
      errors.push(error)
    }
    await writeFile(
      join(evidence, 'native-proof.json'),
      JSON.stringify(
        {
          ...(await proof()),
          cleanup: {
            bridgeClosed,
            ownersDrained: owners.every((owner) => owner.removed && owner.nativeDrained),
          },
          errors: errors.map(String),
        },
        null,
        2,
      ),
    )
    if (errors.length) throw new AggregateError(errors, 'Native cleanup failed')
  })())
}
const observeProtocol = async (recipient: ReturnType<typeof binding>, output: string) => {
  const terminal = new HeadlessTerminal({
    cols: geometry?.cols ?? 80,
    rows: geometry?.rows ?? 24,
    allowProposedApi: true,
  })
  const queries: Array<{ query: string; reply: string }> = []
  let cursorQuery = false
  terminal.parser.registerCsiHandler({ final: 'n' }, (params) => {
    cursorQuery = params.length === 1 && params[0] === 6
    return false
  })
  terminal.onData((reply) => {
    if (cursorQuery && /^\x1b\[\d+;\d+R$/.test(reply)) {
      queries.push({ query: '\x1b[6n', reply })
      cursorQuery = false
    }
  })
  await new Promise<void>((resolve) => terminal.write(output, resolve))
  const observation = {
    ...recipient,
    outputBytes: Buffer.byteLength(output),
    focusMode: terminal.modes.sendFocusMode ? '\x1b[?1004h' : null,
    queries,
  }
  terminal.dispose()
  return observation
}
const attachPresentation = async (presentation: Presentation, held?: HeldAttachment) => {
  const { owner, terminalId, lease: currentLease } = presentation
  if (!terminalId || !currentLease()) return ''
  const attachmentEpoch = ++presentation.attachmentEpoch
  const attachedLease = () => currentLease() && presentation.attachmentEpoch === attachmentEpoch
  assert(owner.context.terminals.claim(terminalId, currentLease), 'Native claim refused')
  const attachment = await owner.context.terminals.attach(terminalId, currentLease, (data) => {
    if (!attachedLease()) return
    presentation.mirror += data
    const delivery = {
      ...binding(presentation),
      ...stamp(),
      bytes: Buffer.byteLength(data),
      nativeBytes: Buffer.byteLength(presentation.mirror),
    }
    deliveries.push(delivery)
    if (!win.isDestroyed())
      win.webContents.send('plugin:agent', {
        remote: owner.remote,
        name: 'pty-data',
        fixtureDelivery: navigationWitness ? delivery.order : undefined,
        payload: { id: terminalId, data },
      })
  })
  if (held) {
    assert(attachment, 'Held native attachment was not created')
    held.receipt.leaseLiveAtCapture = currentLease()
    held.receipt.captured = stamp()
    held.capture()
    await held.wait
  }
  if (!attachment) {
    assert(!currentLease(), 'Native attachment refused')
    return ''
  }
  if (!attachedLease()) {
    attachment.detach()
    if (held) {
      held.receipt.staleRefused = true
      held.receipt.detached = true
      held.receipt.disposed = stamp()
      held.receipt.currentAfter = selected && binding(selected)
    }
    return ''
  }
  presentation.detach()
  presentation.detach = attachment.detach
  presentation.mirror = attachment.output
  return attachment.output
}
const selectOwner = async (owner: OwnedContext) => {
  assert(ownerLease(owner), 'Native owner unavailable')
  selected?.detach()
  const epoch = ++presentationEpoch
  const presentation: Presentation = {
    owner,
    terminalId: owner.context.sessions.terminalOf(owner.sessionId),
    epoch,
    lease: () => ownerLease(owner) && selected === presentation && presentationEpoch === epoch,
    detach: () => {},
    mirror: '',
    attachmentEpoch: 0,
  }
  owner.terminalId = presentation.terminalId
  if (owner.terminalId && !owner.terminalIds.includes(owner.terminalId))
    owner.terminalIds.push(owner.terminalId)
  selected = presentation
  await attachPresentation(presentation)
  return presentation
}
const present = async (input: { remote: string }) => {
  assert(lease() && allowedRemotes.has(input.remote), 'Unowned fixture remote')
  const owner = retained.get(input.remote)
  assert(owner, 'Native owner unavailable')
  const presentation = await selectOwner(owner)
  assert(presentation.lease(), 'Native presentation superseded')
  return { ...state(owner), presentation: binding(presentation) }
}
const start = async (input: {
  cols: number
  rows: number
  remote?: string
  mode?: 'success'
  prompt?: string
}) => {
  assert(lease() && !starting, 'Native start already pending or fixture closing')
  assert(Number.isInteger(input.cols) && input.cols >= 20 && input.cols <= 300)
  assert(Number.isInteger(input.rows) && input.rows >= 8 && input.rows <= 120)
  assert(input.mode === undefined || input.mode === 'success')
  const prompt = input.prompt ?? 'Reply with a short fixture acknowledgement.'
  assert(typeof prompt === 'string' && prompt.length > 0 && prompt.length <= 1024)
  navigationWitness = true
  const remote = input.remote ?? primaryRemote
  assert(allowedRemotes.has(remote), 'Unowned fixture remote')
  starting = (async () => {
    assert(!retained.has(remote), 'Original native owner already retained')
    assert(lease(), 'Native fixture closing')
    const context = await createPiTuiContext({
      root,
      bin,
      remote,
      helpers,
      nodeBin,
      onOwned: (owner) => owners.push(owner),
      startOwned: async (options) => {
        const handle = await startOwnedPty(options)
        try {
          const pid = await handle.waitForNativePid(5000)
          assert(Number.isSafeInteger(pid) && pid > 1, 'Native PTY identity missing')
          nativePids.push(pid)
          const entry = {
            remote,
            pid,
            stateDirectory: String(options.stateDirectory),
            argv: options.args as string[],
            handle,
            receipt: undefined as { drained: boolean } | undefined,
          }
          launches.push(entry)
          return {
            nativePid: pid,
            get output() {
              return handle.output
            },
            get failure() {
              return handle.failure
            },
            get nativeExit() {
              return handle.nativeExit
            },
            waitForExit: () => handle.waitForExit(),
            write: (data) => handle.write(data),
            resize: (cols, rows, currentLease) => handle.resize(cols, rows, currentLease),
            close: async () => (entry.receipt = await handle.close()),
          }
        } catch (error) {
          await handle.close()
          throw error
        }
      },
    })
    const transport = { ...context.terminals }
    const namespace = 'pi-' + randomBytes(6).toString('hex') + ':'
    const physical = (id: string) => {
      assert(id.startsWith(namespace), 'Foreign physical terminal')
      return id.slice(namespace.length)
    }
    Object.assign(context.terminals, {
      open: (args: Parameters<typeof transport.open>[0]) => {
        const result = transport.open(args)
        return result.ok ? { ...result, id: namespace + result.id } : result
      },
      list: () =>
        transport.list().map((terminal) => ({ ...terminal, id: namespace + terminal.id })),
      close: (id: string) => transport.close(physical(id)),
      claim: (id: string, currentLease: () => boolean) =>
        transport.claim(physical(id), currentLease),
      attach: (
        id: string,
        ...args: Parameters<typeof transport.attach> extends [string, ...infer Rest] ? Rest : never
      ) => transport.attach(physical(id), ...args),
      discard: (id: string, currentLease: () => boolean) =>
        transport.discard(physical(id), currentLease),
      paste: (id: string, text: string, currentLease: () => boolean) =>
        transport.paste(physical(id), text, currentLease),
      write: (
        id: string,
        ...args: Parameters<typeof transport.write> extends [string, ...infer Rest] ? Rest : never
      ) => transport.write(physical(id), ...args),
      resize: (
        id: string,
        ...args: Parameters<typeof transport.resize> extends [string, ...infer Rest] ? Rest : never
      ) => transport.resize(physical(id), ...args),
      snapshot: (id: string) => transport.snapshot(physical(id)),
    } satisfies typeof context.terminals)
    const owner: OwnedContext = {
      remote,
      sessionId: 'p' + randomBytes(6).toString('hex'),
      terminalId: null,
      terminalIds: [],
      context,
      registered: true,
    }
    contexts.push(owner)
    retained.set(remote, owner)
    assert(ownerLease(owner), 'Native fixture closing')
    const started = await context.sessions.start(
      'pi',
      {
        sessionId: owner.sessionId,
        cols: input.cols,
        rows: input.rows,
        prompt,
      },
      () => ownerLease(owner),
    )
    assert(started.ok, 'Native session refused')
    const presentation = await selectOwner(owner)
    assert(presentation.lease() && owner.terminalId, 'Native terminal missing')
    return { ...state(owner), presentation: binding(presentation) }
  })()
  try {
    return await starting
  } finally {
    starting = undefined
  }
}
const disabled = async (): Promise<never> => {
  throw new Error('Unsupported fixture capability')
}
const capabilities = (presentation: Presentation) => {
  const { owner, lease: currentLease } = presentation
  const context = owner.context
  return agentCapabilities({
    liveRemote: () => (currentLease() ? owner.remote : null),
    presentationLease: () => currentLease,
    own: context.sessions,
    sessions: {
      ensure: async () => {},
      sessions: () => [],
      past: () => [],
      watched: () => false,
      open: disabled,
      start: disabled,
      launch: disabled,
      send: disabled,
      message: disabled,
      stop: disabled,
      respawn: disabled,
      duplicate: disabled,
    } as AgentCapabilitiesDeps['sessions'],
    terminals: {
      list: () => context.terminals.list(),
      claim: (id, claimLease) =>
        id === presentation.terminalId && claimLease === currentLease && currentLease()
          ? context.terminals.claim(id, currentLease)
          : false,
      close: async (id) => {
        if (currentLease() && id === presentation.terminalId) await context.terminals.close(id)
      },
      attach: async (id, claimLease) =>
        id === presentation.terminalId && claimLease === currentLease
          ? attachPresentation(presentation)
          : '',
    },
    jobs: {
      sessions: () => [],
      has: () => false,
      start: disabled,
      message: () => {},
      reply: () => null,
      stop: disabled,
    },
    fenced: { start: disabled },
    providers: () => [],
    defaultProvider: async () => 'pi',
    commitNow: async () => {},
  })
}
const checkSender = (event: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent) => {
  assert(
    win && event.sender === win.webContents && event.senderFrame === win.webContents.mainFrame,
    'Unowned fixture sender',
  )
}
ipcMain.on('plugin:agent', (event, value) => {
  checkSender(event)
  if (
    contexts.length === 0 &&
    lease() &&
    value.remote === primaryRemote &&
    value.name === 'pty-resize' &&
    value.payload?.id === 'pi-pending'
  ) {
    const { cols, rows } = value.payload
    if (Number.isInteger(cols) && Number.isInteger(rows)) geometry = { cols, rows }
    return
  }
  const presentation = selected
  if (!presentation?.lease()) return
  const { owner, terminalId, lease: currentLease, epoch } = presentation
  if (value.remote !== owner.remote || !terminalId || value.payload?.id !== terminalId) return
  const context = owner.context
  if (value.name === 'pty-resize') {
    const requested = { cols: value.payload.cols, rows: value.payload.rows }
    if (
      !Number.isInteger(requested.cols) ||
      !Number.isInteger(requested.rows) ||
      requested.cols < 1 ||
      requested.rows < 1 ||
      requested.cols > 1000 ||
      requested.rows > 1000
    )
      return
    geometry = requested
    resizeTail = resizeTail
      .then(async () => {
        if (!currentLease()) return
        const applied = (await context.terminals.resize(
          terminalId,
          requested.cols,
          requested.rows,
          currentLease,
        )) as { columns: number; rows: number; nativePid?: number; outputBefore?: number } | null
        if (!applied || !currentLease()) return
        const physical = contextProof(owner).physicalIds.find(
          (physical) => physical.terminalId === terminalId,
        )
        assert(
          Number.isSafeInteger(applied.nativePid) && applied.nativePid === physical?.nativePid,
          'Resize receipt missing exact native PID',
        )
        assert(
          Number.isSafeInteger(applied.outputBefore) && applied.outputBefore! >= 0,
          'Resize receipt missing native output baseline',
        )
        resizeReceipts.push({
          requested,
          applied: { columns: applied.columns, rows: applied.rows },
          outputBefore: applied.outputBefore!,
          nativePid: applied.nativePid!,
          terminalId,
          remote: owner.remote,
          sessionId: owner.sessionId,
          presentationEpoch: epoch,
        })
      })
      .catch((error) => {
        failure = String(error)
        stop()
      })
  } else if (value.name === 'pty-write') {
    assert(typeof value.payload.data === 'string' && value.payload.data.length <= 65536)
    const receipt = {
      id: terminalId,
      data: value.payload.data as string,
      remote: owner.remote,
      sessionId: owner.sessionId,
      presentationEpoch: epoch,
      leaseId: `presentation-${epoch}`,
      attachmentEpoch: presentation.attachmentEpoch,
      ...stamp(),
      applied: false,
      protocol: null as { replay: number; kind: string; queryIndex: number | null } | null,
    }
    const recipient = binding(presentation)
    writes.push(receipt)
    resizeTail = resizeTail
      .then(async () => {
        if (!currentLease()) return
        if (navigationWitness) {
          const replayIndex = protocolReplays.length
          const replay = await observeProtocol(
            recipient,
            context.terminals.snapshot(terminalId).output,
          )
          if (!currentLease()) return
          protocolReplays.push(replay)
          const prior = writes.filter(
            (write) =>
              write.protocol &&
              protocolReplays[write.protocol.replay]?.epoch === recipient.epoch &&
              protocolReplays[write.protocol.replay]?.attachmentEpoch === recipient.attachmentEpoch,
          )
          const queryIndex = replay.queries.findIndex(
            (query, index) =>
              query.reply === receipt.data &&
              !prior.some((write) => write.protocol?.queryIndex === index),
          )
          if (queryIndex >= 0)
            receipt.protocol = { replay: replayIndex, kind: 'cursor-position', queryIndex }
          else if (
            receipt.data === '\x1b[O' &&
            replay.focusMode === '\x1b[?1004h' &&
            !prior.some((write) => write.protocol?.kind === 'focus-out')
          )
            receipt.protocol = { replay: replayIndex, kind: 'focus-out', queryIndex: null }
        }
        const before = context.terminals.snapshot(terminalId).inputs.length
        await context.terminals.write(terminalId, receipt.data, currentLease)
        receipt.applied = context.terminals
          .snapshot(terminalId)
          .inputs.slice(before)
          .includes(receipt.data)
      })
      .catch((error) => {
        failure = String(error)
        stop()
      })
  }
})
const run = async (
  event: Electron.IpcMainInvokeEvent,
  operation: { path: string; input?: any },
) => {
  checkSender(event)
  if (operation.path === 'fixture.start') return { ok: true, data: await start(operation.input) }
  if (operation.path === 'fixture.present')
    return { ok: true, data: await track(present(operation.input)) }
  if (operation.path === 'fixture.hintBoundary') {
    assert(navigationWitness && selected && selected.lease())
    return { ok: true, data: { ...binding(selected), ...stamp(), writes } }
  }
  if (operation.path === 'fixture.navigationCommit') {
    assert(selected && selected.lease() && Number.isSafeInteger(operation.input?.rendererEpoch))
    return {
      ok: true,
      data: { ...binding(selected), ...stamp(), rendererEpoch: operation.input.rendererEpoch },
    }
  }
  if (operation.path === 'fixture.holdAttachment') {
    const presentation = selected
    assert(
      presentation &&
        presentation.lease() &&
        presentation.terminalId &&
        !heldAttachments.some((held) => !held.receipt.released),
    )
    let releaseWait!: () => void
    let capture!: () => void
    const held: HeldAttachment = {
      receipt: {
        ...binding(presentation),
        attachmentEpoch: presentation.attachmentEpoch + 1,
        id: `held-${presentation.epoch}`,
        physicalIds: contextProof(presentation.owner).physicalIds,
      },
      wait: new Promise<void>((resolve) => {
        releaseWait = resolve
      }),
      captured: new Promise<void>((resolve) => {
        capture = resolve
      }),
      capture: () => capture(),
      release: (reason) => {
        if (held.receipt.released) return
        clearTimeout(timer)
        held.receipt.released = stamp()
        held.receipt.releaseReason = reason
        held.receipt.leaseLiveAtRelease = presentation.lease()
        held.receipt.currentBefore = selected && binding(selected)
        releaseWait()
      },
    }
    const timer = setTimeout(() => {
      failure = 'Held native attachment deadline'
      held.release('deadline')
      held.capture()
    }, 10000)
    heldAttachments.push(held)
    held.work = track(attachPresentation(presentation, held))
    void held.work.catch((error) => {
      failure = String(error)
      held.release('failure')
      held.capture()
    })
    await held.captured
    assert(held.receipt.captured && !held.receipt.released, 'Native attachment capture failed')
    return { ok: true, data: held.receipt }
  }
  if (operation.path === 'fixture.releaseAttachment') {
    const held = heldAttachments.find((held) => held.receipt.id === operation.input?.id)
    assert(
      held &&
        selected?.lease() &&
        selected.epoch > held.receipt.epoch &&
        selected.owner.remote === held.receipt.remote,
    )
    held.release('restored')
    await held.work
    return { ok: true, data: held.receipt }
  }
  if (operation.path === 'fixture.redraw') {
    const presentation = selected
    assert(presentation && presentation.lease() && presentation.terminalId)
    const { owner, terminalId, lease: currentLease } = presentation
    assert(
      owner.context.model.requests.length > 0 &&
        owner.context.model.streams.length > 0 &&
        owner.context.model.streams.every((stream) => stream.closed),
      'Native turn is not complete',
    )
    const redraw = {
      ...binding(presentation),
      ...stamp(),
      input: 'f',
      applied: false,
      outputBefore: Buffer.byteLength(owner.context.terminals.snapshot(terminalId).output),
      deliveryBefore: deliveries.at(-1)?.order ?? 0,
      provenance: 'owned-native-editor-redraw',
    }
    redraws.push(redraw)
    const before = owner.context.terminals.snapshot(terminalId).inputs.length
    await track(owner.context.terminals.write(terminalId, 'f', currentLease))
    redraw.applied = owner.context.terminals.snapshot(terminalId).inputs.slice(before).includes('f')
    if (currentLease()) operations.push('fixture.native-editor-redraw')
    return { ok: true, data: null }
  }
  if (operation.path === 'fixture.proof') return { ok: true, data: await proof() }
  if (operation.path === 'fixture.capture') {
    assert(lease() && win && !win.isDestroyed(), 'Native capture window is unavailable')
    let onAbort: (() => void) | undefined
    const cancelled = new Promise<never>((_resolve, reject) => {
      onAbort = () => reject(new Error('Native capture cancelled'))
      abort.signal.addEventListener('abort', onAbort, { once: true })
    })
    try {
      const image = await track(
        Promise.race([
          win.webContents.capturePage(undefined, { stayHidden: true, stayAwake: false }),
          cancelled,
        ]),
      )
      assert(lease(), 'Native capture cancelled')
      if (image.isEmpty()) throw new Error('Native capture was empty')
      return { ok: true, data: image.toPNG().toString('base64') }
    } finally {
      if (onAbort) abort.signal.removeEventListener('abort', onAbort)
    }
  }
  if (operation.path === 'fixture.quit') {
    await cleanup()
    setTimeout(() => app.quit(), 100)
    return { ok: true, data: null }
  }
  if (
    operation.path === 'cap.run' &&
    contexts.length === 0 &&
    lease() &&
    operation.input?.remote === primaryRemote &&
    operation.input?.name === 'agent.attach' &&
    JSON.parse(operation.input.paramsJson ?? '{}').id === 'pi-pending'
  )
    return { ok: true, data: '' }
  const presentation = selected
  if (
    operation.path !== 'cap.run' ||
    !presentation?.lease() ||
    operation.input?.remote !== presentation.owner.remote
  )
    return { ok: false, message: 'Unowned fixture capability' }
  const { owner, terminalId, lease: currentLease, epoch } = presentation
  const name = operation.input.name
  const params = JSON.parse(operation.input.paramsJson ?? '{}')
  if (
    ['id', 'attach', 'fork', 'session', 'target'].some(
      (key) =>
        params[key] !== undefined &&
        params[key] !==
          (['agent.attach', 'agent.detach'].includes(name) ? terminalId : owner.sessionId),
    ) ||
    ![
      'agent.sessions',
      'agent.terminals',
      'agent.attach',
      'agent.detach',
      'agent.open',
      'agent.history',
      'agent.watched',
      'agent.turns',
      'agent.providers',
    ].includes(name) ||
    (name === 'agent.open' && params.attach !== owner.sessionId)
  )
    return { ok: false, message: 'Unowned fixture target' }
  operations.push(name)
  operationOwners.push({
    name,
    remote: owner.remote,
    sessionId: owner.sessionId,
    terminalId,
    presentationEpoch: epoch,
  })
  const table = capabilities(presentation) as unknown as Record<
    string,
    { params(raw: unknown): unknown; run(ctx: unknown, params: unknown): unknown }
  >
  const capability = table[name]
  if (!capability) return { ok: false, message: 'Unsupported fixture capability ' + name }
  return track(
    (async () => {
      if (!currentLease()) return { ok: false, message: 'Native presentation superseded' }
      const data = await capability.run(
        { remote: owner.remote, root: join(owner.context.snapshot().directory, 'vault') },
        capability.params(params),
      )
      if (!currentLease()) return { ok: false, message: 'Native presentation superseded' }
      if (name === 'agent.open') {
        const nextId = owner.context.sessions.terminalOf(owner.sessionId)
        if (nextId !== terminalId) await selectOwner(owner)
      }
      return { ok: true, data }
    })(),
  )
}
ipcMain.handle('holi:trpc', async (event, operation) => {
  try {
    return await run(event, operation)
  } catch (error) {
    failure = String(error)
    stop()
    return { ok: false, message: failure }
  }
})
ipcMain.handle('holi:openExternal', (event, url) => {
  checkSender(event)
  assert(url === 'https://example.invalid/fixture', 'Unexpected native link')
  opened.push(url)
})
ipcMain.handle('window:is-visible', (event) => {
  checkSender(event)
  return true
})
app.setName('Holi Pi vault link acceptance 1366')
if (process.platform === 'darwin') app.setActivationPolicy('prohibited')
app.on('activate', () => {
  nativeEvents.push('activate')
  failure = 'Native activation observed'
  stop()
})
for (const name of ['home', 'userData', 'appData', 'sessionData'] as const) {
  mkdirSync(join(root, name), { recursive: true })
  app.setPath(name, join(root, name))
}
const stop = () => {
  void cleanup().then(
    () => app.exit(failure ? 1 : 0),
    (error) => {
      console.error(error)
      app.exit(1)
    },
  )
}
app.on('before-quit', (event) => {
  if (!cleanupWork) {
    event.preventDefault()
    stop()
  }
})
process.once('SIGINT', stop)
process.once('SIGTERM', stop)
app.on('window-all-closed', stop)
void (async () => {
  try {
    const nativeHelpers = await import(helper)
    helpers = {
      ...nativeHelpers,
      createLocalModelServer: () =>
        nativeHelpers.createLocalModelServer({ holdFirstResponse: false }),
    }
    ;({ startOwnedPty } = await import(ptyHelper))
    await app.whenReady()
    await bridge.start()
    const ses = session.defaultSession
    ses.setPermissionRequestHandler((_wc, _permission, callback) => callback(false))
    ses.setPermissionCheckHandler(() => false)
    ses.webRequest.onBeforeRequest(
      { urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] },
      (_details, callback) => callback({ cancel: true }),
    )
    ses.on('will-download', (_event, item) => item.cancel())
    win = new BrowserWindow({
      width: 980,
      height: 680,
      show: false,
      focusable: false,
      webPreferences: {
        preload: join(root, 'preload.cjs'),
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        webSecurity: true,
        backgroundThrottling: false,
      },
    })
    const rejectActivation = (event: 'show' | 'focus') => {
      nativeEvents.push(event)
      failure = 'Native window activation was observed: ' + event
      void cleanup().then(
        () => app.exit(1),
        () => app.exit(1),
      )
    }
    win.on('show', () => rejectActivation('show'))
    win.on('focus', () => rejectActivation('focus'))
    win.on('blur', () => nativeEvents.push('blur'))
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    win.webContents.on('will-navigate', (event) => event.preventDefault())
    win.webContents.on('will-redirect', (event) => event.preventDefault())
    win.webContents.on('console-message', (_event, level, message) =>
      console.log('renderer[' + level + '] ' + message),
    )
    win.on('close', (event) => {
      if (!cleanupWork) {
        event.preventDefault()
        stop()
      }
    })
    await win.loadFile(join(root, 'renderer/index.html'))
  } catch (error) {
    failure = String(error)
    console.error(error)
    await cleanup()
    app.exit(1)
  }
})()
