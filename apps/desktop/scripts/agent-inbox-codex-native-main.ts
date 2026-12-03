import assert from 'node:assert/strict'
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { app, BrowserWindow, ipcMain, session } from 'electron'
import { emptyVaultSnapshot, VAULT_SETTING_DEFAULTS } from '@holi/shared'
import { createBridgeServer } from '../src/main/bridge/server'
import { createCodexTuiContext } from '../src/plugins/agent/test/fixtures/codex-tui-context'
import { createPiTuiContext } from '../src/plugins/agent/test/fixtures/pi-tui-context'
import { agentCapabilities } from '../src/plugins/agent/main/host/capabilities'
import { createInbox } from '../src/plugins/agent/main/inbox/inbox'
import { parseInbox } from '../src/plugins/agent/main/inbox/rules'

const root = process.env.HOLI_542_ROOT!
const evidence = process.env.HOLI_542_EVIDENCE!
const bin = process.env.HOLI_928_BIN!
const helper = process.env.HOLI_928_NATIVE_HELPER!
const nonce = process.env.HOLI_928_NONCE!
const provider = process.env.HOLI_INBOX_NATIVE_PROVIDER === 'pi' ? 'pi' : 'codex'
const issue = provider === 'pi' ? 941 : 928
const mode = process.env.HOLI_INBOX_PI_MODE ?? 'ordinary'
const remote = provider === 'pi' ? 'fixture/941-inbox' : 'fixture/928-inbox'
const checks: string[] = []
const owners: Array<{ directory: string | null; removed: boolean; nativeDrained: boolean }> = []
const processes: Array<{
  nativePid?: number
  anchorPid?: number
  supervisorPid?: number
  stateDirectory?: string
  receipt?: unknown
}> = []
type NativeContext =
  Awaited<ReturnType<typeof createCodexTuiContext>> | Awaited<ReturnType<typeof createPiTuiContext>>
let context: NativeContext | undefined
let bridge = createBridgeServer()
let bridgeClosed = false
let win: BrowserWindow | undefined
let nativeInbox: ReturnType<typeof createInbox> | undefined
const detachSubscriptions = new Map<string, () => void>()
const inputWrites = new Set<Promise<void>>()
const inputFailures: string[] = []
let leaseActive = true
let cleanupWork: Promise<boolean> | undefined
let contextSetup: Promise<void> | undefined
let runWork: Promise<void> | undefined
let stopRequested = false
let result: Record<string, unknown> = {
  ok: false,
  issue,
  provider,
  mode,
  nonce,
  checks,
  fixtureScope:
    provider === 'pi'
      ? 'consumed542frame,nativePiInbox,notOSbanner/fullapp'
      : 'consumed542frame,nativeCodexonly,notOSbanner/fullapp',
}
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
const mark = (name: string) => checks.push(name)

async function persist(name: string, value: unknown) {
  const text = JSON.stringify(value, null, 2)
  await Promise.all([writeFile(join(root, name), text), writeFile(join(evidence, name), text)])
}

