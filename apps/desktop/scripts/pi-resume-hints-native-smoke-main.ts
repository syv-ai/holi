import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { app, BrowserWindow, ipcMain, session } from 'electron'
import { createPiTuiContext } from '../src/plugins/agent/test/fixtures/pi-tui-context'
import {
  agentCapabilities,
  type AgentCapabilitiesDeps,
} from '../src/plugins/agent/main/host/capabilities'

const root = process.env.HOLI_1322_ROOT!
const evidence = process.env.HOLI_1322_EVIDENCE!
const bin = process.env.HOLI_1322_BIN!
const nodeBin = process.env.HOLI_1322_NODE!
const helper = process.env.HOLI_1322_HELPERS!
const ptyHelper = process.env.HOLI_1322_PTY_HELPER!
const scrollReply = process.env.HOLI_1322_SCROLL_REPLY!
assert(root && evidence && bin && nodeBin && helper && ptyHelper && scrollReply)
const remote = 'native-fixture/pi-links'
let helpers: Parameters<typeof createPiTuiContext>[0]['helpers']
type NativeHandle = Awaited<
  ReturnType<NonNullable<Parameters<typeof createPiTuiContext>[0]['startOwned']>>
>
let startOwnedPty: (
  options: Record<string, unknown>,
) => Promise<NativeHandle & { waitForNativePid(timeout: number): Promise<number> }>
type Context = Awaited<ReturnType<typeof createPiTuiContext>>
type Slot = {
  context: Context
  active: boolean
  lease(): boolean
  sessionId: string
  detach: Map<string, () => void>
}
const slots: Slot[] = []
const owners: Array<{ directory: string | null; removed: boolean; nativeDrained: boolean }> = []
const launches: Array<{
  pid: number
  contextIndex: number
  argv: string[]
  handle: NativeHandle
  receipt?: { drained: boolean }
}> = []
const writes: Array<{ id: string; data: string }> = []
const opened: string[] = []
const operations: string[] = []
const nativeEvents: string[] = []
const resizeReceipts: Array<{
  terminalId: string
  sessionId: string
  nativePid: number
  requested: { cols: number; rows: number }
  applied: { columns: number; rows: number }
  outputBefore: number
}> = []
let win: BrowserWindow
let current: Slot | undefined
let starting: Promise<unknown> | undefined
let closing: Promise<void> | undefined
let resizeTail: Promise<void> = Promise.resolve()
let resizePending = 0
let failure: string | undefined
const state = () =>
  current
    ? {
        remote,
        sessionId: current.sessionId,
        terminalId: current.context.sessions.terminalOf(current.sessionId),
        sessions: current.context.sessions.sessions(),
        terminals: current.context.terminals.list(),
      }
    : null
const proof = async () => {
  await resizeTail
  const snapshots = slots.map((slot) => slot.context.snapshot())
  const active = state()
  const terminal = active?.terminalId
    ? current!.context.terminals.snapshot(active.terminalId)
    : null
  await new Promise<void>((resolve) => setImmediate(resolve))
  return {
    native: {
      visible: win?.isVisible() ?? false,
      focused: win?.isFocused() ?? false,
      events: nativeEvents,
    },
    writes,
    opened,
    operations,
    owners,
    state: active,
    snapshot: snapshots.at(-1),
    snapshots,
    streams: current?.context.model.streams,
    resizeReceipts,
    resizePending,
    launches: launches.map(({ handle, ...launch }) => ({
      ...launch,
      failure: handle.failure?.message,
      sha256: createHash('sha256').update(handle.output).digest('hex'),
      rawBase64: handle.output.toString('base64'),
    })),
    output: terminal?.output ?? '',
    offset: Buffer.byteLength(terminal?.output ?? ''),
    error: failure,
  }
}
const closeSlot = async (slot: Slot) => {
  slot.active = false
  for (const detach of slot.detach.values()) detach()
  slot.detach.clear()
  await slot.context.close()
}
const cleanup = () =>
  (closing ??= (async () => {
    await starting?.catch(() => {})
    await resizeTail
    const errors: unknown[] = []
    for (const slot of [...slots].reverse()) {
      try {
        await closeSlot(slot)
      } catch (error) {
        errors.push(error)
      }
    }
    await writeFile(
      join(evidence, 'native-proof.json'),
      JSON.stringify(
        {
          ...(await proof()),
          cleanup: {
            ownersDrained: owners.every((owner) => owner.nativeDrained && owner.removed),
            listenersClosed: slots.every((slot) => slot.detach.size === 0),
          },
          errors: errors.map(String),
        },
        null,
        2,
      ),
    )
    if (errors.length) throw new AggregateError(errors, 'Pi resume cleanup incomplete')
  })())
