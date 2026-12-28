import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { app, BrowserWindow, ipcMain, session } from 'electron'
import { createBridgeServer } from '../src/main/bridge/server'
import { createClaudeTuiContext } from '../src/plugins/agent/test/fixtures/claude-tui-context'
import { agentCapabilities } from '../src/plugins/agent/main/host/capabilities'
import {
  runClaudeProductionScenario,
  assertNativePromptSafe,
  createFixturePresentationOwnership,
  physicalIdentity,
} from './claude-production-callers-scenarios.mjs'

const root = process.env.HOLI_542_ROOT!
const evidence = process.env.HOLI_542_EVIDENCE!
const nonce = process.env.HOLI_928_NONCE!
const bridge = createBridgeServer()
const abort = new AbortController()
const owners: Array<{ directory: string | null; removed: boolean; nativeDrained: boolean }> = []
const scenarios: Record<string, unknown>[] = []
const rejected: string[] = []
const opened: string[] = []
const inputs: Array<{
  action: string
  id: string
  data: string
  admission?: {
    output: string
    cursorReplies: number
    secondaryReplies: number
    statusReplies: number
    pointer: typeof pendingPointer
  }
}> = []
const captures: Record<string, unknown>[] = []
const resizes: Array<{ id: string; cols: number; rows: number; at: number; outputBytes: number }> =
  []
type ClaudeContext = Awaited<ReturnType<typeof createClaudeTuiContext>>
type OwnedContext = {
  vault: string
  remote: string
  context: ClaudeContext
  capabilities?: ReturnType<typeof agentCapabilities>
  sessionId: string
  terminalId: string
  identity?: Awaited<ReturnType<ClaudeContext['terminalIdentity']>>
  listing?: Awaited<ReturnType<ClaudeContext['listing']>>[number]
  pendingOwnershipChecks: number
  closeWork?: Promise<void>
  registered: boolean
}
const presentation = createFixturePresentationOwnership()
const contexts: OwnedContext[] = []
const registeredContexts = new Map<string, OwnedContext>()
let context: ClaudeContext | undefined
let win: BrowserWindow | undefined
let terminalId = ''
let sessionId = ''
let remote = ''
let displayedRemote = ''
let pendingInput = ''
let pendingPointer: {
  row: number
  minColumn: number
  maxColumn: number
  remaining: number
} | null = null
let inputAction = ''
let output = Buffer.alloc(0)
let trace = (_event: Record<string, unknown>) => {}
const protocol = new Map<
  string,
  { output: string; cursorReplies: number; secondaryReplies: number; statusReplies: number }
>()
let stopped = false
let runWork: Promise<void> | undefined
let cleanupWork: Promise<boolean> | undefined
let frameWork: Promise<void> = Promise.resolve()
let frames = 0
let frameTimer: ReturnType<typeof setInterval> | undefined
let result: Record<string, unknown> = {
  ok: false,
  issue: 1208,
  nonce,
  scenarios,
  captures,
  rejected,
  opened,
  inputs,
  scope: 'live native Claude, unchanged production callers and preload; not full app acceptance',
}
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
const lease = () => !stopped && !cleanupWork && Boolean(win && !win.isDestroyed())
const persist = (name: string, value: unknown) =>
  writeFile(join(evidence, name), JSON.stringify(value, null, 2) + '\n')
const ensureRunning = () => {
  assert(!stopped && !abort.signal.aborted, 'Live fixture cancelled')
  assert.equal(rejected.length, 0, 'Fixture rejected unexpected activity: ' + rejected.join('; '))
  if (win) {
    assert(!win.isVisible(), 'Fixture became visible')
    assert(!win.isFocused(), 'Fixture acquired foreground focus')
  }
}
const authorizedSender = (event: Electron.IpcMainInvokeEvent | Electron.IpcMainEvent) => {
  assert(win && event.sender === win.webContents && event.senderFrame === win.webContents.mainFrame)
  assert.equal(event.senderFrame?.url, new URL('file://' + join(root, 'renderer.html')).href)
  assert(lease())
}
const ownedContext = (suppliedRemote: unknown) => {
  assert(typeof suppliedRemote === 'string', 'Missing owned remote')
  const owner = registeredContexts.get(suppliedRemote)
  assert(owner && owner.registered && !owner.closeWork && lease(), 'Remote is not a live owner')
  return owner
}
const closeContext = (owner: OwnedContext) =>
  (owner.closeWork ??= (async () => {
    owner.registered = false
    assert.equal(registeredContexts.get(owner.remote), owner)
    registeredContexts.delete(owner.remote)
    await owner.context.close()
  })())
const contextSnapshots = () =>
  contexts.map((owner) => ({
    remote: owner.remote,
    vault: owner.vault,
    sessionId: owner.sessionId,
    terminalId: owner.terminalId,
    registered: owner.registered,
    context: owner.context.snapshot(),
  }))
