import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { execFile } from 'node:child_process'
import { writeFile } from 'node:fs/promises'
import { mkdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { app, BrowserWindow, ipcMain, session } from 'electron'
import { createBridgeServer } from '../src/main/bridge/server'
import { createCodexTuiContext } from '../src/plugins/agent/test/fixtures/codex-tui-context'
import {
  agentCapabilities,
  type AgentCapabilitiesDeps,
} from '../src/plugins/agent/main/host/capabilities'

const root = process.env.HOLI_1192_ROOT!
const evidence = process.env.HOLI_1192_EVIDENCE!
const bin = process.env.HOLI_1192_BIN!
const helper = process.env.HOLI_1192_HELPER!
const node = process.env.HOLI_1192_NODE!
assert(root && evidence && bin && helper && node, 'Native fixture admission missing')
const primaryRemote = 'fixture/codex-links'
const allowedRemotes = new Set([primaryRemote, 'fixture/codex-links-other'])
const bridge = createBridgeServer()
const abort = new AbortController()
type Context = Awaited<ReturnType<typeof createCodexTuiContext>>
type OwnedContext = {
  remote: string
  sessionId: string
  terminalId: string | null
  terminalIds: string[]
  context: Context
  mode: 'success' | 'approval' | 'held'
  nativePids: number[]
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
const containment: unknown[] = []
const writes: Array<{
  id: string
  data: string
  remote: string
  sessionId: string
  presentationEpoch: number
  applied: boolean
}> = []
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
  nativePids: [...owner.nativePids],
  output: owner.context.terminals.snapshot(owner.terminalId ?? owner.terminalIds.at(-1) ?? '')
    .output,
  terminalSnapshots: owner.terminalIds.map((id) => ({
    id,
    ...owner.context.terminals.snapshot(id),
  })),
  physicalIds: owner.context.snapshot().native.map((native, index) => ({
    remote: owner.remote,
    sessionId: native.session,
    terminalId: owner.terminalIds[index] ?? null,
    generation: native.generation,
    nativePid: owner.nativePids[index] ?? null,
    receipt: native.receipt,
  })),
  writes: writes.filter((write) => write.sessionId === owner.sessionId),
  modelRequests: owner.context.model.requests,
  modelResponses: owner.context.model.responses,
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
    modelResponses: owner?.context.model.responses ?? [],
    remote: owner?.remote ?? primaryRemote,
    owners,
    containment,
    geometry,
    resizeReceipts,
    nativePids,
    presentationEpoch,
    presentation: selected && {
      remote: selected.owner.remote,
      sessionId: selected.owner.sessionId,
      terminalId: selected.terminalId,
      epoch: selected.epoch,
      live: selected.lease(),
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
const attachPresentation = async (presentation: Presentation) => {
  const { owner, terminalId, lease: currentLease } = presentation
  if (!terminalId || !currentLease()) return ''
  const attachmentEpoch = ++presentation.attachmentEpoch
  const attachedLease = () => currentLease() && presentation.attachmentEpoch === attachmentEpoch
  assert(owner.context.terminals.claim(terminalId, currentLease), 'Native claim refused')
  const attachment = await owner.context.terminals.attach(terminalId, currentLease, (data) => {
    if (!attachedLease()) return
    presentation.mirror += data
    if (!win.isDestroyed())
      win.webContents.send('plugin:agent', {
        remote: owner.remote,
        name: 'pty-data',
        payload: { id: terminalId, data },
      })
  })
  if (!attachment) {
    assert(!currentLease(), 'Native attachment refused')
    return ''
  }
  if (!attachedLease()) {
    attachment.detach()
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
  return state(owner)
}
const start = async (input: {
  cols: number
  rows: number
  mode: 'success' | 'approval' | 'held'
  remote?: string
}) => {
  assert(lease() && !starting, 'Native start already pending or fixture closing')
  assert(Number.isInteger(input.cols) && input.cols >= 20 && input.cols <= 300)
  assert(Number.isInteger(input.rows) && input.rows >= 8 && input.rows <= 120)
  assert(input.mode === 'success' || input.mode === 'approval' || input.mode === 'held')
  const remote = input.remote ?? primaryRemote
  assert(allowedRemotes.has(remote), 'Unowned fixture remote')
  starting = (async () => {
    const previous = retained.get(remote)
    if (previous) {
      if (selected?.owner === previous) {
        selected.detach()
        selected = undefined
        presentationEpoch++
      }
      await closeContext(previous)
    }
    assert(lease(), 'Native fixture closing')
    const ownerPids: number[] = []
    const { startOwnedPty } = createRequire(join(root, 'package.json'))(helper) as {
      startOwnedPty: NonNullable<Parameters<typeof createCodexTuiContext>[0]['startOwnedPty']>
    }
    const context = await createCodexTuiContext({
      root,
      bin,
      bridge,
      remote,
      mode: input.mode,
      assistantText: 'https://example.invalid/fixture\nAllow this tool? Yes No. command example',
      onOwned: (owner) => owners.push(owner),
      startOwnedPty: async (options) => {
        const argv = options.args as string[]
        assert(options.command === '/usr/bin/sandbox-exec' && argv[0] === '-f')
        const policy = argv[1]!
        const policyText = await import('node:fs/promises').then((fs) =>
          fs.readFile(policy, 'utf8'),
        )
        const port = policyText.match(/localhost:(\d+)/)?.[1]
        assert(port, 'Model loopback policy missing')
        const source =
          'const net=require("node:net");' +
          'const connect=(host,port)=>new Promise(resolve=>{const s=net.connect({host,port});s.setTimeout(1500);s.on("connect",()=>{s.destroy();resolve("connected")});s.on("error",e=>resolve(e.code));s.on("timeout",()=>{s.destroy();resolve("timeout")})});' +
          '(async()=>console.log(JSON.stringify({loopback:await connect("127.0.0.1",' +
          port +
          '),external:await connect("203.0.113.1",443)})))()'
        const result = await promisify(execFile)(
          '/usr/bin/sandbox-exec',
          ['-f', policy, node, '-e', source],
          {
            cwd: options.cwd as string,
            env: options.env as NodeJS.ProcessEnv,
            timeout: 5000,
            maxBuffer: 8192,
          },
        )
        const probe = JSON.parse(result.stdout) as { loopback: string; external: string }
        assert(
          probe.loopback === 'connected' && ['EPERM', 'EACCES'].includes(probe.external),
          'Descendant network containment unproven',
        )
        containment.push({ policy, ...probe })
        const handle = await startOwnedPty(options)
        try {
          assert(handle.waitForNativePid, 'Native PTY readiness seam missing')
          const nativePid = await handle.waitForNativePid(5000)
          assert(Number.isInteger(nativePid), 'Native PTY identity missing')
          nativePids.push(nativePid)
          ownerPids.push(nativePid)
          return handle
        } catch (error) {
          await handle.close()
          throw error
        }
      },
    })
    const owner: OwnedContext = {
      remote,
      sessionId: 'p' + randomBytes(6).toString('hex'),
      terminalId: null,
      terminalIds: [],
      context,
      mode: input.mode,
      nativePids: ownerPids,
      registered: true,
    }
    contexts.push(owner)
    retained.set(remote, owner)
    assert(ownerLease(owner), 'Native fixture closing')
    const started = await context.sessions.start(
      'codex',
      {
        sessionId: owner.sessionId,
        cols: input.cols,
        rows: input.rows,
        prompt: 'Reply with a short fixture acknowledgement.',
      },
      () => ownerLease(owner),
    )
    assert(started.ok, 'Native session refused')
    const presentation = await selectOwner(owner)
    assert(presentation.lease() && owner.terminalId, 'Native terminal missing')
    return state(owner)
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
    defaultProvider: async () => 'codex',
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
    value.payload?.id === 'codex-1'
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
    if (!Number.isInteger(requested.cols) || !Number.isInteger(requested.rows)) return
    geometry = requested
    resizeTail = resizeTail
      .then(async () => {
        if (!currentLease()) return
        const outputBefore = Buffer.byteLength(context.terminals.snapshot(terminalId).output)
        const applied = await context.terminals.resize(
          terminalId,
          requested.cols,
          requested.rows,
          currentLease,
        )
        if (!applied || !currentLease()) return
        resizeReceipts.push({
          requested,
          applied,
          outputBefore,
          nativePid: owner.nativePids.at(-1)!,
          terminalId,
          remote: owner.remote,
          sessionId: owner.sessionId,
          presentationEpoch: epoch,
        })
      })
      .catch((error) => {
        failure = String(error)
      })
  } else if (value.name === 'pty-write') {
    assert(typeof value.payload.data === 'string' && value.payload.data.length <= 65536)
    const receipt = {
      id: terminalId,
      data: value.payload.data as string,
      remote: owner.remote,
      sessionId: owner.sessionId,
      presentationEpoch: epoch,
      applied: false,
    }
    writes.push(receipt)
    resizeTail = resizeTail
      .then(async () => {
        if (!currentLease()) return
        const before = context.terminals.snapshot(terminalId).inputs.length
        await context.terminals.write(terminalId, receipt.data, currentLease)
        receipt.applied = context.terminals
          .snapshot(terminalId)
          .inputs.slice(before)
          .includes(receipt.data)
      })
      .catch((error) => {
        failure = String(error)
      })
  }
})
ipcMain.handle('holi:trpc', async (event, operation) => {
  checkSender(event)
  if (operation.path === 'fixture.start') return { ok: true, data: await start(operation.input) }
  if (operation.path === 'fixture.present')
    return { ok: true, data: await track(present(operation.input)) }
  if (operation.path === 'fixture.redraw') {
    const presentation = selected
    assert(
      presentation &&
        presentation.lease() &&
        presentation.terminalId &&
        presentation.owner.mode === 'success',
    )
    const { owner, terminalId, lease: currentLease } = presentation
    assert(
      owner.context.consumed.some((event) => event.admitted),
      'Native turn is not complete',
    )
    await track(owner.context.terminals.write(terminalId, 'f', currentLease))
    if (currentLease()) operations.push('fixture.native-editor-redraw')
    return { ok: true, data: null }
  }
  if (operation.path === 'fixture.state') {
    const presentation = selected
    assert(presentation && presentation.lease(), 'Native context unavailable')
    return { ok: true, data: state(presentation.owner) }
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
      const image = await Promise.race([
        win.webContents.capturePage(undefined, { stayHidden: true, stayAwake: false }),
        cancelled,
      ])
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
    JSON.parse(operation.input.paramsJson ?? '{}').id === 'codex-1'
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
      'agent.stop',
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
      if (name === 'agent.stop' || name === 'agent.open') {
        const nextId = owner.context.sessions.terminalOf(owner.sessionId)
        if (nextId !== terminalId) await selectOwner(owner)
      }
      return { ok: true, data }
    })(),
  )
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
app.setName('Holi Codex link acceptance 1192')
if (process.platform === 'darwin') app.setActivationPolicy('prohibited')
app.on('activate', () => nativeEvents.push('activate'))
for (const name of ['userData', 'appData', 'sessionData'] as const) {
  mkdirSync(join(root, name), { recursive: true })
  app.setPath(name, join(root, name))
}
const stop = () => {
  void cleanup().then(
    () => app.exit(0),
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