async function cleanup() {
  leaseActive = false
  return (cleanupWork ??= (async () => {
    const failures: string[] = []
    // Join all acquisition without misclassifying the scenario's own failure
    // as unconfirmed physical drainage. The run result retains that failure.
    await runWork?.catch(() => {})
    for (const detach of detachSubscriptions.values()) {
      try {
        detach()
      } catch (error) {
        failures.push(String(error))
      }
    }
    detachSubscriptions.clear()
    for (const work of [
      async () => {
        await Promise.allSettled([...inputWrites])
      },
      async () => {
        if (context) await context.close()
      },
      async () => {
        await bridge.stop()
        bridgeClosed = true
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
    const nativeReceipts = context?.snapshot().native.map((item) => item.receipt) ?? []
    processes.forEach((owned, index) => {
      owned.receipt = nativeReceipts[index] ?? null
    })
    const settled = failures.length === 0 && owners.every((owner) => owner.nativeDrained)
    const receipt = {
      nonce,
      root,
      settled,
      runSettled: runWork !== undefined,
      contextCreated: context !== undefined,
      owners,
      processesDrained: owners.every((owner) => owner.nativeDrained),
      contextsRemoved: owners.every((owner) => owner.removed),
      bridgeClosed,
      processes: nativeReceipts,
      ...(failures.length ? { error: failures.join('; ').slice(0, 1000) } : {}),
    }
    await persist('native-cleanup.json', receipt)
    return settled
  })())
}

async function run() {
  assert(root && evidence && bin && helper && nonce, 'Native Codex fixture admission missing')
  await Promise.all([mkdir(root, { recursive: true }), mkdir(evidence, { recursive: true })])
  const isolated = {
    userData: join(root, 'user-data'),
    appData: join(root, 'app-data'),
    sessionData: join(root, 'session-data'),
  }
  await Promise.all(Object.values(isolated).map((path) => mkdir(path, { recursive: true })))
  app.setName('Holi native Inbox fixture')
  app.setPath('userData', isolated.userData)
  app.setPath('appData', isolated.appData)
  app.setPath('sessionData', isolated.sessionData)
  process.env.HOLI_VAULT_ROOT = join(root, 'vaults')
  await app.whenReady()
  session.defaultSession.webRequest.onBeforeRequest((details, callback) => {
    callback(/^(file|data|devtools):/.test(details.url) ? {} : { cancel: true })
  })
  await bridge.start()
  const requireFromRoot = createRequire(join(root, 'package.json'))
  const { startOwnedPty } = requireFromRoot(helper) as {
    startOwnedPty: (options: Record<string, unknown>) => Promise<{
      output: Buffer
      failure?: Error
      waitForExit(): Promise<unknown>
      write(data: string): Promise<void>
      close(): Promise<{ drained: boolean }>
    }>
  }
  const startOwned = async (options: Record<string, unknown>) => {
    const handle = await startOwnedPty(options)
    processes.push({ stateDirectory: String(options.stateDirectory) })
    return handle
  }
  contextSetup = (
    provider === 'pi'
      ? createPiTuiContext({
          root,
          bin,
          remote,
          onOwned: (owner) => owners.push(owner),
          startOwned,
          helpers: await import(process.env.HOLI_INBOX_PI_HELPERS!),
          nodeBin: process.env.HOLI_INBOX_NATIVE_NODE!,
        })
      : createCodexTuiContext({
          root,
          bin,
          bridge,
          remote,
          mode: 'success',
          onOwned: (owner) => owners.push(owner),
          startOwnedPty: startOwned,
        })
  ).then((created) => {
    context = created
  })
  await contextSetup
  assert(context)
  const ensureRunning = () => assert(!stopRequested, 'Native fixture cancelled')
  ensureRunning()
  const readyContext = context
  assert(readyContext)
  const lease = () => Boolean(leaseActive && !cleanupWork && (!win || !win.isDestroyed()))
  const startArgs = { cols: 120, rows: 40, prompt: 'Reply with a short fixture acknowledgement.' }
  const started =
    mode === 'fenced' && 'startFenced' in readyContext
      ? await readyContext.startFenced(startArgs, lease)
      : await readyContext.sessions.start(provider, startArgs, lease)
  ensureRunning()
  assert(started.ok, 'Codex session did not start')
  const sessionId = context.sessions.sessions()[0]?.id
  assert(sessionId, 'Production session id missing')
  const terminalId = context.sessions.terminalOf(sessionId)
  assert(terminalId, 'Production terminal missing')
  const deadline = Date.now() + 45000
  if ('lifecycleAdmitted' in context) {
    while (Date.now() < deadline && !context.lifecycleAdmitted.some((entry) => entry.admitted)) {
      ensureRunning()
      await pause(100)
    }
    assert(
      context.lifecycleAdmitted.some((entry) => entry.admitted),
      'Native session start was not admitted',
    )
    while (
      Date.now() < deadline &&
      !context.consumed.some((entry) => entry.kind === 'turn' && entry.admitted)
    ) {
      ensureRunning()
      await pause(100)
    }
    assert(
      context.consumed.some((entry) => entry.kind === 'turn' && entry.admitted),
      'Native turn completion was not admitted',
    )
    mark('native-codex-session-and-turn-admitted')
  } else {
    const pi = context
    const ready = () =>
      pi.snapshot().trustObservations.denied &&
      pi.model.requests.length > 0 &&
      pi.terminals.snapshot(terminalId).output.includes('Held-open synthetic response.')
    while (Date.now() < deadline && !ready()) {
      ensureRunning()
      await pause(100)
    }
    assert(ready(), 'Native Pi trust cancellation and synthetic model response were not observed')
    await pi.terminals.write(terminalId, '\x1b', lease)
    while (Date.now() < deadline && !pi.model.streams[0]?.closed) {
      ensureRunning()
      await pause(50)
    }
    assert(
      pi.model.streams[0]?.closed,
      'Held Pi model stream did not close after native cancellation',
    )
    mark('native-pi-trust-denied-and-model-response-cancelled')
  }
  ensureRunning()
  const activeRemote = context.snapshot().remote
  const vaultPath = join(context.snapshot().directory!, 'vault')
  const sessionIdForLease = sessionId
  ensureRunning()
  win = new BrowserWindow({
    width: 1400,
    height: 900,
    show: true,
    webPreferences: {
      preload: join(root, 'preload.cjs'),
      sandbox: true,
      contextIsolation: true,
      webgl: false,
      nodeIntegration: false,
    },
  })
  win.webContents.on('console-message', (event) => {
    if (event.level === 'error') console.error('fixture renderer:', event.message.slice(0, 2000))
  })
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-navigate', (event) => event.preventDefault())
  const send = (channel: string, payload: unknown) => {
    if (win && !win.isDestroyed()) win.webContents.send(channel, payload)
  }
  let inboxState = parseInbox({ entries: [], seen: null })
  let inboxWrites = Promise.resolve()
  nativeInbox = createInbox({
    store: {
      read: async () => {
        await inboxWrites
        return inboxState
      },
      update: async (edit) => {
        let updated = inboxState
        const work = inboxWrites.then(async () => {
          updated = await edit(inboxState)
          inboxState = updated
          return updated
        })
        inboxWrites = work.then(
          () => {},
          () => {},
        )
        return work
      },
    },
    notify: () => false,
    changed: (payload) => send('smoke-event', { remote: activeRemote, name: 'inbox', payload }),
  })
  const vaults = [{ remote: activeRemote, name: activeRemote, path: vaultPath }]
  const terminalAdapter = {
    list: () => context!.terminals.list(),
    claim: (id: string, presentationLease: () => boolean) =>
      context!.terminals.claim(id, presentationLease),
    close: (id: string) => context!.terminals.close(id),
    async attach(id: string, presentationLease: () => boolean) {
      const attachment = await context!.terminals.attach(
        id,
        presentationLease,
        (data) =>
          send('smoke-event', { remote: activeRemote, name: 'pty-data', payload: { id, data } }),
        () =>
          send('smoke-event', {
            remote: activeRemote,
            name: 'pty-exit',
            payload: { id, code: null },
          }),
      )
      if (!attachment) return ''
      detachSubscriptions.set(id, attachment.detach)
      return attachment.output
    },
  }
  const capabilities = agentCapabilities({
    liveRemote: () => (lease() ? activeRemote : null),
    presentationLease: () => lease,
    sessions: context.sessions as never,
    own: context.sessions as never,
    terminals: terminalAdapter as never,
    jobs: {
      sessions: () => [],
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
    providers: () => [],
    defaultProvider: async () => provider,
    commitNow: async () => {},
    ...('background' in context ? { pi: context.background } : {}),
  })
  ipcMain.handle('542-smoke', async (event, action: string, payload?: unknown) => {
    assert.equal(event.sender, win!.webContents)
    assert.equal(event.senderFrame, win!.webContents.mainFrame)
    if (action === 'vaults') return vaults
    if (action !== 'trpc') throw new Error(`Unknown action ${action}`)
    const op = payload as {
      path: string
      input: { remote: string; name?: string; paramsJson?: string }
    }
    const { remote: target, name, paramsJson } = op.input ?? {}
    assert.equal(target, activeRemote)
    const params = JSON.parse(paramsJson ?? '{}')
    if (op.path === 'vaults.open') return emptyVaultSnapshot()
    if (op.path === 'settings.read') return { ...VAULT_SETTING_DEFAULTS, warnings: [] }
    if (op.path === 'cap.names') return []
    assert.equal(op.path, 'cap.run')
    if (name === 'agent.inbox') return nativeInbox!.view()
    if (name === 'agent.inboxSeen') return nativeInbox!.seen()
    if (name === 'agent.inboxDismiss') return nativeInbox!.dismiss(String(params.id))
    if (name === 'agent.providers' || name === 'agent.history' || name === 'agent.turns') return []
    if (name === 'agent.sessions')
      return [
        ...context!.sessions.sessions(),
        ...('background' in context! ? context!.background.sessions() : []),
      ]
    if (name === 'agent.terminals') return context!.terminals.list()
    const capability = (
      capabilities as Record<
        string,
        { params: (raw: unknown) => unknown; run: (ctx: unknown, params: unknown) => unknown }
      >
    )[name!]
    if (!capability) throw new Error(`Unsupported capability ${name}`)
    return capability.run({ remote: target, root: vaultPath }, capability.params(params))
  })
  ipcMain.on('928-plugin-event', (event, payload: unknown) => {
    try {
      assert.equal(event.sender, win?.webContents)
      assert.equal(event.senderFrame, win?.webContents.mainFrame)
      const message = payload as {
        plugin: string
        remote: string
        name: string
        payload: { id: string; data?: unknown; cols?: number; rows?: number }
      }
      assert(message && message.plugin === 'agent' && message.remote === activeRemote)
      assert(['pty-write', 'pty-resize', 'pty-appearance'].includes(message.name))
      assert(message.payload && typeof message.payload === 'object')
      assert.equal(typeof message.payload.id, 'string')
      const id = message.payload.id
      assert(
        context!.terminals.list().some((terminal) => terminal.id === id),
        'unknown native terminal',
      )
      if (message.name === 'pty-resize') {
        assert(Number.isInteger(message.payload.cols) && Number.isInteger(message.payload.rows))
        assert(
          message.payload.cols! >= 1 &&
            message.payload.cols! <= 1000 &&
            message.payload.rows! >= 1 &&
            message.payload.rows! <= 1000,
        )
      } else if (message.name === 'pty-appearance') {
        assert(message.payload && typeof message.payload === 'object')
      } else if (message.name === 'pty-write') {
        assert.equal(typeof message.payload.data, 'string', 'PTY input must be text')
        const tracked = context!.terminals.write(id, message.payload.data as string, lease)
        inputWrites.add(tracked)
        void tracked.then(
          () => inputWrites.delete(tracked),
          (error) => {
            inputFailures.push(String(error))
          },
        )
      }
    } catch (error) {
      leaseActive = false
      inputFailures.push(String(error))
    }
  })
  ensureRunning()
  await win.loadFile(join(root, 'renderer.html'))
  ensureRunning()
  const rendererDeadline = Date.now() + 12_000
  while (
    Date.now() < rendererDeadline &&
    !(await win.webContents.executeJavaScript(
      `window.smoke542?.state?.().sessions?.some((item) => item.id === ${JSON.stringify(sessionId)}) && window.smoke542?.state?.().terminals?.some((item) => item.id === ${JSON.stringify(terminalId)})`,
    ))
  ) {
    ensureRunning()
    await pause(80)
  }
  ensureRunning()
  assert(
    await win.webContents.executeJavaScript(
      `window.smoke542?.state?.().sessions?.some((item) => item.id === ${JSON.stringify(sessionId)}) && window.smoke542?.state?.().terminals?.some((item) => item.id === ${JSON.stringify(terminalId)})`,
    ),
    'Renderer did not mount the native session and terminal',
  )
  const inboxEntry = {
    title: 'Native agent review',
    line: `Native ${provider === 'pi' ? 'Pi' : 'Codex'} session needs review`,
    session: sessionIdForLease,
  }
  await nativeInbox.raise(inboxEntry)
  const duplicate = await nativeInbox.raise(inboxEntry)
  assert.equal(duplicate, 'repeat')
  assert.equal((await nativeInbox.view()).entries.length, 1)
  const waitFor = async (label: string, expression: string, timeout = 12_000) => {
    const until = Date.now() + timeout
    while (Date.now() < until) {
      ensureRunning()
      if (await win!.webContents.executeJavaScript(expression)) return
      ensureRunning()
      await pause(100)
    }
    ensureRunning()
    throw new Error(`Timed out waiting for ${label}`)
  }
  const buttonBounds = async (label: string) => {
    const bounds = await win!.webContents.executeJavaScript(`(() => {
      const candidates = [...document.querySelectorAll('button')];
      const element = candidates.find((item) => item.innerText?.includes(${JSON.stringify(label)}));
      if (!element) return null;
      const r = element.getBoundingClientRect();
      return { x: r.x + r.width / 2, y: r.y + r.height / 2, width: r.width, height: r.height };
    })()`)
    assert(bounds && bounds.width > 0 && bounds.height > 0, `Visible button missing: ${label}`)
    return bounds as { x: number; y: number; width: number; height: number }
  }
  const clickButton = async (label: string) => {
    const point = await buttonBounds(label)
    win!.webContents.debugger.sendCommand('Input.dispatchMouseEvent', {
      type: 'mouseMoved',
      x: point.x,
      y: point.y,
    })
    win!.webContents.debugger.sendCommand('Input.dispatchMouseEvent', {
      type: 'mousePressed',
      x: point.x,
      y: point.y,
      button: 'left',
      clickCount: 1,
    })
    win!.webContents.debugger.sendCommand('Input.dispatchMouseEvent', {
      type: 'mouseReleased',
      x: point.x,
      y: point.y,
      button: 'left',
      clickCount: 1,
    })
  }
  ensureRunning()
  win.webContents.debugger.attach('1.3')
  const reviewLabel = 'Native agent review'
  await waitFor(
    'rendered inbox row',
    `document.body.innerText.includes(${JSON.stringify(reviewLabel)})`,
  )
  mark('native-inbox-row-available-renderer-mounted')
  const conversationId = context.sessions.sessions()[0]?.conversationId
  assert(conversationId)
  let nativeSessionHeader: { id: string; cwd?: string } | undefined
  let sessionFile: string | undefined
  if (provider === 'pi') {
    const folder = join(context.snapshot().directory!, 'sessions')
    const files = await readdir(folder)
    sessionFile = join(
      folder,
      files.find((file) => file.endsWith('.jsonl') && file.includes(conversationId)) ??
        'missing-session',
    )
    nativeSessionHeader = JSON.parse((await readFile(sessionFile, 'utf8')).split('\n')[0]!)
    assert.equal(
      nativeSessionHeader?.id,
      conversationId,
      'Native Pi persisted conversation differs from production session',
    )
  }
  const ownedProcess =
    provider === 'pi'
      ? processes.find(
          (item) =>
            item.stateDirectory &&
            context!
              .snapshot()
              .native.some(
                (native) =>
                  'stateDirectory' in native &&
                  native.stateDirectory === item.stateDirectory &&
                  native.argv?.includes('--model'),
              ),
        )
      : processes[0]
  assert(ownedProcess?.stateDirectory, 'Native provider process state missing')
  const statePath = join(ownedProcess.stateDirectory, 'owned-pty.json')
  const identity = JSON.parse(await readFile(statePath, 'utf8')) as {
    nativePid: number
    anchorPid: number
    supervisorPid: number
    nativeExit?: unknown
  }
  assert(
    [identity.nativePid, identity.anchorPid, identity.supervisorPid].every(Number.isSafeInteger),
  )
  const alive = (pid: number) => {
    try {
      process.kill(pid, 0)
      return true
    } catch {
      return false
    }
  }
  assert(alive(identity.nativePid) && alive(identity.anchorPid) && alive(identity.supervisorPid))
  const initialOutput = context.terminals.snapshot(terminalId).output
  assert(initialOutput.length > 0)
  await clickButton(reviewLabel)
  await waitFor(
    'active inbox session',
    `window.smoke542?.state?.().active?.kind === 'session' && window.smoke542?.state?.().active?.id === ${JSON.stringify(sessionId)}`,
  )
  await waitFor(
    'visible xterm',
    `document.querySelector('.xterm textarea') && document.querySelector('.xterm textarea').offsetWidth > 0`,
  )
  await waitFor(
    'focused terminal input',
    `(() => { const input = document.activeElement; const surface = document.querySelector('[data-session="${sessionId}"]:not([hidden])'); return !!surface && input?.classList.contains('xterm-helper-textarea') && surface.contains(input) && input.getBoundingClientRect().width > 0 })()`,
  )
  const openedState = await win.webContents.executeJavaScript('window.smoke542.state()')
  assert.deepEqual(openedState.active, { kind: 'session', id: sessionId })
  assert.equal(openedState.activeSurface, `session:${sessionId}`)
  assert.equal(openedState.viewTerminals[sessionId], terminalId)
  assert.equal(
    openedState.tabs.filter(
      (tab: { kind: string; id: string }) =>
        tab.kind === 'session' && tab.id === `session:${sessionId}`,
    ).length,
    1,
  )
  const launchCount = () => {
    const count = context!.providerLaunches
    return typeof count === 'function' ? count() : count.length
  }
  assert.equal(launchCount(), 1)
  mark('inbox-opened-native-provider-in-real-xterm')
  const geometry = await buttonBounds('Native agent review')
  await nativeInbox.raise({
    title: 'Unavailable agent session',
    line: 'Unavailable target',
    session: 'pffffffffffff',
  })
  await waitFor('second inbox row', `document.body.innerText.includes('Unavailable agent session')`)
  const requestCount = context.snapshot().requestCount
  const terminalInputsBefore = context.terminals.snapshot(terminalId).inputs.length
  await win.webContents.executeJavaScript(
    `window.smoke542.closeSession(${JSON.stringify(sessionId)})`,
  )
  await waitFor(
    'closed session surface',
    `!document.querySelector('[data-session="${sessionId}"]:not([hidden])')`,
  )
  await clickButton(reviewLabel)
  await waitFor(
    'reopened native terminal',
    `window.smoke542?.state?.().active?.kind === 'session' && window.smoke542?.state?.().active?.id === ${JSON.stringify(sessionId)}`,
  )
  await waitFor(
    'reopened terminal input focus',
    `(() => { const input = document.activeElement; const surface = document.querySelector('[data-session="${sessionId}"]:not([hidden])'); return !!surface && input?.classList.contains('xterm-helper-textarea') && surface.contains(input) && input.getBoundingClientRect().width > 0 })()`,
  )
  const reopenedState = await win.webContents.executeJavaScript('window.smoke542.state()')
  assert.deepEqual(reopenedState.active, { kind: 'session', id: sessionId })
  assert.equal(reopenedState.activeSurface, `session:${sessionId}`)
  assert.equal(reopenedState.viewTerminals[sessionId], terminalId)
  assert.equal(
    reopenedState.tabs.filter(
      (tab: { kind: string; id: string }) =>
        tab.kind === 'session' && tab.id === `session:${sessionId}`,
    ).length,
    1,
  )
  await Promise.all([...inputWrites])
  const baselineRows = await win.webContents.executeJavaScript(`(() => {
    const surface = document.querySelector('[data-session="${sessionId}"] [data-session-terminal="${terminalId}"]');
    const rows = surface?.querySelector('.xterm-rows');
    const rect = rows?.getBoundingClientRect();
    return rows && rect && rect.width > 0 && rect.height > 0
      ? { text: rows.innerText, focused: surface.contains(document.activeElement) }
      : null;
  })()`)
  assert(
    baselineRows && baselineRows.focused && baselineRows.text.trim(),
    'Visible focused terminal rows missing before input',
  )
  const outputBefore = context.terminals.snapshot(terminalId).output.length
  ensureRunning()
  await win.webContents.debugger.sendCommand('Input.dispatchKeyEvent', {
    type: 'char',
    text: 'x',
    unmodifiedText: 'x',
  })
  ensureRunning()
  const inputDeadline = Date.now() + 5000
  while (
    Date.now() < inputDeadline &&
    !context.terminals
      .snapshot(terminalId)
      .inputs.slice(terminalInputsBefore)
      .join('')
      .includes('x')
  ) {
    ensureRunning()
    await pause(50)
  }
  ensureRunning()
  assert(
    context.terminals
      .snapshot(terminalId)
      .inputs.slice(terminalInputsBefore)
      .join('')
      .includes('x'),
  )
  ensureRunning()
  const outputDeadline = Date.now() + 5000
  while (
    Date.now() < outputDeadline &&
    !context.terminals.snapshot(terminalId).output.slice(outputBefore).includes('x')
  ) {
    ensureRunning()
    await pause(50)
  }
  ensureRunning()
  const nativeOutputAfter = context.terminals.snapshot(terminalId).output
  assert(nativeOutputAfter.length > outputBefore)
  assert(nativeOutputAfter.slice(outputBefore).includes('x'))
  const renderedDeadline = Date.now() + 5000
  let renderedObservation: { text: string; row: string } | null = null
  while (Date.now() < renderedDeadline && !renderedObservation) {
    ensureRunning()
    renderedObservation = await win.webContents.executeJavaScript(`(() => {
      const surface = document.querySelector('[data-session="${sessionId}"] [data-session-terminal="${terminalId}"]');
      const rows = surface?.querySelector('.xterm-rows');
      const rect = rows?.getBoundingClientRect();
      if (!rows || !rect || rect.width <= 0 || rect.height <= 0 || !surface.contains(document.activeElement)) return null;
      const text = rows.innerText;
      const after = text.split('\\n');
      const before = ${JSON.stringify(baselineRows.text)}.split('\\n');
      const row = after.find((line, index) => line !== before[index] && /(^|\\s)x\\s*$/.test(line));
      return row ? { text, row } : null;
    })()`)
    if (!renderedObservation) await pause(50)
  }
  ensureRunning()
  assert(
    renderedObservation,
    'Native x acknowledgement did not appear in visible production xterm rows',
  )
  await win.webContents.executeJavaScript(
    'new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))',
  )
  const terminalBounds = await win.webContents.executeJavaScript(`(() => {
    const element = document.querySelector('[data-session="${sessionId}"] [data-session-terminal="${terminalId}"] .xterm-screen');
    if (!element) return null;
    const rect = element.getBoundingClientRect();
    return { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
  })()`)
  assert(
    terminalBounds && terminalBounds.width > 0 && terminalBounds.height > 0,
    'Visible xterm screen bounds missing',
  )
  const painted = await win.webContents.capturePage({
    x: Math.floor(terminalBounds.x),
    y: Math.floor(terminalBounds.y),
    width: Math.ceil(terminalBounds.width),
    height: Math.ceil(terminalBounds.height),
  })
  assert(!painted.isEmpty(), 'Production xterm screen paint was empty')
  assert.deepEqual(inputFailures, [])
  assert.equal(context.snapshot().requestCount, requestCount)
  assert.equal(launchCount(), 1)
  const afterIdentity = JSON.parse(await readFile(statePath, 'utf8')) as typeof identity
  assert.deepEqual(
    [afterIdentity.nativePid, afterIdentity.anchorPid, afterIdentity.supervisorPid],
    [identity.nativePid, identity.anchorPid, identity.supervisorPid],
  )
  assert.equal(context.sessions.sessions()[0]?.conversationId, conversationId)
  if (sessionFile)
    assert.deepEqual(
      JSON.parse((await readFile(sessionFile, 'utf8')).split('\n')[0]!),
      nativeSessionHeader,
    )
  mark('canonical-terminal-reopened-and-native-input-rendered-and-painted')
  await clickButton('Unavailable agent session')
  await waitFor(
    'unavailable-session toast',
    `document.body.innerText.toLowerCase().includes('could not open agent session')`,
  )
  assert.equal(launchCount(), 1)
  assert.equal(context.sessions.sessions()[0]?.id, sessionId)
  assert(alive(identity.nativePid) && alive(identity.anchorPid) && alive(identity.supervisorPid))
  mark('unavailable-session-refused-with-live-native-session')
  if ('background' in context) {
    const launched = await context.background.launch({
      name: 'Native RPC fixture',
      prompt: 'Reply with synthetic acknowledgement.',
      model: 'openai/fixture-model',
      noTools: true,
      keep: true,
    })
    assert(launched.ok, 'Native managed Pi RPC launch failed')
    const rpcUntil = Date.now() + 12000
    while (Date.now() < rpcUntil && context.model.requests.length < 2) {
      ensureRunning()
      await pause(50)
    }
    assert(context.model.requests.length >= 2, 'Managed Pi RPC did not reach contained model')
    const rpcId = context.background.sessions()[0]?.id
    assert(rpcId, 'Production managed Pi session identity missing')
    await nativeInbox.raise({
      title: 'Native Pi background review',
      line: 'Managed RPC has no terminal',
      session: rpcId,
    })
    await waitFor(
      'rendered managed RPC notice',
      `document.body.innerText.includes('Native Pi background review')`,
    )
    await clickButton('Native Pi background review')
    await waitFor(
      'readable terminal-less refusal',
      `document.body.innerText.includes('Pi background sessions have no TUI to attach to.')`,
    )
    assert.equal(launchCount(), 1)
    assert.equal(context.sessions.sessions()[0]?.id, sessionId)
    mark('real-managed-pi-rpc-refused-without-replacement-terminal')
  }
  result = {
    ...result,
    ok: true,
    electron: process.versions.electron,
    chromium: process.versions.chrome,
    platform: process.platform,
    arch: process.arch,
    identity: {
      remote,
      sessionId,
      terminalId,
      conversationId,
      ...(nativeSessionHeader ? { nativeSessionHeader } : {}),
      providerLaunches: launchCount(),
      processOwners: processes,
      nativePid: identity.nativePid,
      anchorPid: identity.anchorPid,
      supervisorPid: identity.supervisorPid,
      nativeExit: identity.nativeExit ?? null,
      processIdentityBefore: {
        nativePid: identity.nativePid,
        anchorPid: identity.anchorPid,
        supervisorPid: identity.supervisorPid,
      },
      processIdentityAfter: {
        nativePid: afterIdentity.nativePid,
        anchorPid: afterIdentity.anchorPid,
        supervisorPid: afterIdentity.supervisorPid,
      },
      geometry: { width: 1400, height: 900, inboxRow: geometry },
      osBanner: false,
      nativeOutputBeforeBytes: outputBefore,
      nativeOutputAfterBytes: nativeOutputAfter.length,
      typedInputAcknowledged: true,
      renderBackend: 'production-dom-fallback-webgl-disabled',
      renderedInputRow: renderedObservation.row,
      renderedDomText: renderedObservation.text,
      paintCompleted: !painted.isEmpty(),
    },
    checks,
  }
}

let stopping = false
const stop = () => {
  if (stopping) return
  stopping = true
  stopRequested = true
  leaseActive = false
  void cleanup().catch(() => {})
}
process.on('SIGTERM', stop)
process.on('SIGINT', stop)
const shutdownPoll = setInterval(() => {
  void readFile(join(root, 'shutdown.request'), 'utf8')
    .then((text) => {
      const request = JSON.parse(text) as { nonce?: string }
      if (request.nonce === nonce) stop()
    })
    .catch(() => {})
}, 100)
shutdownPoll.unref()
// Closing the fixture's last window must not interrupt asynchronous receipts.
app.on('window-all-closed', () => {})
app.on('before-quit', (event) => {
  event.preventDefault()
  stop()
})

runWork = run()
void runWork
  .catch((error: unknown) => {
    result = {
      ...result,
      ok: false,
      error: String(error).slice(0, 1000),
      context: context?.snapshot(),
    }
    void writeFile(join(evidence, 'failure.txt'), String(error).slice(0, 1000)).catch(() => {})
  })
  .finally(async () => {
    clearInterval(shutdownPoll)
    const settled = await cleanup().catch(() => false)
    result = {
      ...result,
      owners,
      ok: Boolean(result.ok && settled && !stopRequested && inputFailures.length === 0),
      ...(inputFailures.length ? { inputFailures } : {}),
    }
    try {
      await persist('result.json', result)
    } catch {
      result.ok = false
    }
    app.exit(result.ok === true ? 0 : 1)
  })
