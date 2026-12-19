import assert from 'node:assert/strict'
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
const remote = 'fixture/codex-links'
const sessionId = 'p0123456789ab'
const bridge = createBridgeServer()
type Context = Awaited<ReturnType<typeof createCodexTuiContext>>
const contexts: Context[] = []
const owners: Array<{ directory: string | null; removed: boolean; nativeDrained: boolean }> = []
const containment: unknown[] = []
const writes: Array<{ id: string; data: string }> = []
const opened: string[] = []
const operations: string[] = []
let win: BrowserWindow
let target: Context | undefined
let terminalId: string | null = null
let terminalContext: Context | undefined
let mirror = ''
let detach = () => {}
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
}> = []
let resizeTail: Promise<void> = Promise.resolve()
let fixtureMode: 'success' | 'approval' | 'held' | undefined
const lease = () => !cleanupWork
const nativeEvents: string[] = []
const nativePids: number[] = []
const currentOutput = () =>
  target && terminalId ? target.terminals.snapshot(terminalId).output : ''
const proof = async () => {
  const snapshot = target?.snapshot()
  await new Promise<void>((resolve) => setImmediate(resolve))
  return {
    native:
      win && !win.isDestroyed()
        ? {
            visible: win.isVisible(),
            focused: win.isFocused(),
            events: nativeEvents,
          }
        : null,
    offset: Buffer.byteLength(currentOutput()),
    output: currentOutput(),
    writes,
    opened,
    operations,
    terminalId,
    sessionId,
    modelRequests: target?.model.requests ?? [],
    modelResponses: target?.model.responses ?? [],
    remote,
    owners,
    containment,
    geometry,
    resizeReceipts,
    nativePids,
    error: failure,
    snapshot,
  }
}
const cleanup = () =>
  (cleanupWork ??= (async () => {
    const errors: unknown[] = []
    await starting?.catch(() => {})
    await resizeTail
    detach()
    for (const context of [...contexts].reverse()) {
      try {
        await context.close()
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
          contexts: contexts.map((context) => context.snapshot()),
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
const start = async (input: {
  cols: number
  rows: number
  mode: 'success' | 'approval' | 'held'
}) => {
  assert(!cleanupWork && !starting, 'Native start already pending or fixture closing')
  assert(Number.isInteger(input.cols) && input.cols >= 20 && input.cols <= 300)
  assert(Number.isInteger(input.rows) && input.rows >= 8 && input.rows <= 120)
  assert(input.mode === 'success' || input.mode === 'approval' || input.mode === 'held')
  starting = (async () => {
    detach()
    if (target) await target.close()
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
          return handle
        } catch (error) {
          await handle.close()
          throw error
        }
      },
    })
    target = context
    contexts.push(context)
    mirror = ''
    fixtureMode = input.mode
    const started = await context.sessions.start(
      'codex',
      {
        sessionId,
        cols: input.cols,
        rows: input.rows,
        prompt: 'Reply with a short fixture acknowledgement.',
      },
      lease,
    )
    assert(started.ok, 'Native session refused')
    await synchronizeCurrentTerminal(context)
    assert(terminalId, 'Native terminal missing')
    return {
      sessionId,
      terminalId,
      remote,
      sessions: context.sessions.sessions(),
      terminals: context.terminals.list(),
    }
  })()
  try {
    return await starting
  } finally {
    starting = undefined
  }
}
const synchronizeCurrentTerminal = async (context: Context) => {
  const nextId = context.sessions.terminalOf(sessionId)
  if (target !== context || (terminalContext === context && terminalId === nextId)) return
  detach()
  detach = () => {}
  terminalContext = context
  terminalId = nextId
  mirror = ''
  if (!nextId) return
  const capturedContext = context
  const capturedId = nextId
  const capturedLease = lease
  assert(context.terminals.claim(capturedId, capturedLease), 'Native claim refused')
  const attachment = await context.terminals.attach(capturedId, capturedLease, (data) => {
    if (target !== capturedContext || terminalId !== capturedId || !capturedLease()) return
    mirror += data
    if (!win.isDestroyed())
      win.webContents.send('plugin:agent', {
        remote,
        name: 'pty-data',
        payload: { id: capturedId, data },
      })
  })
  if (!attachment) throw new Error('Native attachment refused')
  if (target !== capturedContext || terminalId !== capturedId || !capturedLease()) {
    attachment.detach()
    return
  }
  mirror = attachment.output
  detach = attachment.detach
}
const disabled = async (): Promise<never> => {
  throw new Error('Unsupported fixture capability')
}
const capabilities = (context: Context) =>
  agentCapabilities({
    liveRemote: () => (target === context && lease() ? remote : null),
    presentationLease: () => lease,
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
      claim: (id, currentLease) => context.terminals.claim(id, currentLease),
      close: (id) => context.terminals.close(id),
      attach: async (id, currentLease) => {
        const attached = await context.terminals.attach(id, currentLease, (data) => {
          if (target === context && lease() && !win.isDestroyed())
            win.webContents.send('plugin:agent', {
              remote,
              name: 'pty-data',
              payload: { id, data },
            })
        })
        return attached?.output ?? ''
      },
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
const checkSender = (event: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent) => {
  assert(
    win && event.sender === win.webContents && event.senderFrame === win.webContents.mainFrame,
    'Unowned fixture sender',
  )
}
ipcMain.on('plugin:agent', (event, value) => {
  checkSender(event)
  if (value.remote !== remote || value.payload?.id !== (terminalId ?? 'codex-1') || cleanupWork)
    return
  if (value.name === 'pty-resize') {
    const requested = { cols: value.payload.cols, rows: value.payload.rows }
    if (!Number.isInteger(requested.cols) || !Number.isInteger(requested.rows)) return
    geometry = requested
    if (!terminalId || !target) return
    const captured = target
    const capturedId = terminalId
    const capturedLease = lease
    resizeTail = resizeTail
      .then(async () => {
        if (target !== captured || terminalId !== capturedId || cleanupWork) return
        const outputBefore = Buffer.byteLength(captured.terminals.snapshot(capturedId).output)
        const applied = await captured.terminals.resize(
          capturedId,
          requested.cols,
          requested.rows,
          capturedLease,
        )
        if (!applied || target !== captured || terminalId !== capturedId) return
        resizeReceipts.push({
          requested,
          applied,
          outputBefore,
          nativePid: nativePids.at(-1)!,
          terminalId: capturedId,
        })
      })
      .catch((error) => {
        failure = String(error)
      })
    return
  }
  if (!target) return
  if (value.name === 'pty-write') {
    assert(typeof value.payload.data === 'string' && value.payload.data.length <= 65536)
    const captured = target
    const capturedId = terminalId!
    const data = value.payload.data
    writes.push({ id: capturedId, data })
    resizeTail = resizeTail
      .then(async () => {
        if (target !== captured || terminalId !== capturedId || cleanupWork) return
        await captured.terminals.write(capturedId, data, lease)
      })
      .catch((error) => {
        failure = String(error)
      })
  }
})
ipcMain.handle('holi:trpc', async (event, operation) => {
  checkSender(event)
  if (operation.path === 'fixture.start') return { ok: true, data: await start(operation.input) }
  if (operation.path === 'fixture.redraw') {
    assert(target && terminalId && fixtureMode === 'success' && !cleanupWork)
    assert(
      target.consumed.some((event) => event.admitted),
      'Native turn is not complete',
    )
    await target.terminals.write(terminalId, 'f', lease)
    operations.push('fixture.native-editor-redraw')
    return { ok: true, data: null }
  }
  if (operation.path === 'fixture.state') {
    assert(target && !cleanupWork, 'Native context unavailable')
    return {
      ok: true,
      data: {
        sessionId,
        terminalId,
        remote,
        sessions: target.sessions.sessions(),
        terminals: target.terminals.list(),
      },
    }
  }
  if (operation.path === 'fixture.proof') return { ok: true, data: await proof() }
  if (operation.path === 'fixture.capture') {
    assert(win && !win.isDestroyed(), 'Native capture window is unavailable')
    const image = await win.webContents.capturePage(undefined, {
      stayHidden: true,
      stayAwake: false,
    })
    if (image.isEmpty()) throw new Error('Native capture was empty')
    return { ok: true, data: image.toPNG().toString('base64') }
  }
  if (operation.path === 'fixture.quit') {
    await cleanup()
    setTimeout(() => app.quit(), 100)
    return { ok: true, data: null }
  }
  if (
    operation.path === 'cap.run' &&
    !target &&
    operation.input?.remote === remote &&
    operation.input?.name === 'agent.attach' &&
    JSON.parse(operation.input.paramsJson ?? '{}').id === 'codex-1'
  )
    return { ok: true, data: '' }
  if (operation.path !== 'cap.run' || operation.input?.remote !== remote || !target || cleanupWork)
    return { ok: false, message: 'Unowned fixture capability' }
  const name = operation.input.name
  const params = JSON.parse(operation.input.paramsJson ?? '{}')
  operations.push(name)
  const table = capabilities(target) as unknown as Record<
    string,
    { params(raw: unknown): unknown; run(ctx: unknown, params: unknown): unknown }
  >
  const capability = table[name]
  if (!capability) return { ok: false, message: 'Unsupported fixture capability ' + name }
  const context = target
  const data = await capability.run(
    { remote, root: join(context.snapshot().directory, 'vault') },
    capability.params(params),
  )
  if (target === context && (name === 'agent.stop' || name === 'agent.open'))
    await synchronizeCurrentTerminal(context)
  return { ok: true, data }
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