async function cleanup() {
  return (cleanupWork ??= (async () => {
    presentation.select(null)
    clearInterval(frameTimer)
    await runWork?.catch(() => {})
    const failures: string[] = []
    for (const work of [
      async () => {
        await frameWork
      },
      ...contexts.map((owner) => async () => {
        await closeContext(owner)
      }),
      async () => {
        await bridge.stop()
      },
      async () => {
        if (win && !win.isDestroyed()) win.destroy()
      },
    ]) {
      try {
        await work()
      } catch (error) {
        failures.push(String(error))
      }
    }
    const settled =
      !failures.length &&
      owners.every((owner) => owner.nativeDrained && !owner.removed) &&
      registeredContexts.size === 0 &&
      bridge.port() === null
    const receipt = {
      nonce,
      root,
      settled,
      runSettled: runWork !== undefined,
      contextCreated: contexts.length > 0,
      owners,
      processesDrained: settled,
      contextsRetained: owners.every((owner) => !owner.removed),
      bridgeClosed: bridge.port() === null,
      contexts: contextSnapshots(),
      registeredRemotes: [...registeredContexts.keys()],
      processes: contexts.flatMap((owner) => owner.context.snapshot().native),
      failures,
    }
    await Promise.all([
      persist('native-cleanup.json', receipt),
      writeFile(join(root, 'native-cleanup.json'), JSON.stringify(receipt, null, 2)),
    ])
    return settled
  })())
}
async function run() {
  assert(root && evidence && nonce && process.env.HOLI_928_BIN)
  assert.equal(process.env.HOLI_1208_CONSENT, 'workspace-and-synthetic-api-key')
  app.setName('Holi contained live Claude callers')
  app.setPath('userData', join(root, 'user-data'))
  app.setPath('appData', join(root, 'app-data'))
  app.setPath('sessionData', join(root, 'session-data'))
  app.setActivationPolicy('prohibited')
  process.env.HOLI_VAULT_ROOT = join(root, 'vaults')
  await app.whenReady()
  session.defaultSession.webRequest.onBeforeRequest((details, callback) => {
    const allowed = /^(file|data):/.test(details.url)
    if (!allowed) rejected.push('renderer network: ' + details.url)
    callback(allowed ? {} : { cancel: true })
  })
  session.defaultSession.setPermissionRequestHandler((_contents, _permission, callback) =>
    callback(false),
  )
  session.defaultSession.setPermissionCheckHandler(() => false)
  session.defaultSession.on('will-download', (event) => {
    event.preventDefault()
    rejected.push('download')
  })
  await bridge.start()
  result.resources = {
    bridge: { host: '127.0.0.1', port: bridge.port() },
    userData: app.getPath('userData'),
    appData: app.getPath('appData'),
    sessionData: app.getPath('sessionData'),
  }
  win = new BrowserWindow({
    width: 1400,
    height: 1000,
    show: false,
    focusable: false,
    paintWhenInitiallyHidden: true,
    webPreferences: {
      preload: join(root, 'preload.cjs'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webgl: false,
      backgroundThrottling: false,
      webSecurity: true,
    },
  })
  win.webContents.setWindowOpenHandler(() => {
    rejected.push('popup')
    return { action: 'deny' }
  })
  win.webContents.on('will-navigate', (event) => {
    event.preventDefault()
    rejected.push('navigation')
  })
  win.webContents.on('will-attach-webview', (event) => {
    event.preventDefault()
    rejected.push('webview')
  })
  win.webContents.on('render-process-gone', (_event, details) => {
    rejected.push('renderer gone: ' + details.reason)
    stop()
  })
  win.webContents.on('console-message', (details) => {
    if (details.level === 'error') rejected.push('renderer console: ' + details.message)
  })
  ipcMain.handle('window:is-visible', (event) => {
    authorizedSender(event)
    return false
  })
  ipcMain.handle('holi:openExternal', (event, url: unknown) => {
    authorizedSender(event)
    assert(
      typeof url === 'string' &&
        [
          'http://example.invalid/holi-1169-recovery',
          'https://example.invalid/holi-1169-recovery',
        ].includes(url),
    )
    opened.push(url)
    trace({ phase: 'external-open', openedCount: opened.length })
  })
  ipcMain.handle('holi:trpc', async (event, raw: unknown) => {
    try {
      authorizedSender(event)
      const op = raw as {
        path: string
        type: string
        input: { remote: string; name: string; paramsJson: string }
      }
      assert(
        op &&
          op.path === 'cap.run' &&
          ['query', 'mutation'].includes(op.type) &&
          typeof op.input?.remote === 'string',
      )
      const owner = ownedContext(op.input.remote)
      const ctx = owner.context
      const name = op.input.name
      assert(
        [
          'agent.sessions',
          'agent.terminals',
          'agent.attach',
          'agent.detach',
          'agent.open',
          'agent.turns',
        ].includes(name),
      )
      assert(
        op.input.paramsJson === undefined ||
          (typeof op.input.paramsJson === 'string' && op.input.paramsJson.length <= 2048),
      )
      const params = JSON.parse(op.input.paramsJson ?? '{}')
      if (['agent.attach', 'agent.detach'].includes(name))
        assert.deepEqual(params, { id: owner.terminalId })
      if (name === 'agent.open') {
        assert.equal(params.attach, owner.sessionId)
        assert(Object.keys(params).every((key) => ['attach', 'cols', 'rows'].includes(key)))
      }
      let data: unknown
      if (name === 'agent.sessions') data = ctx.sessions.sessions()
      else if (name === 'agent.terminals') data = ctx.terminals.list()
      else if (name === 'agent.turns') data = []
      else {
        const capability = (
          owner.capabilities as unknown as Record<
            string,
            { params(raw: unknown): unknown; run(ctx: unknown, params: unknown): unknown }
          >
        )[name]!
        const observed = protocol.get(owner.terminalId)
        const replayOffset = observed?.output.length
        trace({
          phase: 'capability-start',
          name,
          remote: owner.remote,
          terminalId: owner.terminalId,
        })
        data = await capability.run(
          { remote: owner.remote, root: ctx.vault },
          capability.params(params),
        )
        trace({
          phase: 'capability-end',
          name,
          remote: owner.remote,
          terminalId: owner.terminalId,
          ...(name === 'agent.attach' && typeof data === 'string'
            ? { replayBytes: Buffer.byteLength(data) }
            : {}),
        })
        if (name === 'agent.attach') {
          assert(observed && replayOffset !== undefined && typeof data === 'string')
          observed.output =
            observed.output.slice(0, replayOffset) + data + observed.output.slice(replayOffset)
        }
      }
      return { ok: true, data }
    } catch (error) {
      rejected.push('IPC: ' + String(error))
      return { ok: false, message: String(error) }
    }
  })
  ipcMain.on('plugin:agent', (event, raw: unknown) => {
    try {
      authorizedSender(event)
      const message = raw as {
        remote: string
        name: string
        payload: { id: string; data?: string; cols?: number; rows?: number }
      }
      const owner = ownedContext(message.remote)
      assert.equal(message.payload.id, owner.terminalId)
      const { id } = message.payload
      if (message.name === 'pty-write') {
        const data = message.payload.data
        assert(typeof data === 'string' && data.length > 0)
        const native = protocol.get(id)
        const cursor = /^\x1b\[([1-9][0-9]{0,2});([1-9][0-9]{0,2})R$/.exec(data)
        let reply = false
        const pointerAdmission = pendingPointer ? { ...pendingPointer } : null
        if (
          native &&
          cursor &&
          Number(cursor[1]) <= 200 &&
          Number(cursor[2]) <= 500 &&
          native.cursorReplies < (native.output.match(/\x1b\[6n/g)?.length ?? 0)
        ) {
          native.cursorReplies++
          reply = true
        } else if (
          native &&
          data === '\x1b[>0;276;0c' &&
          native.secondaryReplies < (native.output.match(/\x1b\[>0?c/g)?.length ?? 0)
        ) {
          native.secondaryReplies++
          reply = true
        } else if (
          native &&
          data === '\x1b[0n' &&
          native.statusReplies < (native.output.match(/\x1b\[5n/g)?.length ?? 0)
        ) {
          native.statusReplies++
          reply = true
        }
        if (
          native &&
          ['\x1b[I', '\x1b[O'].includes(data) &&
          native.output.lastIndexOf('\x1b[?1004h') > native.output.lastIndexOf('\x1b[?1004l')
        )
          reply = true
        const mouse = /^\x1b\[<(0|35);([1-9][0-9]{0,2});([1-9][0-9]{0,2})(M|m)$/.exec(data)
        if (
          native &&
          mouse &&
          owner.remote === remote &&
          owner.terminalId === terminalId &&
          displayedRemote === remote &&
          pendingPointer &&
          pendingPointer.remaining > 0 &&
          Number(mouse[2]) >= pendingPointer.minColumn &&
          Number(mouse[2]) <= pendingPointer.maxColumn &&
          Number(mouse[3]) === pendingPointer.row &&
          native.output.lastIndexOf('\x1b[?1003h') > native.output.lastIndexOf('\x1b[?1003l')
        ) {
          pendingPointer.remaining--
          reply = true
        }
        if (!reply) {
          assert.equal(owner.remote, remote, 'Only the primary owner may consume armed input')
          assert.equal(owner.terminalId, terminalId)
          assert.equal(displayedRemote, remote, 'Primary input requires its displayed vault')
          assert(
            pendingInput.startsWith(data),
            'Unarmed native input refused: ' + Buffer.from(data).toString('hex'),
          )
          pendingInput = pendingInput.slice(data.length)
        }
        inputs.push({
          action: reply ? 'solicited-native-terminal-protocol' : inputAction,
          id,
          data,
          ...(reply && native
            ? {
                admission: {
                  output: native.output,
                  cursorReplies: native.cursorReplies,
                  secondaryReplies: native.secondaryReplies,
                  statusReplies: native.statusReplies,
                  pointer: pointerAdmission,
                },
              }
            : {}),
        })
        owner.context.terminals.write(id, data, () => lease() && owner.registered)
      } else if (message.name === 'pty-resize') {
        const { cols, rows } = message.payload
        assert(
          Number.isInteger(cols) &&
            Number.isInteger(rows) &&
            cols! > 0 &&
            rows! > 0 &&
            cols! <= 500 &&
            rows! <= 200,
        )
        owner.context.terminals.resize(id, cols!, rows!, () => lease() && owner.registered)
        resizes.push({
          id,
          cols: cols!,
          rows: rows!,
          at: Date.now(),
          outputBytes:
            id === terminalId ? output.length : Buffer.byteLength(protocol.get(id)?.output ?? ''),
        })
      } else if (message.name === 'pty-appearance')
        owner.context.terminals.setAppearance(
          id,
          message.payload,
          () => lease() && owner.registered,
        )
      else throw new Error('Unsupported terminal event')
    } catch (error) {
      rejected.push('terminal input: ' + String(error))
      stop()
    }
  })
  await win.loadFile(join(root, 'renderer.html'))
  win.webContents.debugger.attach('1.3')
  const evaluate = (expression: string) => win!.webContents.executeJavaScript(expression)
  const wait = async (label: string, predicate: () => boolean | Promise<boolean>) => {
    const deadline = Date.now() + 30_000
    while (!(await predicate())) {
      ensureRunning()
      if (Date.now() > deadline) throw new Error('Live Claude deadline: ' + label)
      await pause(50)
    }
    ensureRunning()
  }
  await wait('production renderer', () =>
    evaluate('window.claudeProductionCallers?.ready === true'),
  )
  await mkdir(join(evidence, 'frames'), { mode: 0o700 })
  const frame = async () => {
    if (!win || win.isDestroyed()) return
    ensureRunning()
    assert(frames < 600, 'Frame budget exhausted')
    const image = await win.webContents.capturePage(undefined, {
      stayHidden: true,
      stayAwake: true,
    })
    assert(!image.isEmpty(), 'Actual hidden-window capture is empty')
    await writeFile(
      join(evidence, 'frames', `frame-${String(frames++).padStart(5, '0')}.png`),
      image.toPNG(),
    )
  }
  frameTimer = setInterval(() => {
    frameWork = frameWork.then(frame).catch((error) => {
      rejected.push('capture: ' + String(error))
      stop()
    })
  }, 1000)
  for (const caller of ['AgentSurface', 'AgentsView'] as const) {
    for (const theme of ['light', 'dark'] as const) {
      for (const scenario of ['native-link-hint', 'bash-tool-use'] as const) {
        ensureRunning()
        const label = `${caller}-${theme}-${scenario}`
        const entry: Record<string, unknown> = { caller, theme, scenario, ok: false }
        scenarios.push(entry)
        const diagnostics = {
          timeOrigin: performance.timeOrigin,
          dropped: 0,
          events: [] as Record<string, unknown>[],
          hintKeys: [] as Record<string, unknown>[],
          hintKeysDropped: 0,
          renderer: undefined as unknown,
        }
        entry.diagnostics = diagnostics
        let traceSequence = 0
        trace = (event) => {
          diagnostics.events.push({
            sequence: ++traceSequence,
            at: Date.now(),
            monotonic: performance.now(),
            outputBytes: output.length,
            inputCount: inputs.filter(
              (input) => input.action !== 'solicited-native-terminal-protocol',
            ).length,
            openedCount: opened.length,
            ...event,
          })
          if (diagnostics.events.length > 512) {
            diagnostics.events.shift()
            diagnostics.dropped++
          }
        }
        remote = 'fixture/1208-' + scenarios.length
        output = Buffer.alloc(0)
        protocol.clear()
        const scenarioOwners: OwnedContext[] = []
        try {
          const acquire = async (ownerRemote: string, primary: boolean) => {
            const ctx = await createClaudeTuiContext({
              root,
              bin: process.env.HOLI_928_BIN!,
              bridge,
              remote: ownerRemote,
              nodeBin: process.env.HOLI_INBOX_NATIVE_NODE!,
              signal: abort.signal,
              theme,
              responseScenario: scenario,
              holdFirstResponse: primary && scenario === 'native-link-hint',
              retainDirectoryOnClose: true,
              setupConsent: 'workspace-and-synthetic-api-key',
              onOwned: (owner) => owners.push(owner),
              emit: (origin, name, payload, guard) => {
                if (guard && !guard()) return
                if (name === 'pty-data') {
                  const data = payload as { id: string; data: string | Uint8Array }
                  const observed = protocol.get(data.id) ?? {
                    output: '',
                    cursorReplies: 0,
                    secondaryReplies: 0,
                    statusReplies: 0,
                  }
                  observed.output +=
                    typeof data.data === 'string'
                      ? data.data
                      : Buffer.from(data.data).toString('utf8')
                  if (observed.output.length > 1_048_576) {
                    rejected.push('native query output budget')
                    stop()
                    return
                  }
                  protocol.set(data.id, observed)
                  if (origin === remote && data.id === terminalId) {
                    const chunk = Buffer.from(data.data)
                    const startOffset = output.length
                    output = Buffer.concat([output, chunk])
                    trace({
                      phase: 'native-pty-chunk',
                      remote: origin,
                      terminalId: data.id,
                      startOffset,
                      endOffset: output.length,
                      bytes: chunk.length,
                    })
                    if (output.length > 1_048_576) {
                      rejected.push('terminal output budget')
                      stop()
                      return
                    }
                  }
                }
                if (win && !win.isDestroyed())
                  win.webContents.send('plugin:agent', { remote: origin, name, payload })
              },
            })
            const owner: OwnedContext = {
              vault: ctx.vault,
              remote: ownerRemote,
              context: ctx,
              sessionId: '',
              terminalId: '',
              pendingOwnershipChecks: 0,
              registered: true,
            }
            contexts.push(owner)
            if (primary) context = ctx
            scenarioOwners.push(owner)
            assert(!registeredContexts.has(ownerRemote), 'Duplicate owned remote')
            registeredContexts.set(ownerRemote, owner)
            const ownerLease = () => lease() && owner.registered && !owner.closeWork
            ensureRunning()
            owner.capabilities = agentCapabilities({
              sessions: ctx.sessions,
              own: ctx.ptySessions,
              terminals: ctx.terminals,
              liveRemote: () => (ownerLease() ? ownerRemote : null),
              presentationLease: () => {
                const current = presentation.lease(ownerRemote)
                return () => ownerLease() && current()
              },
              providers: () => [ctx.provider],
              defaultProvider: async () => 'claude',
              startedFor: { read: async () => null, write: async () => {} },
              commitNow: async () => {},
              jobs: {
                sessions: () => [],
                reply: () => null,
                has: () => false,
                start: async () => {
                  throw new Error('Jobs disabled')
                },
                message: () => {},
                stop: async () => ({ ok: false }) as never,
              },
              fenced: {
                start: async () => {
                  throw new Error('Fenced sessions disabled')
                },
              },
            })
            assert.equal(ctx.snapshot().executableVersion, '2.1.319 (Claude Code)')
            const started = await ctx.sessions.start(
              { name: label, cols: 120, rows: 40 },
              ownerLease,
            )
            assert(started.ok, 'Production native session failed to start')
            owner.sessionId = started.sessionId
            owner.terminalId = started.terminalId
            assert(
              scenarioOwners.every(
                (other) => other === owner || other.terminalId !== owner.terminalId,
              ),
              'Native owners share a terminal identity',
            )
            if (primary) {
              sessionId = owner.sessionId
              terminalId = owner.terminalId
            }
            const replay = Buffer.from(await ctx.terminals.attach(owner.terminalId, ownerLease))
            if (primary) {
              output = replay
              trace({
                phase: 'initial-attach-replay',
                terminalId: owner.terminalId,
                bytes: replay.length,
              })
            }
            protocol.set(owner.terminalId, {
              output: replay.toString('utf8'),
              cursorReplies: 0,
              secondaryReplies: 0,
              statusReplies: 0,
            })
            await ctx.sessions.refresh()
            const listing = (await ctx.listing()).find((row) => row.id === owner.sessionId)
            assert(listing?.pid && listing.sessionId, 'Native worker identity unavailable')
            await wait('exact native SessionStart owner', () =>
              ctx.identities.some(
                (identity) =>
                  identity.event === 'SessionStart' &&
                  identity.job === owner.sessionId &&
                  identity.pid === listing.pid &&
                  identity.sessionId === listing.sessionId,
              ),
            )
            let readyIdentity: Awaited<ReturnType<typeof ctx.terminalIdentity>> | undefined
            let pendingOwnershipChecks = 0
            await wait('complete native terminal ownership journal', async () => {
              try {
                readyIdentity = await ctx.terminalIdentity(owner.sessionId)
                return true
              } catch (error) {
                if (
                  !(error instanceof Error) ||
                  error.message !== 'Production terminal journal is incomplete'
                )
                  throw error
                pendingOwnershipChecks++
                return false
              }
            })
            assert(readyIdentity, 'Native terminal ownership readiness was not established')
            const identity = readyIdentity
            owner.pendingOwnershipChecks = pendingOwnershipChecks
            owner.listing = listing
            owner.identity = identity
            const terminalProcess = identity.process
            assert(terminalProcess, 'Native terminal process identity unavailable')
            assert(
              scenarioOwners.every(
                (other) => other === owner || other.identity?.process?.pid !== terminalProcess.pid,
              ),
              'Native owners share a process identity',
            )
            return owner
          }
          const primary = await acquire(remote, true)
          const ctx = primary.context
          const listing = primary.listing!
          const identity = primary.identity!
          const terminalProcess = identity.process!
          entry.model = {
            host: '127.0.0.1',
            port: ctx.model.port,
            listeningBeforeClose: ctx.model.server.listening,
          }
          entry.pendingOwnershipChecks = primary.pendingOwnershipChecks
          entry.identity = {
            remote,
            sessionId,
            terminalId,
            listing,
            terminalOwner: identity,
            observations: ctx.identities,
          }
          const present = async (owner: OwnedContext) => {
            presentation.select(owner.remote)
            await evaluate(
              `window.claudeProductionCallers.present(${JSON.stringify({ caller, theme, remote: owner.remote, vault: owner.context.vault, sessionId: owner.sessionId, terminalId: owner.terminalId })})`,
            )
            await wait(
              'committed presented vault ' + owner.remote,
              async () =>
                (await evaluate(
                  'document.querySelector("[data-displayed-remote]")?.textContent ?? ""',
                )) === owner.remote,
            )
            displayedRemote = owner.remote
          }
          if (scenario === 'native-link-hint') await present(await acquire(remote + '-B', false))
          await present(primary)
          await evaluate('window.claudeProductionCallers.startDiagnostics()')
          const text = () =>
            evaluate(
              '[...document.querySelectorAll("[data-session-terminal] .xterm-rows > div")].map(row=>row.textContent ?? "").join("\\n")',
            ) as Promise<string>
          const state = async () => {
            ensureRunning()
            const observedRemote = await evaluate(
              'document.querySelector("[data-displayed-remote]")?.textContent ?? ""',
            )
            assert.equal(
              observedRemote,
              displayedRemote,
              'Displayed vault changed without selection',
            )
            const selected = ownedContext(observedRemote)
            assert(scenarioOwners.includes(selected), 'Displayed owner belongs to another scenario')
            const liveOwners = []
            for (const owner of scenarioOwners) {
              assert.equal(ownedContext(owner.remote), owner)
              const currentOwner = await owner.context.terminalIdentity(owner.sessionId)
              const original = owner.identity
              assert(
                currentOwner.process?.pid && currentOwner.process.started && original?.process,
                'Live native owner unavailable',
              )
              assert.equal(
                currentOwner.process.pid,
                original.process.pid,
                'Native terminal PID changed',
              )
              assert.equal(
                currentOwner.process.started,
                original.process.started,
                'Native terminal start changed',
              )
              assert.equal(
                currentOwner.nativePid,
                original.nativePid,
                'Native terminal owner changed',
              )
              assert.equal(currentOwner.sessionId, owner.sessionId, 'Native owner session changed')
              assert(
                owner.context.sessions
                  .sessions()
                  .some((row) => row.id === owner.sessionId && !row.closed),
                'Native session is no longer live',
              )
              assert(
                owner.context.terminals
                  .list()
                  .some(
                    (row) => row.id === owner.terminalId && row.launchedFor === owner.sessionId,
                  ),
                'Native terminal binding changed',
              )
              liveOwners.push({
                remote: owner.remote,
                sessionId: owner.sessionId,
                terminalId: owner.terminalId,
                pid: currentOwner.process.pid,
                started: currentOwner.process.started,
              })
            }
            const selectedIdentity = liveOwners.find((owner) => owner.remote === observedRemote)!
            const selectedContext = selected.context
            const selectedListing = selected.listing!
            return {
              text: await text(),
              lines: await evaluate(
                '[...document.querySelectorAll("[data-session-terminal] .xterm-rows > div")].map(row=>row.textContent ?? "")',
              ),
              display: await evaluate('window.claudeProductionCallers.displayedOwnership()'),
              inputs: structuredClone(inputs),
              displayedRemote: observedRemote,
              owners: liveOwners,
              identityReady: selectedContext.identities.some(
                (identity) =>
                  identity.event === 'SessionStart' && identity.job === selected.sessionId,
              ),
              prompts: selectedContext.identities
                .filter(
                  (identity) =>
                    identity.event === 'UserPromptSubmit' &&
                    identity.job === selected.sessionId &&
                    identity.pid === selectedListing.pid &&
                    identity.sessionId === selectedListing.sessionId,
                )
                .map((identity) => identity.prompt),
              requests: selectedContext.model.requests,
              streams: selectedContext.snapshot().streams,
              inputCount: inputs.filter(
                (input) => input.action !== 'solicited-native-terminal-protocol',
              ).length,
              opened: [...opened],
              hints: await evaluate(
                '[...document.querySelectorAll("[data-host-hints] [data-hint-target]")].map(e=>({target:e.dataset.hintTarget,key:e.dataset.hintKey}))',
              ),
              displayedLogin: await evaluate(
                'document.querySelector("[data-displayed-login]")?.textContent ?? ""',
              ),
              identity: physicalIdentity(selectedIdentity),
              terminalControls: await evaluate(
                'document.querySelector("[data-session-terminal] .xterm")?.querySelectorAll("button,a,[role=button],[data-hint-target]").length ?? 0',
              ),
              outputBytes:
                selected === primary
                  ? output.length
                  : Buffer.byteLength(protocol.get(selected.terminalId)?.output ?? ''),
            }
          }
          const nativeSize = async () => {
            const owner = terminalProcess
            const currentOwner = await ctx.terminalIdentity(sessionId)
            assert(owner)
            assert(
              owner.pid === identity.nativePid &&
                currentOwner.process?.pid === owner.pid &&
                currentOwner.process.started === owner.started,
              'Native terminal owner changed during resize',
            )
            const tty = execFileSync('/bin/ps', ['-p', String(owner.pid), '-o', 'tty='], {
              encoding: 'utf8',
              timeout: 1000,
            }).trim()
            assert(/^[A-Za-z0-9]+$/.test(tty) && tty !== '??', 'Owned terminal has no tty')
            const current = execFileSync('/bin/stty', ['-f', '/dev/' + tty, 'size'], {
              encoding: 'utf8',
              timeout: 1000,
            }).trim()
            const [rows, cols] = current.split(/\s+/).map(Number)
            assert(
              cols !== undefined &&
                rows !== undefined &&
                Number.isInteger(cols) &&
                Number.isInteger(rows) &&
                cols > 0 &&
                rows > 0,
            )
            return { cols, rows, tty }
          }
          let resizeState:
            | {
                before: Awaited<ReturnType<typeof nativeSize>>
                bounds: Electron.Rectangle
                startResizeCount: number
              }
            | undefined
          const resizeWindow = async () => {
            assert(!resizeState, 'Native terminal resize is already in progress')
            const before = await nativeSize()
            const bounds = win!.getBounds()
            const startResizeCount = resizes.length
            win!.setSize(Math.max(640, bounds.width - 420), Math.max(480, bounds.height - 300))
            let changed = await nativeSize()
            let acknowledged: (typeof resizes)[number] | undefined
            await wait('production native terminal resize', async () => {
              changed = await nativeSize()
              acknowledged = resizes
                .slice(startResizeCount)
                .reverse()
                .find(
                  (resize) =>
                    resize.id === terminalId &&
                    resize.cols === changed.cols &&
                    resize.rows === changed.rows,
                )
              return (
                (changed.cols !== before.cols || changed.rows !== before.rows) &&
                Boolean(
                  acknowledged &&
                  ['http:', 'https:'].every((scheme) =>
                    output
                      .subarray(acknowledged!.outputBytes)
                      .includes(Buffer.from(scheme + '//example.invalid/holi-1169-recovery')),
                  ),
                )
              )
            })
            assert(acknowledged)
            const redrawEnd = output.length
            resizeState = { before, bounds, startResizeCount }
            const redraw = output.subarray(acknowledged.outputBytes, redrawEnd)
            return {
              owner: { pid: identity.nativePid, started: terminalProcess.started, tty: before.tty },
              before: { cols: before.cols, rows: before.rows },
              changed: { cols: changed.cols, rows: changed.rows },
              redraw: {
                startOffset: acknowledged.outputBytes,
                endOffset: redrawEnd,
                bytes: redraw.length,
                sha256: createHash('sha256').update(redraw).digest('hex'),
              },
            }
          }
          const restoreWindow = async () => {
            assert(resizeState, 'Native terminal has not been resized')
            const pending = resizeState
            const restoreResizeCount = resizes.length
            win!.setSize(pending.bounds.width, pending.bounds.height)
            let restored = await nativeSize()
            let acknowledged: (typeof resizes)[number] | undefined
            await wait('production native terminal resize restoration', async () => {
              restored = await nativeSize()
              acknowledged = resizes
                .slice(restoreResizeCount)
                .reverse()
                .find(
                  (resize) =>
                    resize.id === terminalId &&
                    resize.cols === pending.before.cols &&
                    resize.rows === pending.before.rows,
                )
              return (
                restored.cols === pending.before.cols &&
                restored.rows === pending.before.rows &&
                Boolean(
                  acknowledged &&
                  ['http:', 'https:'].every((scheme) =>
                    output
                      .subarray(acknowledged!.outputBytes)
                      .includes(Buffer.from(scheme + '//example.invalid/holi-1169-recovery')),
                  ),
                )
              )
            })
            assert(acknowledged)
            resizeState = undefined
            const redrawEnd = output.length
            const redraw = output.subarray(acknowledged.outputBytes, redrawEnd)
            return {
              restored: { cols: restored.cols, rows: restored.rows },
              restoreRedraw: {
                startOffset: acknowledged.outputBytes,
                endOffset: redrawEnd,
                bytes: redraw.length,
                sha256: createHash('sha256').update(redraw).digest('hex'),
              },
              orderedResizes: resizes
                .slice(pending.startResizeCount)
                .filter((resize) => resize.id === terminalId)
                .map((resize) => ({ ...resize })),
            }
          }
          const focusEditor = () =>
            evaluate(
              'document.querySelector("[data-session-terminal] .xterm-helper-textarea")?.focus()',
            )
          const input = async (action: string, bytes: string, dispatch: () => Promise<unknown>) => {
            ensureRunning()
            assertNativePromptSafe(await text(), {
              bash: scenario === 'bash-tool-use' && action === 'Escape',
            })
            assert.equal(displayedRemote, remote, 'Only the displayed primary owner may be armed')
            assert.equal(pendingInput, '')
            inputAction = label + ':' + action
            pendingInput = bytes
            await focusEditor()
            await dispatch()
            await wait('production input delivery ' + action, () => pendingInput === '')
          }
          const capture = async (stage: string) => {
            ensureRunning()
            trace({ phase: 'capture-start', stage })
            const image = await win!.webContents.capturePage(undefined, {
              stayHidden: true,
              stayAwake: true,
            })
            assert(!image.isEmpty())
            const filename = `${label}-${stage}.png`
            await writeFile(join(evidence, filename), image.toPNG())
            const snapshot = await state()
            const capturedOwner = ownedContext(snapshot.displayedRemote)
            const capturedOutput =
              capturedOwner === primary
                ? output
                : Buffer.from(protocol.get(capturedOwner.terminalId)?.output ?? '')
            captures.push({
              label,
              stage,
              filename,
              at: Date.now(),
              terminalId: capturedOwner.terminalId,
              sessionId: capturedOwner.sessionId,
              remote: capturedOwner.remote,
              outputBytes: capturedOutput.length,
              outputSha256: createHash('sha256').update(capturedOutput).digest('hex'),
              snapshot,
            })
            trace({ phase: 'capture-end', stage })
            await persist('partial-result.json', {
              ...result,
              owners,
              context: ctx.snapshot(),
              contexts: contextSnapshots(),
            })
          }
          try {
            const outcome = await runClaudeProductionScenario({
              scenario,
              driver: {
                state,
                selectVault: async (targetRemote: string) => {
                  const target = ownedContext(targetRemote)
                  assert(
                    scenarioOwners.includes(target),
                    'Vault selection must retain caller and theme',
                  )
                  assert.equal(pendingInput, '', 'Cannot change vault with armed input')
                  assert.equal(pendingPointer, null, 'Cannot change vault with armed pointer')
                  presentation.select(targetRemote)
                  const committedRemote = await evaluate(
                    'window.claudeProductionCallers.selectVault(' +
                      JSON.stringify(targetRemote) +
                      ')',
                  )
                  assert.equal(
                    committedRemote,
                    targetRemote,
                    'Renderer did not commit requested vault',
                  )
                  await wait(
                    'committed selected vault ' + targetRemote,
                    async () =>
                      (await evaluate(
                        'document.querySelector("[data-displayed-remote]")?.textContent ?? ""',
                      )) === targetRemote,
                  )
                  displayedRemote = targetRemote
                  await state()
                  return committedRemote
                },
                wait,
                capture,
                scrollTranscript: async (target: string) => {
                  await pause(350)
                  await focusEditor()
                  await pause(150)
                  const initialAdmission = await evaluate(
                    'window.claudeProductionCallers.rememberHint(' + JSON.stringify(target) + ')',
                  )
                  await evaluate('window.claudeProductionCallers.beginMeasuredKeys()')
                  const start = await state()
                  const inputStartIndex = inputs.length
                  const startDimensions = await nativeSize()
                  const resizeCount = resizes.filter((resize) => resize.id === terminalId).length
                  const owner = JSON.stringify(start.identity)
                  const requestCount = start.requests.length
                  const outputStart = output.length
                  const alternateStart = output.subarray(outputStart).toString('utf8')
                  const initialOpened = [...start.opened]
                  const initialInputCount = start.inputCount
                  const gestures: Record<string, unknown>[] = []
                  const readMarkers = async () => {
                    const current = await state()
                    return current.lines.flatMap(
                      (line: string) => line.match(/HOLI_SCROLL_ROW_\d{3}/g) ?? [],
                    )
                  }
                  const targetMarkers = await readMarkers()
                  const dispatch = async (key: 'PageUp' | 'PageDown') => {
                    const expected = key === 'PageUp' ? '\x1b[5~' : '\x1b[6~'
                    assert.deepEqual(
                      await nativeSize(),
                      startDimensions,
                      'Terminal dimensions changed during scroll',
                    )
                    assert.deepEqual(
                      (await state()).identity,
                      start.identity,
                      'Native terminal owner changed during scroll',
                    )
                    assert.equal(
                      displayedRemote,
                      start.displayedRemote,
                      'Displayed vault changed during scroll',
                    )
                    assert.equal(pendingInput, '')
                    const beforeGesture = await state()
                    const gestureInputStart = inputs.length
                    pendingInput = expected
                    inputAction = label + ':native-scroll:' + key
                    for (const type of ['keyDown', 'keyUp'])
                      await win!.webContents.debugger.sendCommand('Input.dispatchKeyEvent', {
                        type,
                        key,
                        code: key,
                        windowsVirtualKeyCode: key === 'PageUp' ? 33 : 34,
                      })
                    await wait('native scroll input delivery ' + key, () => pendingInput === '')
                    const afterGesture = await state()
                    assert.deepEqual(await nativeSize(), startDimensions)
                    assert.equal(
                      resizes.filter((resize) => resize.id === terminalId).length,
                      resizeCount,
                      'Terminal dimensions changed during the measured interval',
                    )
                    assert.equal(afterGesture.requests.length, requestCount)
                    assert.equal(
                      afterGesture.inputCount,
                      beforeGesture.inputCount + 1,
                      'Native scroll gesture did not produce exactly one terminal input record',
                    )
                    const gestureInputs = inputs
                      .slice(gestureInputStart)
                      .filter((input) => input.action === inputAction)
                    assert.equal(
                      gestureInputs.length,
                      1,
                      'Scroll key input was absent or duplicated',
                    )
                    gestures.push({
                      key,
                      expectedBytes: expected,
                      action: inputAction,
                      beforeInputCount: beforeGesture.inputCount,
                      afterInputCount: afterGesture.inputCount,
                      inputRecord: structuredClone(gestureInputs[0]),
                    })
                  }
                  const awayMarkersBefore = targetMarkers
                  await dispatch('PageUp')
                  await wait('painted transcript moved away', async () => {
                    const markers = await readMarkers()
                    return markers.length > 0 && markers.join('|') !== awayMarkersBefore.join('|')
                  })
                  const awayMarkers = await readMarkers()
                  const awayBeforeActivation = await state()
                  assert.equal(
                    await evaluate('window.claudeProductionCallers.activateRememberedHint()'),
                    false,
                  )
                  const awayState = await state()
                  assert.deepEqual(awayState.opened, awayBeforeActivation.opened)
                  assert.equal(awayState.inputCount, awayBeforeActivation.inputCount)
                  assert.equal(awayState.inputCount, initialInputCount + 1)
                  await capture('scroll-away')
                  const awaySize = await nativeSize()
                  const away = {
                    markers: awayMarkers,
                    staleRejected: true,
                    opened: awayState.opened,
                    inputCount: awayState.inputCount,
                    owner: JSON.stringify(awayState.identity),
                    owners: awayState.owners,
                    display: awayState.display,
                    dimensions: { cols: awaySize.cols, rows: awaySize.rows },
                    image: `${label}-scroll-away.png`,
                  }
                  await dispatch('PageDown')
                  await wait('painted transcript returned', async () => {
                    const markers = await readMarkers()
                    return markers.length > 0 && markers.join('|') !== awayMarkers.join('|')
                  })
                  const returnedMarkers = await readMarkers()
                  assert.deepEqual(
                    returnedMarkers,
                    targetMarkers,
                    'Native scroll did not return to the captured transcript position',
                  )
                  const returnedBeforeActivation = await state()
                  assert.equal(
                    await evaluate('window.claudeProductionCallers.activateRememberedHint()'),
                    false,
                  )
                  const returnedState = await state()
                  assert.deepEqual(returnedState.opened, returnedBeforeActivation.opened)
                  assert.equal(returnedState.inputCount, returnedBeforeActivation.inputCount)
                  assert.equal(returnedState.inputCount, initialInputCount + 2)
                  await capture('scroll-return')
                  const measuredKeys = await evaluate(
                    'window.claudeProductionCallers.endMeasuredKeys()',
                  )
                  const measuredInputEndIndex = inputs.length
                  const measuredOutputEnd = output.length
                  assert.equal(returnedState.displayedRemote, start.displayedRemote)
                  assert.deepEqual(returnedState.identity, start.identity)
                  assert.deepEqual(returnedState.owners, start.owners)
                  await evaluate('document.querySelector("[data-pane=fixture]").focus()')
                  await pause(350)
                  for (const type of ['keyDown', 'keyUp'])
                    await win!.webContents.debugger.sendCommand('Input.dispatchKeyEvent', {
                      type,
                      key: 'f',
                      code: 'KeyF',
                      windowsVirtualKeyCode: 70,
                      ...(type === 'keyDown' ? { text: 'f', unmodifiedText: 'f' } : {}),
                    })
                  await wait(
                    'fresh current scroll link hints',
                    async () =>
                      (await state()).hints.filter(
                        (hint: { target: string }) => hint.target !== 'Show agent hints',
                      ).length === 2,
                  )
                  const freshHints = await state()
                  const freshTarget = freshHints.hints.find(
                    (hint: { target: string }) => hint.target === target,
                  )
                  assert(freshTarget?.key, 'Fresh scroll target is absent')
                  assert.equal(
                    await evaluate('window.claudeProductionCallers.activateRememberedHint()'),
                    false,
                  )
                  for (const character of freshTarget.key) {
                    assert(/^[a-z]$/.test(character))
                    for (const type of ['keyDown', 'keyUp'])
                      await win!.webContents.debugger.sendCommand('Input.dispatchKeyEvent', {
                        type,
                        key: character,
                        code: 'Key' + character.toUpperCase(),
                        windowsVirtualKeyCode: character.toUpperCase().charCodeAt(0),
                        ...(type === 'keyDown'
                          ? { text: character, unmodifiedText: character }
                          : {}),
                      })
                  }
                  await wait(
                    'fresh scroll link activates once',
                    async () => (await state()).opened.length === initialOpened.length + 1,
                  )
                  const activated = await state()
                  const dimensions = await nativeSize()
                  const outputEnd = measuredOutputEnd
                  const outputSegment = output.subarray(outputStart, outputEnd)
                  assert.equal(measuredKeys.dropped, 0, 'Measured key recorder overflowed')
                  assert.equal(
                    measuredKeys.events.length,
                    4,
                    'Measured interval has extra key events',
                  )
                  gestures.forEach((gesture, index) => {
                    gesture.events = measuredKeys.events.slice(index * 2, index * 2 + 2)
                  })
                  const evidence = {
                    target,
                    targetMarkers,
                    gestures,
                    measuredKeys,
                    initialAdmission,
                    inputAction: label + ':native-scroll:',
                    inputStartIndex,
                    inputEndIndex: measuredInputEndIndex,
                    recoveryInputEndIndex: inputs.length,
                    recoveryInputHistory: structuredClone(inputs.slice(measuredInputEndIndex)),
                    away,
                    returned: {
                      markers: returnedMarkers,
                      staleRejected: true,
                      opened: returnedState.opened,
                      inputCount: returnedState.inputCount,
                      owner: JSON.stringify(returnedState.identity),
                      owners: returnedState.owners,
                      display: returnedState.display,
                      dimensions: { cols: dimensions.cols, rows: dimensions.rows },
                      image: `${label}-scroll-return.png`,
                    },
                    freshActivation: {
                      target: activated.opened.at(-1),
                      opened: activated.opened,
                      inputCount: activated.inputCount,
                    },
                    initialOpened,
                    initialInputCount,
                    finalOpened: [...activated.opened],
                    urlDelta: activated.opened.slice(initialOpened.length),
                    inputHistory: structuredClone(
                      inputs.slice(inputStartIndex, measuredInputEndIndex),
                    ),
                    owner,
                    owners: start.owners,
                    display: start.display,
                    startDimensions: { cols: startDimensions.cols, rows: startDimensions.rows },
                    output: {
                      startOffset: outputStart,
                      endOffset: outputEnd,
                      bytes: outputSegment.length,
                      sha256: createHash('sha256').update(outputSegment).digest('hex'),
                      base64: output.toString('base64'),
                    },
                    modelRequestsAfterStart: activated.requests.length - requestCount,
                    alternateBufferChanged: /\x1b\[\?1049[hl]/.test(
                      alternateStart + outputSegment.toString('utf8'),
                    ),
                  }
                  return evidence
                },
                readinessRetired: (retirement: Record<string, unknown>) =>
                  trace({ phase: 'resize-hint-readiness-retired', ...retirement }),
                resizeWindow,
                restoreWindow,
                settle: () => pause(350),
                switchAccount: (login: string) =>
                  evaluate(
                    'window.claudeProductionCallers.switchAccount(' + JSON.stringify(login) + ')',
                  ),
                rememberHint: (url: string) =>
                  evaluate(
                    'window.claudeProductionCallers.rememberHint(' + JSON.stringify(url) + ')',
                  ),
                revisit: () => evaluate('window.claudeProductionCallers.revisit()'),
                activateRememberedHint: () =>
                  evaluate('window.claudeProductionCallers.activateRememberedHint()'),
                hintKey: async (key: string) => {
                  assert(/^[a-z]$/.test(key), 'Invalid displayed hint key')
                  const samples: Record<string, unknown>[] = []
                  const attempt: { key: string; samples: typeof samples; error?: string } = {
                    key,
                    samples,
                  }
                  diagnostics.hintKeys.push(attempt)
                  if (diagnostics.hintKeys.length > 64) {
                    diagnostics.hintKeys.shift()
                    diagnostics.hintKeysDropped++
                  }
                  const sample = async (phase: string) => {
                    const startedAt = Date.now()
                    const dom = await evaluate(
                      'window.claudeProductionCallers.diagnosticSnapshot()',
                    )
                    samples.push({
                      phase,
                      startedAt,
                      at: Date.now(),
                      outputBytes: output.length,
                      inputCount: inputs.filter(
                        (input) => input.action !== 'solicited-native-terminal-protocol',
                      ).length,
                      openedCount: opened.length,
                      dom,
                    })
                  }
                  await sample('before-dispatch')
                  for (const type of ['keyDown', 'keyUp']) {
                    trace({ phase: 'hint-dispatch-start', type, key })
                    try {
                      await win!.webContents.debugger.sendCommand('Input.dispatchKeyEvent', {
                        type,
                        key,
                        code: 'Key' + key.toUpperCase(),
                        windowsVirtualKeyCode: key.toUpperCase().charCodeAt(0),
                        ...(type === 'keyDown' ? { text: key, unmodifiedText: key } : {}),
                      })
                    } catch (error) {
                      attempt.error = String(error)
                      throw error
                    } finally {
                      trace({ phase: 'hint-dispatch-end', type, key })
                      await sample('after-' + type)
                    }
                  }
                },
                type: (value: string) =>
                  input('type', value, async () => {
                    for (const character of value) {
                      const code = character === ' ' ? 'Space' : 'Key' + character.toUpperCase()
                      await win!.webContents.debugger.sendCommand('Input.dispatchKeyEvent', {
                        type: 'keyDown',
                        key: character,
                        code,
                        text: character,
                        unmodifiedText: character,
                        windowsVirtualKeyCode: character.toUpperCase().charCodeAt(0),
                      })
                      await win!.webContents.debugger.sendCommand('Input.dispatchKeyEvent', {
                        type: 'keyUp',
                        key: character,
                        code,
                        windowsVirtualKeyCode: character.toUpperCase().charCodeAt(0),
                      })
                    }
                  }),
                key: (key: string) =>
                  input(key, key === 'Enter' ? '\r' : '\x1b', async () => {
                    assert(['Enter', 'Escape'].includes(key))
                    for (const type of ['keyDown', 'keyUp'])
                      await win!.webContents.debugger.sendCommand('Input.dispatchKeyEvent', {
                        type,
                        key,
                        code: key,
                        windowsVirtualKeyCode: key === 'Enter' ? 13 : 27,
                      })
                  }),
                hints: async (scope: string) => {
                  if (scope !== 'global') {
                    await evaluate('document.querySelector("[data-pane=fixture]").focus()')
                    await pause(350)
                    await evaluate(
                      `document.querySelector('[data-session-terminal] button[aria-label="Show agent hints"]').click()`,
                    )
                    return
                  }
                  await evaluate('document.querySelector("[data-fixture-global]").focus()')
                  await pause(350)
                  for (const type of ['keyDown', 'keyUp'])
                    await win!.webContents.debugger.sendCommand('Input.dispatchKeyEvent', {
                      type,
                      key: 'f',
                      code: 'KeyF',
                      windowsVirtualKeyCode: 70,
                      ...(type === 'keyDown' ? { text: 'f', unmodifiedText: 'f' } : {}),
                    })
                },
                clearHints: () => evaluate('window.dispatchEvent(new Event("blur"))'),
                pointer: async (url: string, modified: boolean) => {
                  const point = await evaluate(`(() => {
                const root=document.querySelector('[data-session-terminal] .xterm-rows');if(!root)return null;
                const walker=document.createTreeWalker(root,NodeFilter.SHOW_TEXT);const nodes=[];let all='',node;
                while(node=walker.nextNode()){nodes.push({node,start:all.length});all+=node.textContent;}
                const index=all.indexOf(${JSON.stringify(url)});if(index<0)return null;
                const first=nodes.find(entry=>entry.start<=index&&entry.start+entry.node.length>index);if(!first)return null;
                const range=document.createRange();range.setStart(first.node,index-first.start);range.setEnd(first.node,Math.min(first.node.length,index-first.start+4));
                const row=first.node.parentElement.closest(".xterm-rows > div");if(!row)return null;
                const prefix=document.createRange();prefix.selectNodeContents(row);prefix.setEnd(first.node,index-first.start);
                const column=prefix.toString().length+1;
                const r=range.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2,width:r.width,height:r.height,row:[...row.parentElement.children].indexOf(row)+1,minColumn:column,maxColumn:column+3};
              })()`)
                  assert(
                    point?.width > 0 && point?.height > 0,
                    'Actual painted URL has no pointer target',
                  )
                  assertNativePromptSafe(await text())
                  pendingPointer = {
                    row: point.row,
                    minColumn: point.minColumn,
                    maxColumn: point.maxColumn,
                    remaining: 4,
                  }
                  await evaluate('window.claudeProductionCallers.beginPointerObservation()')
                  try {
                    for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) {
                      await win!.webContents.debugger.sendCommand('Input.dispatchMouseEvent', {
                        type,
                        x: point.x,
                        y: point.y,
                        modifiers: modified ? 4 : 0,
                        ...(type === 'mouseMoved' ? {} : { button: 'left', clickCount: 1 }),
                      })
                      if (type === 'mouseMoved') await pause(150)
                    }
                    await pause(150)
                    return {
                      events: await evaluate(
                        'window.claudeProductionCallers.endPointerObservation()',
                      ),
                      point: {
                        x: point.x,
                        y: point.y,
                        row: point.row,
                        minColumn: point.minColumn,
                        maxColumn: point.maxColumn,
                      },
                    }
                  } finally {
                    pendingPointer = null
                    await evaluate('window.claudeProductionCallers.endPointerObservation()')
                  }
                },
              },
            })
            Object.assign(entry, outcome)
          } catch (error) {
            entry.error = String(error)
            await capture('native-failure').catch((captureError) => {
              entry.captureError = String(captureError)
            })
            throw error
          } finally {
            await evaluate('window.claudeProductionCallers.endMeasuredKeys()').catch(() => {})
            diagnostics.renderer = await evaluate(
              'window.claudeProductionCallers.diagnostics()',
            ).catch((error) => ({ error: String(error) }))
            entry.context = ctx.snapshot()
            entry.rawOutput = {
              source: 'production-attach-replay-and-live-pty-data',
              bytes: output.length,
              sha256: createHash('sha256').update(output).digest('hex'),
              base64: output.toString('base64'),
            }
          }
        } finally {
          entry.contexts = scenarioOwners.map((owner) => ({
            remote: owner.remote,
            vault: owner.vault,
            sessionId: owner.sessionId,
            terminalId: owner.terminalId,
            terminalOwner: owner.identity,
            listing: owner.listing,
            pendingOwnershipChecks: owner.pendingOwnershipChecks,
            context: owner.context.snapshot(),
          }))
          presentation.select(null)
          await evaluate('window.claudeProductionCallers.present(null)').catch(() => {})
          displayedRemote = ''
          await pause(100)
          const failures: unknown[] = []
          const closedContexts: Record<string, unknown>[] = []
          for (const owner of scenarioOwners) {
            try {
              await closeContext(owner)
              const ctx = owner.context
              const closedModel = {
                port: ctx.model.port,
                listening: ctx.model.server.listening,
                connections: await new Promise<number>((resolve, reject) =>
                  ctx.model.server.getConnections((error, count) =>
                    error ? reject(error) : resolve(count),
                  ),
                ),
              }
              const closedContext = ctx.snapshot()
              closedContexts.push({ remote: owner.remote, closedContext, closedModel })
              if (owner.remote === remote) {
                entry.closedContext = closedContext
                entry.closedModel = closedModel
              }
              assert.equal(closedModel.listening, false)
              assert.equal(closedModel.connections, 0)
            } catch (error) {
              failures.push(error)
              closedContexts.push({
                remote: owner.remote,
                error: String(error),
                closedContext: owner.context.snapshot(),
              })
            }
          }
          entry.closedContexts = closedContexts
          await persist('partial-result.json', { ...result, owners, contexts: contextSnapshots() })
          if (failures.length)
            throw new AggregateError(failures, 'Scenario native cleanup incomplete')
        }
      }
    }
  }
  ensureRunning()
  clearInterval(frameTimer)
  await frameWork
  await frame()
  result = {
    ...result,
    ok: true,
    electron: process.versions.electron,
    chromium: process.versions.chrome,
    frames,
    nonactivating: {
      visible: win.isVisible(),
      focused: win.isFocused(),
      paintWhenInitiallyHidden: true,
      backgroundThrottling: false,
    },
    owners,
  }
}
function stop() {
  if (stopped) return
  stopped = true
  abort.abort(new Error('Live fixture interrupted'))
  void cleanup().catch(() => {})
}
process.on('SIGINT', stop)
process.on('SIGTERM', stop)
const shutdownPoll = setInterval(() => {
  void readFile(join(root, 'shutdown.request'), 'utf8')
    .then((text) => {
      if (JSON.parse(text).nonce === nonce) stop()
    })
    .catch(() => {})
}, 100)
shutdownPoll.unref()
app.on('window-all-closed', () => {})
app.on('before-quit', (event) => {
  event.preventDefault()
  stop()
})
runWork = run()
void runWork
  .catch(async (error) => {
    result = {
      ...result,
      ok: false,
      error: String(error),
      context: context?.snapshot(),
      contexts: contextSnapshots(),
      owners,
    }
    if (!stopped && !cleanupWork && win && !win.isDestroyed()) {
      let onAbort: (() => void) | undefined
      const cancelled = new Promise<undefined>((resolve) => {
        onAbort = () => resolve(undefined)
        abort.signal.addEventListener('abort', onAbort, { once: true })
      })
      try {
        const image = await Promise.race([
          win.webContents.capturePage(undefined, { stayHidden: true, stayAwake: true }),
          cancelled,
        ])
        if (image && !abort.signal.aborted && !image.isEmpty())
          await writeFile(join(evidence, 'failure.png'), image.toPNG())
        if (!abort.signal.aborted)
          result.failureScreen = await Promise.race([
            win.webContents.executeJavaScript('document.body.innerText'),
            cancelled,
          ])
      } catch (captureError) {
        result.captureError = String(captureError)
      } finally {
        if (onAbort) abort.signal.removeEventListener('abort', onAbort)
      }
    }
  })
  .finally(async () => {
    clearInterval(shutdownPoll)
    const settled = await cleanup().catch((error) => {
      result.cleanupError = String(error)
      return false
    })
    result = {
      ...result,
      owners,
      ok: result.ok === true && settled && !stopped && !rejected.length,
    }
    try {
      await persist('result.json', result)
    } catch {
      result.ok = false
    }
    app.exit(result.ok === true ? 0 : 1)
  })
