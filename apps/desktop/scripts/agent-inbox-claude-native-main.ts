import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { app, BrowserWindow, ipcMain, session } from 'electron'
import { emptyVaultSnapshot, VAULT_SETTING_DEFAULTS } from '@holi/shared'
import { createBridgeServer } from '../src/main/bridge/server'
import { createClaudeTuiContext } from '../src/plugins/agent/test/fixtures/claude-tui-context'
import { agentCapabilities } from '../src/plugins/agent/main/host/capabilities'
import { createInbox } from '../src/plugins/agent/main/inbox/inbox'
import { parseInbox } from '../src/plugins/agent/main/inbox/rules'
import { sessionKey } from '../src/renderer/src/state/tab-descriptor'
import { sessionTerminalTextExpression } from './native-smoke-session-surface.mjs'

const root = process.env.HOLI_542_ROOT!
const evidence = process.env.HOLI_542_EVIDENCE!
const nonce = process.env.HOLI_928_NONCE!
const remote = 'fixture/942-inbox'
const checks: string[] = []
const owners: Array<{ directory: string | null; removed: boolean; nativeDrained: boolean }> = []
const bridge = createBridgeServer()
let context: Awaited<ReturnType<typeof createClaudeTuiContext>> | undefined
let win: BrowserWindow | undefined
let stopped = false
const runAbort = new AbortController()
let runWork: Promise<void> | undefined
let cleanupWork: Promise<boolean> | undefined
let result: Record<string, unknown> = {
  ok: false,
  issue: 942,
  provider: 'claude',
  nonce,
  checks,
  fixtureScope: 'consumed542frame,nativeClaudeInbox,notOSbanner/fullapp',
}
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
const lease = () => !stopped && !cleanupWork && Boolean(win && !win.isDestroyed())
const persist = async (name: string, value: unknown) => {
  const text = JSON.stringify(value, null, 2)
  await Promise.all([writeFile(join(root, name), text), writeFile(join(evidence, name), text)])
}
const ensureRunning = () => assert(!stopped, 'Native fixture cancelled')
async function cleanup() {
  return (cleanupWork ??= (async () => {
    await runWork?.catch(() => {})
    const failures: string[] = []
    for (const work of [
      async () => {
        await context?.close()
      },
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
      !failures.length && owners.every((owner) => owner.nativeDrained && owner.removed)
    await persist('native-cleanup.json', {
      nonce,
      root,
      settled,
      runSettled: runWork !== undefined,
      contextCreated: context !== undefined,
      owners,
      processesDrained: settled,
      contextsRemoved: owners.every((owner) => owner.removed),
      bridgeClosed: bridge.port() === null,
      processes: context?.snapshot().native ?? [],
      failures,
    })
    return settled
  })())
}
async function run() {
  assert(
    root && evidence && nonce && process.env.HOLI_928_BIN,
    'Native Claude fixture admission missing',
  )
  app.setName('Holi native Claude Inbox fixture')
  app.setPath('userData', join(root, 'user-data'))
  app.setPath('appData', join(root, 'app-data'))
  app.setPath('sessionData', join(root, 'session-data'))
  process.env.HOLI_VAULT_ROOT = join(root, 'vaults')
  await app.whenReady()
  session.defaultSession.webRequest.onBeforeRequest((details, callback) =>
    callback(/^(file|data|devtools):/.test(details.url) ? {} : { cancel: true }),
  )
  await bridge.start()
  const send = (name: string, payload: unknown) => {
    if (win && !win.isDestroyed()) win.webContents.send('smoke-event', { remote, name, payload })
  }
  context = await createClaudeTuiContext({
    root,
    signal: runAbort.signal,
    bin: process.env.HOLI_928_BIN!,
    bridge,
    remote,
    nodeBin: process.env.HOLI_INBOX_NATIVE_NODE!,
    onOwned: (owner) => owners.push(owner),
    emit: (_remote, name, payload, guard) => {
      if (!guard || guard()) send(name, payload)
    },
  })
  const ctx = context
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
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-navigate', (event) => event.preventDefault())
  const capabilities = agentCapabilities({
    sessions: ctx.sessions,
    own: ctx.ptySessions,
    terminals: ctx.terminals,
    liveRemote: () => (lease() ? remote : null),
    presentationLease: () => lease,
    providers: () => [ctx.provider],
    defaultProvider: async () => 'claude',
    commitNow: async () => {},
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
  })
  let inboxState = parseInbox({ entries: [], seen: null })
  let inboxWrites = Promise.resolve()
  const inbox = createInbox({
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
        })
        inboxWrites = work.catch(() => {})
        await work
        return updated
      },
    },
    notify: () => false,
    changed: (payload) => send('inbox', payload),
  })
  ipcMain.handle('542-smoke', async (event, action: string, payload: unknown) => {
    assert.equal(event.sender, win!.webContents)
    assert.equal(event.senderFrame, win!.webContents.mainFrame)
    if (action === 'vaults') return [{ remote, name: remote, path: ctx.vault }]
    assert.equal(action, 'trpc')
    const op = payload as {
      path: string
      input: { remote: string; name?: string; paramsJson?: string }
    }
    assert.equal(op.input.remote, remote)
    if (op.path === 'vaults.open') return emptyVaultSnapshot()
    if (op.path === 'settings.read') return { ...VAULT_SETTING_DEFAULTS, warnings: [] }
    if (op.path === 'cap.names') return []
    assert.equal(op.path, 'cap.run')
    const params = JSON.parse(op.input.paramsJson ?? '{}')
    const name = op.input.name!
    if (name === 'agent.inbox') return inbox.view()
    if (name === 'agent.inboxSeen') return inbox.seen()
    if (name === 'agent.inboxDismiss') return inbox.dismiss(String(params.id))
    if (name === 'agent.sessions')
      return [...ctx.sessions.sessions(), ...ctx.ptySessions.sessions()]
    if (name === 'agent.terminals') return ctx.terminals.list()
    if (name === 'agent.history' || name === 'agent.turns') return []
    const capability = (
      capabilities as Record<
        string,
        { params(raw: unknown): unknown; run(ctx: unknown, params: unknown): unknown }
      >
    )[name]
    assert(capability, 'Unsupported fixture capability: ' + name)
    return capability.run({ remote, root: ctx.vault }, capability.params(params))
  })
  ipcMain.on('928-plugin-event', (event, raw: unknown) => {
    try {
      assert.equal(event.sender, win!.webContents)
      assert.equal(event.senderFrame, win!.webContents.mainFrame)
      if (!lease()) return
      const message = raw as {
        plugin: string
        remote: string
        name: string
        payload: { id: string; data?: string; cols?: number; rows?: number }
      }
      assert.equal(message.plugin, 'agent')
      assert.equal(message.remote, remote)
      assert(ctx.terminals.list().some((terminal) => terminal.id === message.payload.id))
      const { id } = message.payload
      if (message.name === 'pty-write') {
        assert.equal(typeof message.payload.data, 'string')
        ctx.terminals.write(id, message.payload.data!, lease)
      } else if (message.name === 'pty-resize') {
        const { cols, rows } = message.payload
        assert(
          Number.isInteger(cols) &&
            Number.isInteger(rows) &&
            cols! > 0 &&
            rows! > 0 &&
            cols! <= 1000 &&
            rows! <= 1000,
        )
        ctx.terminals.resize(id, cols!, rows!, lease)
      } else if (message.name === 'pty-appearance')
        ctx.terminals.setAppearance(id, message.payload, lease)
      else throw new Error('Unsupported terminal event')
    } catch (error) {
      stopped = true
      result.inputFailure = String(error)
    }
  })
  await win.loadFile(join(root, 'renderer.html'))
  win.webContents.debugger.attach('1.3')
  const evaluate = (expression: string) => win!.webContents.executeJavaScript(expression)
  const wait = async (
    description: string,
    predicate: () => boolean | Promise<boolean>,
    timeout = 15_000,
  ) => {
    const deadline = Date.now() + timeout
    while (!(await predicate())) {
      ensureRunning()
      if (Date.now() >= deadline) throw new Error('Native Claude deadline: ' + description)
      await pause(50)
    }
    ensureRunning()
  }
  const point = async (expression: string) => {
    const bounds = await evaluate(
      '(() => {const e=' +
        expression +
        ';if(!e)return null;const r=e.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2,width:r.width,height:r.height}})()',
    )
    assert(bounds?.width > 0 && bounds?.height > 0, 'Pointer target is not visible')
    return bounds
  }
  const click = async (expression: string) => {
    const { x, y } = await point(expression)
    for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) {
      await win!.webContents.debugger.sendCommand('Input.dispatchMouseEvent', {
        type,
        x,
        y,
        ...(type === 'mouseMoved' ? {} : { button: 'left', clickCount: 1 }),
      })
    }
  }
  const row = (title: string) =>
    '[...document.querySelectorAll("button")].find(e=>e.innerText.includes(' +
    JSON.stringify(title) +
    '))'
  const selectedSurface = (id: string) =>
    'document.querySelector(' + JSON.stringify('[data-session="' + id + '"]:not([hidden])') + ')'
  const focused = (id: string) =>
    '(() => {const s=' +
    selectedSurface(id) +
    ';return !!s&&s.contains(document.activeElement)&&document.activeElement.classList.contains("xterm-helper-textarea")})()'
  const assertCanonical = async (id: string) => {
    await wait('visible canonical session and input focus', () => evaluate(focused(id)))
    assert.equal(
      await evaluate('document.querySelectorAll("[role=tab][aria-selected=true]").length'),
      1,
    )
    const canonical = sessionKey({ owner: 'agent', id: 'session:' + id })
    assert.equal(
      await evaluate(
        'document.querySelector("[role=tab][aria-selected=true]")?.closest("[data-entry-id]")?.getAttribute("data-entry-id")',
      ),
      canonical,
    )
    assert.equal(
      await evaluate(
        'document.querySelectorAll(' +
          JSON.stringify('[data-entry-id="' + canonical + '"]') +
          ').length',
      ),
      1,
    )
    assert.equal(
      await evaluate(
        '[...document.querySelectorAll("[data-session]:not([hidden])")].filter(e=>e.getAttribute("data-session")===' +
          JSON.stringify(id) +
          ').length',
      ),
      1,
    )
  }
  const newAgentCount = () =>
    ctx.snapshot().commands.filter((command) => command.args.includes('--bg')).length
  const signin = await ctx.ptySessions.start('claude', { login: true, cols: 120, rows: 40 }, lease)
  assert(signin.ok, 'Native sign-in PTY did not start')
  await inbox.raise({
    title: 'Claude sign-in session',
    line: 'Owned native sign-in PTY',
    session: signin.sessionId,
  })
  await wait('sign-in inbox row', () =>
    evaluate('document.body.innerText.includes("Claude sign-in session")'),
  )
  await click(row('Claude sign-in session'))
  await assertCanonical(signin.sessionId)
  // Native prompts stay in the visible terminal. This runner never answers consent.
  await wait(
    'native sign-in SessionStart identity (attend any native consent in the visible terminal)',
    () =>
      ctx.identities.some(
        (identity) =>
          identity.holiSession === signin.sessionId && identity.event === 'SessionStart',
      ),
    30_000,
  )
  const signinOwner = await ctx.terminalIdentity(signin.sessionId)
  const signinIdentity = ctx.identities.find(
    (identity) => identity.holiSession === signin.sessionId && identity.event === 'SessionStart',
  )!
  assert.equal(
    signinIdentity.pid,
    signinOwner.nativePid,
    'Native SessionStart must identify the actual production-owned PTY process',
  )
  checks.push('native-claude-signin-identity')
  const started = await ctx.sessions.start(
    {
      name: 'Native Claude Inbox',
      prompt: 'Reply with a synthetic acknowledgement.',
      cols: 120,
      rows: 40,
    },
    lease,
  )
  assert(started.ok, 'Native supervised background session did not start')
  const control = await ctx.sessions.launch({
    name: 'Native Claude control',
    prompt: 'Reply with another synthetic acknowledgement.',
  })
  assert(control.ok, 'Native negative control did not start')
  await ctx.sessions.refresh()
  const nativeRow = (await ctx.listing()).find((entry) => entry.id === started.sessionId)
  assert(nativeRow?.pid && nativeRow.sessionId, 'Native listing has no exact background ownership')
  const nativeWorker = {
    pid: nativeRow.pid,
    job: nativeRow.id,
    conversationId: nativeRow.sessionId,
  }
  await wait('native background SessionStart corroboration', () =>
    ctx.identities.some(
      (identity) =>
        identity.event === 'SessionStart' &&
        identity.job === nativeRow.id &&
        identity.sessionId === nativeRow.sessionId &&
        identity.pid === nativeRow.pid,
    ),
  )
  checks.push('native-claude-background-identity')
  await inbox.raise({
    title: 'Claude background review',
    line: 'Native supervised session needs review',
    session: started.sessionId,
  })
  assert.equal(
    await inbox.raise({
      title: 'Claude background review',
      line: 'Native supervised session needs review',
      session: started.sessionId,
    }),
    'repeat',
  )
  await wait('background Inbox row', () =>
    evaluate('document.body.innerText.includes("Claude background review")'),
  )
  await click(row('Claude background review'))
  await assertCanonical(started.sessionId)
  checks.push('native-claude-inbox-pointer-route')
  const countBefore = newAgentCount()
  assert.equal(countBefore, 2)
  // Close the rendered production tab control, not a fixture state mutator.
  await click(
    'document.querySelector("[role=tab][aria-selected=true]").closest("[data-entry-id]").querySelector(' +
      JSON.stringify('button[aria-label^="Close"]') +
      ')',
  )
  await wait('view closed', async () => !(await evaluate(focused(started.sessionId))))
  await click(row('Claude background review'))
  await assertCanonical(started.sessionId)
  const reopened = (await ctx.listing()).find((entry) => entry.id === started.sessionId)
  assert.deepEqual(
    [reopened?.id, reopened?.sessionId, reopened?.pid],
    [nativeRow.id, nativeRow.sessionId, nativeRow.pid],
  )
  assert.equal(newAgentCount(), countBefore)
  assert.equal(ctx.ptySessions.terminalOf(signin.sessionId), signin.terminalId)
  checks.push('native-claude-live-reopen')
  // A complete benign turn is submitted only after native SessionStart and visible composer.
  const marker = 'HOLI_942_OWNED_INPUT'
  const promptCount = ctx.identities.filter(
    (identity) => identity.event === 'UserPromptSubmit',
  ).length
  await win.webContents.debugger.sendCommand('Input.dispatchKeyEvent', {
    type: 'char',
    text: marker,
    unmodifiedText: marker,
  })
  await wait('native marker visibly painted', () =>
    evaluate(
      sessionTerminalTextExpression(nativeRow.id) + '?.includes(' + JSON.stringify(marker) + ')',
    ),
  )
  await win.webContents.debugger.sendCommand('Input.dispatchKeyEvent', {
    type: 'keyDown',
    key: 'Enter',
    code: 'Enter',
    windowsVirtualKeyCode: 13,
  })
  await win.webContents.debugger.sendCommand('Input.dispatchKeyEvent', {
    type: 'keyUp',
    key: 'Enter',
    code: 'Enter',
    windowsVirtualKeyCode: 13,
  })
  await wait('selected native conversation received input', () =>
    ctx.identities
      .slice(promptCount)
      .some(
        (identity) =>
          identity.event === 'UserPromptSubmit' &&
          identity.prompt === marker &&
          identity.sessionId === nativeRow.sessionId &&
          identity.job === nativeRow.id,
      ),
  )
  assert(
    !ctx.identities.some(
      (identity) => identity.prompt === marker && identity.sessionId !== nativeRow.sessionId,
    ),
  )
  await wait('actual contained model received marker', () =>
    ctx.model.requests.some((request) => JSON.stringify(request.body).includes(marker)),
  )
  checks.push('native-claude-input-owner')
  await inbox.raise({
    title: 'Unavailable Claude session',
    line: 'Real missing native target',
    session: 'ffffffff',
  })
  await wait('unavailable Inbox row', () =>
    evaluate('document.body.innerText.includes("Unavailable Claude session")'),
  )
  await click(row('Unavailable Claude session'))
  await wait('native missing target refusal', () =>
    evaluate('document.body.innerText.toLowerCase().includes("could not open agent session")'),
  )
  assert.equal(newAgentCount(), countBefore)
  const missing = await ctx.cli.respawn(ctx.target, 'ffffffff')
  assert(!missing.ok, 'Native missing target unexpectedly resumed')
  checks.push('native-claude-unavailable-refused')
  assert((await ctx.ptySessions.stop(signin.sessionId)).ok)
  assert(!ctx.ptySessions.has(signin.sessionId))
  const ended = await ctx.ptySessions.reopen(signin.sessionId, {}, lease)
  assert(!ended.ok, 'Ended native sign-in was silently recreated')
  assert.equal(newAgentCount(), countBefore)
  checks.push('native-claude-ended-signin-refused')
  assert((await ctx.sessions.stop(started.sessionId)).ok)
  const stoppedRow = (await ctx.listing()).find((entry) => entry.id === started.sessionId)
  assert(stoppedRow && !stoppedRow.pid, 'Native stopped session still has a worker')
  assert((await ctx.sessions.respawn(started.sessionId, lease)).ok)
  await ctx.sessions.refresh()
  const resumed = (await ctx.listing()).find((entry) => entry.id === started.sessionId)
  assert.equal(resumed?.sessionId, nativeRow.sessionId)
  assert(
    resumed?.pid && resumed.pid !== nativeRow.pid,
    'Native respawn did not create its legitimate replacement worker',
  )
  checks.push('native-claude-background-respawn')
  const painted = await win.webContents.capturePage()
  assert(!painted.isEmpty())
  await writeFile(join(evidence, 'native-claude-inbox.png'), painted.toPNG())
  result = {
    ...result,
    ok: true,
    electron: process.versions.electron,
    chromium: process.versions.chrome,
    identity: {
      remote,
      sessionId: started.sessionId,
      terminalId: started.terminalId,
      conversationId: nativeRow.sessionId,
      providerLaunches:
        newAgentCount() +
        ctx.snapshot().terminalOwners.filter((owner) => owner.sessionId?.startsWith('p')).length,
      processOwners: ctx.snapshot().workers,
      nativeConversation: true,
      nativeJob: nativeRow.id,
      nativeWorker,
      signin: signinIdentity,
      resumed,
    },
    checks,
    context: ctx.snapshot(),
    osBanner: false,
  }
}
let stopping = false
const stop = () => {
  if (stopping) return
  stopping = true
  stopped = true
  runAbort.abort(new Error('Native fixture interrupted'))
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
  .catch(async (error: unknown) => {
    const terminalReplay: Array<{ id: string; output: string }> = []
    if (context && lease()) {
      for (const terminal of context.terminals.list()) {
        const output = await context.terminals.attach(terminal.id, lease).catch(() => '')
        terminalReplay.push({ id: terminal.id, output: output.slice(-32768) })
      }
    }
    if (win && !win.isDestroyed()) {
      try {
        result.failureScreen = await win.webContents.executeJavaScript(
          'document.body.innerText.slice(-32768)',
        )
        const capture = await win.webContents.capturePage()
        if (!capture.isEmpty())
          await writeFile(join(evidence, 'native-claude-failure.png'), capture.toPNG())
      } catch (captureError) {
        result.captureError = String(captureError)
      }
    }
    result = {
      ...result,
      ok: false,
      error: String(error).slice(0, 1000),
      terminalReplay,
      context: context?.snapshot(),
    }
  })
  .finally(async () => {
    clearInterval(shutdownPoll)
    const settled = await cleanup().catch(() => false)
    result = { ...result, owners, ok: result.ok === true && settled && !stopped }
    try {
      await persist('result.json', result)
    } catch {
      result.ok = false
    }
    app.exit(result.ok === true ? 0 : 1)
  })