const start = async (input: { cols: number; rows: number; prompt: string }) => {
  assert(!closing && !starting)
  assert(Number.isInteger(input.cols) && input.cols >= 20 && input.cols <= 300)
  assert(Number.isInteger(input.rows) && input.rows >= 8 && input.rows <= 120)
  assert(typeof input.prompt === 'string' && input.prompt.length <= 1024)
  starting = (async () => {
    if (current) await closeSlot(current)
    const contextIndex = slots.length
    const context = await createPiTuiContext({
      root,
      bin,
      remote,
      helpers,
      nodeBin,
      modelResponses: [
        {
          prompt: 'show the numbered transcript rows',
          content: scrollReply,
        },
      ],
      onOwned: (owner) => owners.push(owner),
      startOwned: async (options) => {
        const handle = await startOwnedPty(options)
        try {
          const pid = await handle.waitForNativePid(5000)
          const entry = {
            pid,
            contextIndex,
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
            resize: (cols, rows, lease) => handle.resize(cols, rows, lease),
            close: async () => (entry.receipt = await handle.close()),
          }
        } catch (error) {
          await handle.close()
          throw error
        }
      },
    })
    const slot: Slot = {
      context,
      active: true,
      sessionId: '',
      detach: new Map(),
      lease: () => slot.active && !closing,
    }
    slots.push(slot)
    current = slot
    const result = await context.sessions.start('pi', input, slot.lease)
    assert(result.ok, JSON.stringify(result))
    slot.sessionId = result.sessionId
    return state()
  })()
  try {
    return await starting
  } finally {
    starting = undefined
  }
}
const disabled = async (): Promise<never> => {
  throw new Error('Unsupported fixture operation')
}
const capabilities = (slot: Slot) =>
  agentCapabilities({
    liveRemote: () => (slot.lease() ? remote : null),
    presentationLease: () => slot.lease,
    own: slot.context.sessions,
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
      goneRuns: disabled,
      stopRuns: disabled,
    } satisfies AgentCapabilitiesDeps['sessions'],
    terminals: {
      list: () => slot.context.terminals.list(),
      claim: (id, lease) => slot.context.terminals.claim(id, lease),
      close: (id) => slot.context.terminals.close(id),
      attach: async (id, lease) => {
        slot.detach.get(id)?.()
        const attachment = await slot.context.terminals.attach(
          id,
          lease,
          (data) => {
            if (slot.lease() && !win.isDestroyed())
              win.webContents.send('plugin:agent', {
                remote,
                name: 'pty-data',
                payload: { id, data },
              })
          },
          () => {
            if (slot.lease() && !win.isDestroyed())
              win.webContents.send('plugin:agent', {
                remote,
                name: 'pty-exit',
                payload: { id, code: null },
              })
          },
        )
        if (!attachment) return ''
        slot.detach.set(id, attachment.detach)
        return attachment.output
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
    defaultProvider: async () => 'pi',
    commitNow: async () => {},
  })
const checkSender = (event: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent) => {
  assert(win && event.sender === win.webContents && event.senderFrame === win.webContents.mainFrame)
}
const run = async (operation: { path: string; input?: Record<string, unknown> }) => {
  const input = operation.input ?? {}
  switch (operation.path) {
    case 'fixture.start':
      return start(input as { cols: number; rows: number; prompt: string })
    case 'fixture.state':
      return state()
    case 'fixture.proof':
      return proof()
    case 'fixture.capture': {
      const image = await win.webContents.capturePage(undefined, {
        stayHidden: true,
        stayAwake: true,
      })
      assert(!image.isEmpty())
      return image.toPNG().toString('base64')
    }
    case 'fixture.quit':
      await cleanup()
      setTimeout(() => app.quit(), 100)
      return null
    case 'fixture.input': {
      const slot = current
      assert(slot)
      assert(
        slot.lease() &&
          input?.id === state()?.terminalId &&
          typeof input.data === 'string' &&
          input.data.length <= 4096,
      )
      writes.push({ id: input.id as string, data: input.data })
      await slot.context.terminals.write(input.id as string, input.data, slot.lease)
      return null
    }
    case 'cap.run': {
      const slot = current
      assert(slot)
      assert(slot.lease() && input.remote === remote && typeof input.name === 'string')
      const params = JSON.parse(String(input.paramsJson ?? '{}'))
      operations.push(input.name)
      if (input.name === 'agent.detach') {
        slot.detach.get(params.id)?.()
        slot.detach.delete(params.id)
        return null
      }
      if (input.name === 'agent.turns') return []
      const table = capabilities(slot) as unknown as Record<
        string,
        { params(raw: unknown): unknown; run(ctx: unknown, params: unknown): unknown }
      >
      const capability = table[input.name]
      assert(capability, 'Unsupported fixture capability ' + input.name)
      return capability.run(
        { remote, root: join(slot.context.snapshot().directory, 'vault') },
        capability.params(params),
      )
    }
    default:
      throw new Error('Unsupported fixture request ' + operation.path)
  }
}
app.setName('Holi Pi resume acceptance')
if (process.platform === 'darwin') app.setActivationPolicy('prohibited')
app.on('activate', () => {
  nativeEvents.push('activate')
  failure = 'Native activation observed'
})
for (const name of ['home', 'appData', 'userData', 'sessionData'] as const) {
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
process.once('SIGINT', stop)
process.once('SIGTERM', stop)
app.on('before-quit', (event) => {
  if (!closing) {
    event.preventDefault()
    stop()
  }
})
app.on('window-all-closed', stop)
ipcMain.handle('holi:trpc', async (event, operation) => {
  checkSender(event)
  try {
    return { ok: true, data: await run(operation) }
  } catch (error) {
    console.error(error)
    return { ok: false, message: String(error) }
  }
})
ipcMain.handle('holi:openExternal', (event, url) => {
  checkSender(event)
  assert(url === 'https://example.invalid/fixture')
  opened.push(url)
})
ipcMain.handle('window:is-visible', (event) => {
  checkSender(event)
  return true
})
ipcMain.on('plugin:agent', (event, value) => {
  checkSender(event)
  const slot = current
  if (!slot?.lease() || value.remote !== remote || value.payload?.id !== state()?.terminalId) return
  const id = value.payload.id as string
  if (value.name === 'pty-write') {
    assert(typeof value.payload.data === 'string' && value.payload.data.length <= 65536)
    const data = value.payload.data
    writes.push({ id, data })
    void slot.context.terminals.write(id, data, slot.lease).catch((error) => {
      failure = String(error)
    })
  } else if (value.name === 'pty-resize') {
    const { cols, rows } = value.payload
    if (
      !Number.isInteger(cols) ||
      !Number.isInteger(rows) ||
      cols < 1 ||
      rows < 1 ||
      cols > 1000 ||
      rows > 1000
    )
      return
    const captured = slot
    resizePending += 1
    resizeTail = resizeTail
      .then(async () => {
        if (!captured.lease() || current !== captured || state()?.terminalId !== id) return
        const applied = (await captured.context.terminals.resize(
          id,
          cols,
          rows,
          captured.lease,
        )) as {
          columns: number
          rows: number
          nativePid?: number
          outputBefore?: number
        } | null
        if (!applied || current !== captured || state()?.terminalId !== id) return
        assert(
          typeof applied.nativePid === 'number' && Number.isSafeInteger(applied.nativePid),
          'Resize receipt missing native PID',
        )
        assert(
          typeof applied.outputBefore === 'number' && Number.isSafeInteger(applied.outputBefore),
          'Resize receipt missing output baseline',
        )
        resizeReceipts.push({
          terminalId: id,
          sessionId: captured.sessionId,
          nativePid: applied.nativePid,
          requested: { cols, rows },
          applied: { columns: applied.columns, rows: applied.rows },
          outputBefore: applied.outputBefore,
        })
      })
      .catch((error) => {
        failure = String(error)
      })
      .finally(() => {
        resizePending -= 1
      })
  }
})
void (async () => {
  helpers = await import(helper)
  ;({ startOwnedPty } = await import(ptyHelper))
  await app.whenReady()
  const ses = session.defaultSession
  ses.setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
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
  const rejectActivation = (event: string) => {
    nativeEvents.push(event)
    failure = 'Native window activation'
    stop()
  }
  win.on('show', () => rejectActivation('show'))
  win.on('focus', () => rejectActivation('focus'))
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-navigate', (event) => event.preventDefault())
  win.webContents.on('will-redirect', (event) => event.preventDefault())
  await win.loadFile(join(root, 'renderer/index.html'))
})().catch((error) => {
  failure = String(error)
  console.error(error)
  stop()
})
