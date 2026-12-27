import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import {
  copyFile,
  lstat,
  mkdir,
  readFile,
  readdir,
  readlink,
  realpath,
  rename,
  rm,
  writeFile,
} from 'node:fs/promises'
import { join } from 'node:path'
import { encodeScreencast } from './native-smoke-recording.mjs'
import { createMdxSmokeUi } from './mdx-native-smoke-ui.mjs'
import { listNativeProcesses, listPtySession } from './production-native-processes.mjs'
import { closeToasts } from './production-toasts.mjs'

const waitMs = 30_000
const maxImageBytes = 4 * 1024 * 1024
const normalize = (text) => text.replace(/\s+/gu, ' ').trim()

export function pointerTarget(query, point) {
  const matches = [...document.querySelectorAll(query.selector)].filter((element) => {
    if (!element.checkVisibility({ visibilityProperty: true }) || element.matches(':disabled'))
      return false
    if (query.text && element.innerText.trim() !== query.text) return false
    if (
      query.title &&
      ![...element.querySelectorAll('span')].some(
        (span) => span.children.length === 0 && span.textContent === query.title,
      )
    )
      return false
    return true
  })
  if (matches.length !== 1) return null
  const [target] = matches
  const rect = target.getBoundingClientRect()
  const { x, y } = point ?? { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 }
  return target.contains(document.elementFromPoint(x, y)) ? { x, y } : null
}

async function waitUntil(ui, label, observe, deadline = performance.now() + waitMs) {
  for (;;) {
    const value = await ui.untilDeadline(observe, deadline, label)
    if (value) return value
    await ui.untilDeadline(() => ui.delay(100, deadline), deadline, label)
  }
}

export function observeAgent(remote) {
  const seen = {
    sessions: [],
    terminals: [],
    exits: [],
    output: [],
    tail: '',
    sequence: 0,
    bytes: 0,
    overflow: false,
  }
  const remember = (values, id) => {
    if (typeof id !== 'string' || values.includes(id)) return
    if (values.length < 32) values.push(id)
    else seen.overflow = true
  }
  const unsubscribe = window.holi.plugin.on('agent', (event) => {
    if (event.remote !== remote) return
    const { name, payload } = event
    if (name === 'sessions' || name === 'terminals') {
      for (const row of payload) remember(seen[name], row.id)
    } else if (name === 'pty-exit') remember(seen.exits, payload.id)
    else if (name === 'pty-data' && typeof payload.data === 'string') {
      const bytes = payload.data.length
      seen.tail = (seen.tail + payload.data).slice(-65536)
      seen.output.push({
        id: payload.id,
        sequence: ++seen.sequence,
        bytes,
        marker: payload.data.includes('›'),
      })
      seen.bytes += bytes
      if (seen.output.length > 512) seen.output.shift()
    }
  })
  window.__productionInboxObservation = { seen, unsubscribe }
}

export async function scopedLauncher(profile, remote, port) {
  const dir = join(
    await realpath(profile),
    'vault-cli',
    ...remote.split('/').map((part) => Buffer.from(part).toString('hex')),
  )
  const entry = join(dir, 'bin', 'holi')
  const descriptor = join(dir, 'cli-endpoint.json')
  for (const path of [entry, descriptor]) {
    const info = await lstat(path)
    assert(
      info.isFile() && info.uid === process.getuid() && (await realpath(path)) === path,
      'Production CLI path must be an owned file',
    )
  }
  assert((await lstat(entry)).mode & 0o100, 'Production CLI is not executable')
  assert.equal(
    (await lstat(descriptor)).mode & 0o777,
    0o600,
    'Production CLI descriptor is not private',
  )
  const binding = JSON.parse(await readFile(descriptor, 'utf8'))
  assert(
    binding.host === '127.0.0.1' && binding.port === port && /^[0-9a-f]{32}$/.test(binding.token),
    'Production CLI does not have the expected scoped bridge descriptor',
  )
  return { entry, descriptor, port }
}

export async function runProductionInboxScenario({
  page,
  inspector,
  profile,
  native,
  bridgePort,
  policyExecutable,
  evidence,
  signal,
  root,
  run,
  result,
  onNativeReady,
  desktop,
  completion,
  onBannerVisible,
  bannerTarget = 'live',
  applicationOutput,
}) {
  const ui = createMdxSmokeUi(signal)
  const alpha = profile.vaults.find(({ remote }) => remote.endsWith('/alpha'))
  const beta = profile.vaults.find(({ remote }) => remote.endsWith('/beta'))
  assert(alpha, 'Native scenario requires the alpha vault')
  assert(beta, 'Native scenario requires the beta vault')
  const evaluate = (expression) => page.evaluate(expression)
  const read = (expression, label) =>
    ui.untilDeadline(() => evaluate(expression), performance.now() + waitMs, label)
  const wait = (label, observe) => waitUntil(ui, label, observe)
  const click = async (label, query, beforePress) => {
    const deadline = performance.now() + waitMs
    const probe = (point = null) =>
      evaluate(`(${pointerTarget})(${JSON.stringify(query)},${JSON.stringify(point)})`)
    for (;;) {
      const point = await ui.waitFor(() => probe(), label, { deadline })
      try {
        await ui.clickPointerAt(
          {
            call: (method, params) => {
              if (params.type === 'mousePressed') beforePress?.()
              return page.call(method, params)
            },
          },
          point,
          probe,
          deadline,
        )
        return
      } catch (error) {
        if (error.code !== 'NATIVE_TARGET_MOVED') throw error
      }
    }
  }
  const setting = async (method, input) => {
    const response = await evaluate(
      `window.holi.trpc(${JSON.stringify({
        path: `settings.${method}`,
        type: method === 'read' ? 'query' : 'mutation',
        input,
      })})`,
    )
    if (!response?.ok) throw new Error(`settings.${method}: ${response?.message ?? 'no reply'}`)
    return response.data
  }
  const cap = async (verb, params, remote = alpha.remote) => {
    const response = await evaluate(
      `window.holi.trpc(${JSON.stringify({
        path: 'cap.run',
        type: 'mutation',
        input: {
          remote,
          name: `agent.${verb}`,
          paramsJson: params && JSON.stringify(params),
        },
      })})`,
    )
    if (!response?.ok) throw new Error(`agent.${verb}: ${response?.message ?? 'no reply'}`)
    return response.data
  }
  const openInbox = async () => {
    await click('Inbox sidebar control', {
      selector:
        '[data-agents-sidebar] section[aria-label="Sessions"] button:is([aria-label="Inbox"], [aria-label^="Inbox,"])',
    })
    await wait('production Inbox view', () =>
      evaluate(`!!document.querySelector('[data-agents-main="inbox"]')?.checkVisibility()`),
    )
  }
  const switchVault = async (from, to) => {
    await click(`${from} vault switcher`, {
      selector: 'button[aria-label="Switch vault"]',
      text: from,
    })
    await click(`${to} vault menu item`, {
      selector: '[role="menuitem"]',
      title: to,
    })
    await wait(`${to} vault selected`, () =>
      evaluate(
        `document.hasFocus() && [...document.querySelectorAll('button[aria-label="Switch vault"]')].some(e=>e.checkVisibility() && e.innerText.trim() === ${JSON.stringify(to)})`,
      ),
    )
  }
  const selectedVault = () =>
    evaluate(
      `[...document.querySelectorAll('button[aria-label="Switch vault"]')].find(e=>e.checkVisibility())?.innerText.trim()`,
    )
  const observed = () => evaluate('window.__productionInboxObservation.seen')
  const processes = (binding = true) =>
    native.processBinding
      ? native.processBinding.list({ binding })
      : listNativeProcesses({ executable: native.executable, script: native.script }, { binding })
  const frames = []
  let frameBytes = 0
  const startedAt = performance.now()
  const capture = async (stage) => {
    await ui.settledPaint(page)
    const { data } = await ui.untilDeadline(
      () => page.call('Page.captureScreenshot', { format: 'png', fromSurface: true }),
      performance.now() + waitMs,
      stage,
    )
    assert(
      typeof data === 'string' && data.length <= 4 * Math.ceil(maxImageBytes / 3),
      'Screenshot exceeds limit',
    )
    const image = Buffer.from(data, 'base64')
    assert(image.length > 24 && image.subarray(0, 8).toString('hex') === '89504e470d0a1a0a')
    assert(image.length <= maxImageBytes && frameBytes + image.length <= 24 * 1024 * 1024)
    frameBytes += image.length
    const filename = `${native.provider}-${stage}.png`
    await writeFile(join(evidence, filename), image, { flag: 'wx' })
    const timestamp = (performance.now() - startedAt) / 1000
    frames.push({ image, timestamp })
    result.capture.frames.push({ stage, filename, timestamp })
  }
  let sessionId
  let terminalId
  let nativeIdentity
  let launchRequested = false
  let subscribed = false
  let primaryError
  const findSession = (sessions) =>
    sessions.find((session) => session.provider === native.provider && !session.closed)
  const findTerminal = (terminals) =>
    terminals.find((terminal) => terminal.launchedFor === sessionId)
  const ensureSameNative = async () => {
    if (native.provider === 'claude')
      assert.equal(native.requests.length, 0, 'Claude sign-in prompt must remain unanswered')
    assert.deepEqual(
      await processes(),
      [nativeIdentity],
      'Expected the same sole native executable, PID, start time, and PTY',
    )
    const sessions = await cap('sessions')
    assert.deepEqual(
      sessions.map(({ id }) => id),
      [sessionId],
      'Another production agent session was started',
    )
    const terminals = await cap('terminals')
    assert.deepEqual(
      terminals.map(({ id, launchedFor }) => ({ id, launchedFor })),
      [{ id: terminalId, launchedFor: sessionId }],
    )
    const events = await observed()
    assert(!events.overflow)
    assert.deepEqual(events.sessions, [sessionId], 'Unexpected production session events')
    assert.deepEqual(events.terminals, [terminalId], 'Unexpected production terminal events')
    assert.deepEqual(events.exits, [], 'Production PTY exited before cleanup')
  }
  const observeNativeExit = (id) => {
    const output = applicationOutput?.()
    assert(output, 'Owned production application output is unavailable')
    assert.equal(output.stdout.truncated, false, 'Owned production stdout was truncated')
    const diagnostics = output.stdout.tail
      .split(/\r?\n/u)
      .map((line) => /^\[agent-terminals\] terminal (.+) exited \(code (-?\d+)\)$/u.exec(line))
      .filter((match) => match?.[1] === id)
    assert(diagnostics.length <= 1, 'Ambiguous original terminal exit diagnostics')
    if (diagnostics.length === 0) return null
    return { terminalId: id, exitCode: Number(diagnostics[0][2]), source: 'owned-main-stdout' }
  }
  const stop = async () => {
    const useMainExit =
      bannerTarget === 'ended-codex' ||
      (signal.aborted && result.banner?.clicked === false && native.provider === 'claude')
    const cleanupSignal = AbortSignal.timeout(waitMs)
    const cleanup = createMdxSmokeUi(cleanupSignal)
    const deadline = performance.now() + waitMs
    const bounded = (fn, label) => cleanup.untilDeadline(fn, deadline, label)
    const pending = await waitUntil(
      cleanup,
      'production session and terminal for stop',
      async () => {
        const sessions = await cap('sessions')
        const live = findSession(sessions)
        if (!live) {
          const exited = useMainExit
            ? terminalId && observeNativeExit(terminalId)
            : (await observed()).exits.includes(terminalId)
          return sessionId && terminalId && exited ? { stopped: true } : null
        }
        sessionId = live.id
        result.sessionConversationId = live.conversationId
        const terminal = findTerminal(await cap('terminals'))
        if (!terminal) return null
        if (terminalId !== terminal.id) {
          result.cleanup.confirmed = false
          nativeIdentity = undefined
        }
        terminalId = terminal.id
        result.terminalId = terminal.id
        return { stopped: false }
      },
      deadline,
    )
    if (!pending.stopped) {
      if (!nativeIdentity) {
        try {
          nativeIdentity = native.processBinding
            ? await bounded(
                () =>
                  native.processBinding.bind({
                    ppid: result.application.pid,
                    cwd: alpha.clone,
                    ...(native.provider === 'claude'
                      ? {}
                      : { conversation: result.sessionConversationId }),
                    signal: cleanupSignal,
                  }),
                'native startup identity before stop',
              )
            : (await bounded(processes, 'native process identity before stop')).find(
                (process) => process.HOLI_AGENT_SESSION === sessionId,
              )
        } catch (error) {
          result.cleanup.bindingError = error.message.slice(0, 1000)
        }
      }
      const stopped = await bounded(
        () => cap('stop', { id: sessionId }),
        'production agent.stop drainage',
      )
      assert(stopped?.ok, `Production stop refused: ${stopped?.message ?? 'unknown reason'}`)
    }
    assert(nativeIdentity, 'No native PTY identity was confirmed for drainage')
    const drained = await waitUntil(
      cleanup,
      'production PTY exit, retired session and terminal, and native process drainage',
      async () => {
        const event = useMainExit
          ? observeNativeExit(terminalId)
          : (await observed()).exits.includes(terminalId)
        const sessions = await cap('sessions')
        const terminals = await cap('terminals')
        const native = await processes(false)
        const ptyMembers = await listPtySession(nativeIdentity.sid)
        return event &&
          sessions.length === 0 &&
          terminals.length === 0 &&
          native.length === 0 &&
          ptyMembers.length === 0
          ? {
              ptyExit: terminalId,
              ...(useMainExit ? { nativeExitAck: event } : {}),
              stoppedByCapability: !pending.stopped,
              sessions,
              terminals,
              native,
              ptyMembers,
            }
          : null
      },
      deadline,
    )
    Object.assign(result.cleanup, drained, {
      confirmed: true,
      sessionId,
      terminalId,
      nativeIdentity,
    })
    return drained
  }
  if (completion && completion.provider !== native.provider)
    throw new Error('Resume completion fixture provider does not match the pinned native provider')
  Object.assign(result, {
    provider: native.provider,
    source: native.provenance,
    endpoint: native.endpoint,
    remote: alpha.remote,
    capture: { frames: [], video: null },
    cleanup: { confirmed: false, launchRequested: false },
  })
  const encodeVideo = async () => {
    const filename = `${native.provider}-native.webm`
    await encodeScreencast(frames, {
      root,
      evidence: root,
      filename,
      run: (command, args) =>
        run(
          command,
          [
            '-nostdin',
            '-loglevel',
            'error',
            ...args.slice(0, -1).map((arg) => (arg === '-fps_mode' ? '-vsync' : arg)),
            '-fs',
            String(16 * 1024 * 1024 + 1),
            args.at(-1),
          ],
          {
            cwd: root,
            env: {
              ...profile.env,
              PATH: process.env.PATH ?? profile.env.PATH,
              ...(process.env.LD_LIBRARY_PATH
                ? { LD_LIBRARY_PATH: process.env.LD_LIBRARY_PATH }
                : {}),
            },
            timeoutMs: waitMs,
            ...(signal.aborted ? {} : { signal }),
            label: 'encode native agent frames',
          },
        ),
    })
    const { size } = await lstat(join(root, filename))
    assert(size > 0 && size <= 16 * 1024 * 1024, 'Invalid native WebM size')
    await copyFile(join(root, filename), join(evidence, filename), constants.COPYFILE_EXCL)
    result.capture.video = filename
  }
  try {
    await page.call('Page.enable')
    await page.call('Page.bringToFront')
    await wait('focused production alpha vault', () =>
      evaluate(
        `document.hasFocus() && [...document.querySelectorAll('button[aria-label="Switch vault"]')].some(e=>e.checkVisibility() && e.innerText.trim() === 'alpha')`,
      ),
    )
    const inspect = await inspector.evaluate(
      `({pid:process.pid,versions:process.versions,execPath:process.execPath,appPath:require('electron').app.getAppPath(),userData:require('electron').app.getPath('userData'),url:require('electron').BrowserWindow.getAllWindows()[0]?.webContents.getURL()})`,
    )
    assert.equal(
      inspect.userData,
      await realpath(profile.profile),
      'Production app did not use the owned profile',
    )
    result.application = { ...inspect, terminalRenderer: 'xterm DOM (WebGL disabled)' }

    await openInbox()
    const readyProviders = (remote) =>
      wait('agent providers in ' + remote, async () => {
        try {
          return await cap('providers', undefined, remote)
        } catch (error) {
          if (error.message.includes('no such method: agent.providers')) return false
          throw error
        }
      })
    const providers = await readyProviders(alpha.remote)
    await readyProviders(beta.remote)
    assert.deepEqual(
      providers.filter(({ installed }) => installed).map(({ id }) => id),
      [native.provider],
    )
    assert(
      (native.provider === 'claude'
        ? providers.some(({ id, installed }) => id === 'claude' && installed)
        : providers.some(({ id, installed }) => id === 'claude' && !installed)) &&
        providers.some(({ id, installed }) => id !== native.provider && !installed),
    )
    result.providers = providers.map(({ id, installed }) => ({ id, installed }))
    assert.deepEqual(await cap('sessions'), [], 'Expected an empty production session list')
    assert.deepEqual(await cap('terminals'), [], 'Expected an empty production terminal list')
    assert.deepEqual(await processes(false), [], 'Native agent was running before UI input')
    subscribed = true
    await read(
      `(${observeAgent})(${JSON.stringify(alpha.remote)})`,
      'production agent event observer',
    )
    let session
    if (native.provider === 'claude') {
      launchRequested = true
      result.cleanup.launchRequested = true
      const opened = await cap('open', { login: true })
      assert(opened?.ok, `Claude sign-in session refused: ${opened?.message ?? 'unknown reason'}`)
      assert.equal(typeof opened.terminalId, 'string')
      assert(opened.terminalId.length > 0, 'Claude open returned no terminal ID')
      const terminal = await wait('Claude sign-in terminal', async () =>
        (await cap('terminals')).find(({ id }) => id === opened.terminalId),
      )
      session = await wait('Claude foreground sign-in session', async () => {
        const sessions = await cap('sessions')
        return sessions.find(
          (row) => row.provider === 'claude' && !row.closed && row.id === terminal.launchedFor,
        )
      })
      assert.equal(terminal.id, opened.terminalId)
      assert.equal(terminal.launchedFor, session.id)
      if ('signIn' in session) assert.equal(session.signIn, true)
    } else {
      await click(
        'default agent session launcher',
        { selector: '[data-agents-main="inbox"] button', text: 'New session' },
        () => {
          launchRequested = true
          result.cleanup.launchRequested = true
        },
      )
      session = await wait(`ordinary ${native.provider} session`, async () =>
        findSession(await cap('sessions')),
      )
    }
    sessionId = session.id
    if (native.provider !== 'claude') assert.match(sessionId, /^p[0-9a-f]{12}$/)
    Object.assign(result, { sessionId, sessionConversationId: session.conversationId })
    const terminal = await wait(`${native.provider} terminal linked by launchedFor`, async () =>
      findTerminal(await cap('terminals')),
    )
    terminalId = terminal.id
    result.terminalId = terminalId
    if (native.provider === 'claude') {
      await click('actual Claude session in Sessions sidebar', {
        selector: `[data-agents-sidebar] section[aria-label="Sessions"] button[data-session-card=${JSON.stringify(`agent:${sessionId}`)}]`,
      })
    }
    const tabKey = `holi:session:agent:session:${sessionId}`
    const tab = `[data-tab-key="${tabKey}"]`
    const pane = `[data-pane="${tabKey}"]`
    const surface = `${pane} [data-session-terminal=${JSON.stringify(terminalId)}]`
    const countTabs = () => evaluate(`document.querySelectorAll(${JSON.stringify(tab)}).length`)
    const focused = () =>
      evaluate(`(() => {
      const e = document.querySelector(${JSON.stringify(surface)});
      return document.hasFocus() && e?.checkVisibility() && e.contains(document.activeElement) && document.activeElement.matches('.xterm-helper-textarea');
    })()`)
    const prompt = async (selection) => {
      if (!(await focused())) return null
      const rows = await evaluate(
        `[...document.querySelectorAll(${JSON.stringify(`${surface} .xterm-rows > div`)})].map(row => row.textContent)`,
      )
      const text = normalize(rows.join(' '))
      if (native.provider === 'claude') {
        const onboarding = /choose the text style|select (?:a )?(?:text style|theme)/iu.test(text)
        const signIn = /select (?:a )?login method|log in to claude|sign in to claude/iu.test(text)
        const nativeHeading = /welcome to claude code/iu.test(text)
        if (!nativeHeading || (!onboarding && !signIn)) return null
        return { kind: onboarding ? 'native-claude-onboarding' : 'native-claude-sign-in', text }
      }
      const pi = native.provider === 'pi'
      if (pi) {
        if (!text.includes('Trust project folder?')) return null
        return { prompt: 'Trust project folder?', selected: selection, text }
      }
      const trust = rows.map(normalize).find((row) => /^(?:› )?1\. Trust and continue$/.test(row))
      const quit = rows.map(normalize).find((row) => /^(?:› )?2\. Quit$/.test(row))
      if (!text.includes('Trust this folder?') || !trust || !quit) return null
      if (
        trust.startsWith('›') !== (selection === 'trust') ||
        quit.startsWith('›') !== (selection === 'quit')
      )
        return null
      return { prompt: 'Trust this folder?', trust, quit, selected: selection }
    }
    const canonical = async (label) => {
      const start = await wait(label, () => prompt(native.provider === 'pi' ? 'cancel' : 'trust'))
      assert.equal(await countTabs(), 1, 'Expected exactly one canonical session tab')
      return start
    }
    const trust = await canonical(
      native.provider === 'claude'
        ? 'visible native Claude sign-in prompt with focused xterm'
        : 'visible native folder-trust prompt with focused xterm',
    )
    if (native.processBinding) {
      nativeIdentity = await ui.untilDeadline(
        () =>
          native.processBinding.bind({
            ppid: inspect.pid,
            cwd: alpha.clone,
            ...(native.provider === 'pi' ? { conversation: session.conversationId } : {}),
            signal,
          }),
        performance.now() + waitMs,
        'native process identity after observable prompt',
      )
      result.nativeIdentity = nativeIdentity
    }
    nativeIdentity ??= await wait('pinned native agent process', async () =>
      (await processes()).find((process) =>
        native.provider === 'pi'
          ? process.conversation === session.conversationId
          : native.provider === 'claude'
            ? process.ppid === inspect.pid && process.cwd === alpha.clone
            : process.HOLI_AGENT_SESSION === sessionId,
      ),
    )
    assert.equal(nativeIdentity.executable, native.executable)
    assert.equal(nativeIdentity.cwd, await realpath(alpha.clone))
    if (native.provider === 'pi') {
      assert.equal(nativeIdentity.PI_CODING_AGENT_DIR, native.config)
      assert.match(session.conversationId, /^[0-9a-f]{8}-[0-9a-f-]{27}$/i)
      assert.equal(nativeIdentity.conversation, session.conversationId)
      const sessionArgument = nativeIdentity.args.indexOf('--session-id')
      assert(sessionArgument >= 0)
      assert.equal(nativeIdentity.args[sessionArgument + 1], session.conversationId)
    } else if (native.provider === 'claude') {
      assert.equal(nativeIdentity.ppid, inspect.pid)
      assert.equal(nativeIdentity.cwd, await realpath(alpha.clone))
      assert.equal(nativeIdentity.CLAUDE_CONFIG_DIR, native.config)
      assert.equal(nativeIdentity.networkNamespace, await readlink('/proc/self/ns/net'))
    } else {
      assert.equal(nativeIdentity.HOLI_AGENT_VAULT_ROOT, alpha.clone)
      assert.equal(nativeIdentity.CODEX_HOME, native.config)
    }
    assert.equal(nativeIdentity.ppid, inspect.pid)
    assert.equal(nativeIdentity.group, nativeIdentity.pid)
    assert.equal(nativeIdentity.sid, nativeIdentity.pid)
    assert(nativeIdentity.tty && /^\/dev\/pts\/\d+$/.test(nativeIdentity.stdin))
    assert.equal(nativeIdentity.networkNamespace, await readlink('/proc/self/ns/net'))
    await wait('public session and terminal events', async () => {
      const events = await observed()
      return events.sessions.includes(sessionId) && events.terminals.includes(terminalId)
    })
    await ensureSameNative()
    Object.assign(result, {
      sessionId,
      sessionConversationId: session.conversationId,
      terminalId,
      nativeIdentity,
      ...(native.provider === 'claude' ? { nativePrompt: trust } : { trust }),
      canonicalTabs: { initial: 1 },
    })
    if (native.provider === 'claude')
      assert.equal(native.requests.length, 0, 'Claude sign-in prompt must remain unanswered')
    await capture(native.provider === 'claude' ? 'claude-sign-in-prompt' : 'trust-prompt')
    await onNativeReady?.({ sessionId, terminalId, nativeIdentity })
    signal.throwIfAborted()

    const launcher = await scopedLauncher(profile.profile, alpha.remote, bridgePort)
    result.cli = launcher
    const title = `Native acceptance ${randomUUID()}`
    const notify = async (name, line, session, includeStatus = false) => {
      let output
      try {
        output = await run(
          policyExecutable,
          [String(bridgePort), launcher.entry, 'agent', 'notify', name, line, '--session', session],
          {
            cwd: alpha.clone,
            env: profile.env,
            signal,
            timeoutMs: 10000,
            label: 'owned vault CLI notice',
          },
        )
      } catch (error) {
        if (!includeStatus || error.exitCode !== 1) throw error
        return { status: error.exitCode, stderr: error.message, text: '' }
      }
      return includeStatus ? { ...output, text: output.stdout.trim() } : output.stdout.trim()
    }
    const notice = async (name, session) => {
      const entry = await wait('notice stored in production Inbox', async () => {
        const { entries } = await cap('inbox')
        const matches = entries.filter((row) => row.title === name)
        return matches.length === 1 && matches[0].session === session ? matches[0] : null
      })
      return { selector: `li[data-inbox-entry=${JSON.stringify(entry.id)}] > button`, title: name }
    }
    if (completion) {
      if (desktop) result.focusedResumeWindow = await desktop.focusApp(inspect.pid, signal)
      const betaBefore = {
        sessions: await cap('sessions', undefined, beta.remote),
        terminals: await cap('terminals', undefined, beta.remote),
        inbox: (await cap('inbox', undefined, beta.remote)).entries,
      }
      const turns = completion.turns
      const tabKey = `holi:session:agent:session:${sessionId}`
      const tab = `[data-tab-key="${tabKey}"]`
      const pane = `[data-pane="${tabKey}"]`
      let surface = `${pane} [data-session-terminal=${JSON.stringify(terminalId)}]`
      const focused = () =>
        evaluate(
          `(() => { const e=document.querySelector(${JSON.stringify(surface)}); return document.hasFocus() && e?.checkVisibility() && e.contains(document.activeElement) && document.activeElement.matches('.xterm-helper-textarea') })()`,
        )
      const rows = () =>
        evaluate(
          `[...document.querySelectorAll(${JSON.stringify(`${surface} .xterm-rows > div`)})].map(row=>row.textContent).join(' ')`,
        )
      const key = async (value, code, number) => {
        for (const type of ['rawKeyDown', 'keyUp'])
          await page.call('Input.dispatchKeyEvent', {
            type,
            key: value,
            code,
            windowsVirtualKeyCode: number,
          })
      }
      const submit = async (prompt, reply, index) => {
        assert(await focused(), 'Native editor lost input focus')
        await page.call('Input.insertText', { text: prompt })
        await wait(`native input echo for turn ${index}`, async () =>
          normalize(await rows()).includes(normalize(prompt)),
        )
        await capture(`completed-turn-${index}-input`)
        await key('Enter', 'Enter', 13)
        await wait(
          `native completion turn ${index}`,
          async () =>
            native.completedCount === index && normalize(await rows()).includes(normalize(reply)),
        )
      }
      const allSessions = async () => cap('sessions')
      const allTerminals = async () => cap('terminals')
      const assertCurrent = async () => {
        const sessions = await allSessions()
        const terminals = await allTerminals()
        assert.equal(sessions.length, 1)
        assert.equal(sessions[0].id, sessionId)
        assert.equal(sessions[0].conversationId, conversationId)
        assert.equal(terminals.length, 1)
        assert.equal(terminals[0].id, terminalId)
        assert.equal(terminals[0].launchedFor, sessionId)
        assert.deepEqual(await processes(), [nativeIdentity])
        if (native.provider === 'codex') {
          assert.equal(nativeIdentity.HOLI_AGENT_SESSION, sessionId)
          assert.equal(nativeIdentity.HOLI_AGENT_VAULT_ROOT, alpha.clone)
          assert.equal(nativeIdentity.CODEX_HOME, native.config)
        }
        assert.equal(nativeIdentity.cwd, await realpath(alpha.clone))
        assert.equal(nativeIdentity.ppid, inspect.pid)
        assert.equal(nativeIdentity.group, nativeIdentity.pid)
        assert.equal(nativeIdentity.sid, nativeIdentity.pid)
        assert(nativeIdentity.startTicks)
        assert.equal(await evaluate(`document.querySelectorAll(${JSON.stringify(tab)}).length`), 1)
        const events = await observed()
        assert(!events.overflow)
        assert.deepEqual(events.sessions, [sessionId])
        assert.deepEqual(
          events.terminals,
          [originalTerminal, terminalId].filter((id, i, all) => all.indexOf(id) === i),
        )
        assert.deepEqual(events.exits, [originalTerminal])
      }
      let conversationId = session.conversationId
      if (native.provider === 'pi') await key('Escape', 'Escape', 27)
      else await key('Enter', 'Enter', 13)
      await wait('native screen after folder trust decision', async () => {
        const text = normalize(await rows())
        return native.provider === 'pi'
          ? text.includes('Use /trust to save a trust decision')
          : text.includes('Hooks need review') || text.includes('Ask Codex to do anything')
      })
      if (native.provider === 'codex') {
        const text = normalize(await rows())
        if (text.includes('Hooks need review')) {
          const hookText = await readFile(join(alpha.clone, '.codex/hooks.json'), 'utf8')
          const hooks = JSON.parse(hookText).hooks
          assert.deepEqual(Object.keys(hooks), ['SessionStart'])
          const commands = hooks.SessionStart.flatMap((group) => group.hooks)
          assert.equal(commands.length, 2)
          assert(
            commands.every((hook) => hook.type === 'command' && typeof hook.command === 'string'),
          )
          assert.equal(
            commands.filter((hook) =>
              hook.command.includes('http://127.0.0.1:$HOLI_BRIDGE_PORT/codex/session-start'),
            ).length,
            1,
          )
          assert.equal(
            commands.filter((hook) =>
              /^node -e "process\.stdout\.write\(Buffer\.from\('[A-Za-z0-9+/=]+','base64'\)\)"$/.test(
                hook.command,
              ),
            ).length,
            1,
          )
          await writeFile(join(evidence, 'codex-reviewed-hooks.json'), hookText, { flag: 'wx' })
          result.nativeHookReview = {
            count: commands.length,
            sha256: createHash('sha256').update(hookText).digest('hex'),
            method: 'observed native trust selector for production-generated hooks',
          }
          await capture('native-hook-review')
          await key('ArrowDown', 'ArrowDown', 40)
          await wait('native trust-all-and-continue selection', async () =>
            normalize(await rows()).includes('› 2. Trust all and continue'),
          )
          await key('Enter', 'Enter', 13)
        }
        await wait('native Codex editor after hook decision', async () => {
          const current = normalize(await rows())
          return (
            !current.includes('Hooks need review') &&
            !current.includes('hooks need review before they can run') &&
            current.includes('Ask Codex to do anything')
          )
        })
        await capture('native-editor-ready')
        const initial = (await cap('sessions')).find((session) => session.id === sessionId)
        if (!initial?.conversationId) {
          await page.call('Input.insertText', { text: '/new' })
          await wait('native new-conversation command echo', async () =>
            (await rows()).includes('/new'),
          )
          await capture('native-new-conversation-command')
          await key('Enter', 'Enter', 13)
          await wait('native current-worktree selection', async () =>
            normalize(await rows()).includes('› 1. Use current Git worktree'),
          )
          await capture('native-current-worktree')
          await key('Enter', 'Enter', 13)
          await wait('native editor after current-worktree decision', async () =>
            normalize(await rows()).includes('Ask Codex to do anything'),
          )
          result.nativeNewConversationCommand = '/new'
        }
      }
      assert(await focused(), 'Native editor lost input focus after trust decision')
      await submit(turns[0].prompt, turns[0].reply, 1)
      if (native.provider === 'codex') {
        const admitted = await wait('native-admitted Codex conversation ID', async () => {
          const live = (await allSessions()).filter((item) => item.id === sessionId && !item.closed)
          return live.length === 1 && live[0].conversationId ? live[0].conversationId : null
        })
        conversationId = admitted
      }
      assert(conversationId, 'Completion fixture requires a native conversation ID')
      const firstHistory = await wait('first completed native history', async () =>
        native.readCompletedHistory({
          cwd: alpha.clone,
          conversationId,
          markers: [turns[0].prompt, turns[0].reply],
        }),
      )
      assert(
        firstHistory?.path && firstHistory.sha256,
        'Native completed history was not persisted',
      )
      const completionTitle = `Completed ${randomUUID()}`
      const publishCompletionNotice = () =>
        notify(completionTitle, 'Synthetic completed conversation', sessionId)
      const resumeBanner = bannerTarget === `resume-${native.provider}`
      const unavailableBanner = bannerTarget === `unavailable-${native.provider}`
      const historyBanner = resumeBanner || unavailableBanner
      if (historyBanner) assert.equal(await evaluate('document.hasFocus()'), true)
      const noticeStatus = historyBanner
        ? await desktop.verifyNoNotification(publishCompletionNotice, signal)
        : await publishCompletionNotice()
      assert.match(noticeStatus, /^(notified|added to the inbox)$/)
      const savedNotice = (await cap('inbox')).entries.find(
        (entry) => entry.title === completionTitle && entry.session === sessionId,
      )
      assert(savedNotice)
      const savedRow = {
        selector: `li[data-inbox-entry=${JSON.stringify(savedNotice.id)}] > button`,
        title: completionTitle,
      }
      await capture('completed-first-turn')
      await click('close completed canonical tab', {
        selector: `${tab} button[aria-label^="Close "]`,
      })
      await wait('completed tab closed', async () =>
        evaluate(`document.querySelectorAll(${JSON.stringify(tab)}).length===0`),
      )
      const originalIdentity = nativeIdentity
      const originalTerminal = terminalId
      const originalDrainage = await stop()
      const originalSessions = await cap('sessions')
      assert.deepEqual(originalSessions, [])
      const archivedConversation = async () => {
        const history = await cap('history')
        return history.sessions.find(
          (item) =>
            item.id === sessionId &&
            item.provider === native.provider &&
            item.conversationId === conversationId,
        )
      }
      const historyAfterStop = await wait(
        'archived native session history after stop',
        archivedConversation,
      )
      assert(
        historyAfterStop,
        'Stopped native history did not retain the original session identity',
      )
      await openInbox()
      const clickHistoryBanner = async () => {
        await switchVault('alpha', 'beta')
        const bannerTitle = `Banner ${randomUUID()}`
        let bannerNotice
        const physical = await desktop.interaction({
          title: bannerTitle,
          body: 'Synthetic owned native notification',
          appPid: inspect.pid,
          publish: async () => {
            assert.equal(await evaluate('document.hasFocus()'), false)
            assert.equal(await selectedVault(), 'beta')
            assert.deepEqual(await allSessions(), [])
            assert.deepEqual(await allTerminals(), [])
            assert.deepEqual(await processes(false), [])
            const status = await notify(
              bannerTitle,
              'Synthetic owned native notification',
              sessionId,
            )
            assert.equal(status, 'notified')
            const entries = (await cap('inbox')).entries.filter(
              (entry) => entry.title === bannerTitle && entry.session === sessionId,
            )
            assert.equal(entries.length, 1)
            bannerNotice = entries[0]
            return status
          },
          onVisible: async (visible) => {
            assert.equal(await selectedVault(), 'beta')
            assert.equal(await evaluate('document.hasFocus()'), false)
            await capture(`${native.provider}-history-banner-visible-beta`)
            result.historyBanner = {
              bannerTarget,
              sessionId,
              conversationId,
              title: bannerTitle,
              notice: bannerNotice,
              visible,
            }
            await onBannerVisible?.(result.historyBanner)
            signal.throwIfAborted()
          },
          verifyOpened: async () => {
            await wait(
              'physical history banner click selects alpha',
              async () => (await selectedVault()) === 'alpha',
            )
            assert.deepEqual(
              (await cap('inbox')).entries.filter((entry) => entry.id === bannerNotice.id),
              [bannerNotice],
            )
          },
          signal,
        })
        result.historyBanner = { ...result.historyBanner, interaction: physical }
      }
      if (resumeBanner) await clickHistoryBanner()
      else await click('saved completed conversation notice', savedRow)
      const resumed = await wait('resumed native session', async () => {
        const sessions = await allSessions()
        const terminals = await allTerminals()
        const live = sessions.filter((item) => !item.closed && item.id === sessionId)
        const terminal = terminals.find((item) => item.launchedFor === sessionId)
        return live.length === 1 && terminal && terminal.id !== originalTerminal
          ? { session: live[0], terminal }
          : null
      })
      result.cleanup.confirmed = false
      terminalId = resumed.terminal.id
      result.terminalId = terminalId
      surface = `${pane} [data-session-terminal=${JSON.stringify(terminalId)}]`
      nativeIdentity = undefined
      if (native.provider === 'pi') {
        await wait('resumed Pi folder-trust selector', async () =>
          normalize(await rows()).includes('Trust project folder?'),
        )
        nativeIdentity = await native.processBinding.bind({
          ppid: inspect.pid,
          cwd: alpha.clone,
          conversation: conversationId,
          signal,
        })
      } else {
        nativeIdentity = await wait('resumed Codex native executable', async () => {
          const matches = await processes()
          return matches.length === 1 && matches[0].executable === native.executable
            ? matches[0]
            : null
        })
        assert.equal(nativeIdentity.HOLI_AGENT_SESSION, sessionId)
        assert.equal(nativeIdentity.HOLI_AGENT_VAULT_ROOT, alpha.clone)
        assert.equal(nativeIdentity.CODEX_HOME, native.config)
        assert.equal(nativeIdentity.cwd, await realpath(alpha.clone))
        assert.equal(nativeIdentity.ppid, inspect.pid)
        assert.notEqual(nativeIdentity.tty, 0)
        assert.equal(nativeIdentity.group, nativeIdentity.pid)
        assert.equal(nativeIdentity.sid, nativeIdentity.pid)
        assert(nativeIdentity.startTicks)
      }
      result.nativeIdentity = nativeIdentity
      assert.notEqual(nativeIdentity.pid, originalIdentity.pid)
      await wait('resumed native editor focus', async () => focused())
      assert.equal(await countTabs(), 1)
      if (native.provider === 'pi') {
        await key('Escape', 'Escape', 27)
        await wait('resumed Pi editor after trust decision', async () =>
          normalize(await rows()).includes('Use /trust to save a trust decision'),
        )
        assert(await focused(), 'Resumed Pi editor lost input focus')
      }
      if (native.provider === 'codex') {
        const admitted = await wait('resumed Codex recorded conversation identity', async () => {
          const live = (await allSessions()).filter((item) => item.id === sessionId && !item.closed)
          return live.length === 1 && live[0].conversationId === conversationId ? live[0] : null
        })
        assert.equal(admitted.conversationId, conversationId)
      }
      await wait('resumed conversation transcript', async () =>
        normalize(await rows()).includes(normalize(turns[0].reply)),
      )
      await assertCurrent()
      await submit(turns[1].prompt, turns[1].reply, 2)
      const completeHistory = await wait('second completed native history', async () =>
        native.readCompletedHistory({
          cwd: alpha.clone,
          conversationId,
          markers: turns.flatMap((turn) => [turn.prompt, turn.reply]),
        }),
      )
      assert(
        completeHistory?.path && completeHistory.sha256,
        'Second native history was not persisted',
      )
      assert.notEqual(completeHistory.content, firstHistory.content)
      for (const history of [firstHistory, completeHistory]) {
        assert(Buffer.byteLength(history.content) <= 16 * 1024 * 1024)
        assert.equal(
          createHash('sha256').update(history.content).digest('hex'),
          history.sha256,
          'Native history digest does not match the persisted bytes',
        )
      }
      await writeFile(join(evidence, 'completed-first-history.txt'), firstHistory.content)
      await writeFile(join(evidence, 'completed-full-history.txt'), completeHistory.content)
      const historyReceipt = ({ content, ...receipt }) => receipt
      await capture('completed-resumed-turn')
      const stableIdentity = nativeIdentity
      const stableTerminal = terminalId
      await openInbox()
      await click('repeat saved completion notice', savedRow)
      await wait('repeat click retains resumed session', async () => focused())
      await assertCurrent()
      await click('close only resumed tab', { selector: `${tab} button[aria-label^="Close "]` })
      await wait('resumed tab closed', async () =>
        evaluate(`document.querySelectorAll(${JSON.stringify(tab)}).length===0`),
      )
      await openInbox()
      await click('reopen same saved completion notice', savedRow)
      await wait(
        'same resumed identity reopened',
        async () =>
          (await focused()) && normalize(await rows()).includes(normalize(turns[1].reply)),
      )
      await assertCurrent()
      const reopenedProcesses = await processes()
      assert.deepEqual(reopenedProcesses, [stableIdentity])
      assert.equal(
        (await allSessions()).filter(
          (item) => item.id === sessionId && !item.closed && item.conversationId === conversationId,
        ).length,
        1,
      )
      assert.equal(
        (await allTerminals()).filter(
          (item) => item.launchedFor === sessionId && item.id === stableTerminal,
        ).length,
        1,
      )
      assert.deepEqual(nativeIdentity, stableIdentity)
      assert.equal(native.completedCount, 2)
      assert.equal(native.requests.filter((entry) => entry.generation === 'completed').length, 2)
      assert(native.requests.every((entry) => ['completed', 'refused'].includes(entry.generation)))
      await capture('completed-reopened')
      if (unavailableBanner) {
        await click('close tab before testing unavailable banner', {
          selector: tab + ' button[aria-label^="Close "]',
        })
        await wait(
          'no canonical tab before unavailable banner',
          async () => (await countTabs()) === 0,
        )
      }
      await stop()
      if (unavailableBanner)
        await wait('original conversation archived after second stop', archivedConversation)
      const renamed = `${completeHistory.path}.acceptance-${randomUUID()}`
      let moved = false
      let unusedDefaultHistory
      let unavailable
      try {
        await rename(completeHistory.path, renamed)
        moved = true
        if (native.provider === 'pi' && native.sessionDir) {
          const directory = join(
            native.config,
            'sessions',
            '--' + alpha.clone.replace(/^[/\\]/, '').replace(/[/\\:]/g, '-') + '--',
          )
          await mkdir(directory, { recursive: true })
          const candidate = join(directory, 'fallback-' + randomUUID() + '.jsonl')
          await copyFile(renamed, candidate, constants.COPYFILE_EXCL)
          unusedDefaultHistory = { path: candidate, sha256: completeHistory.sha256 }
        }
        const refusalEvents = await observed()
        await wait('earlier refusal toasts closed', () =>
          closeToasts(evaluate, 'Could not open agent session'),
        )
        await openInbox()
        if (unavailableBanner) await clickHistoryBanner()
        else await click('unavailable archived completion notice', savedRow)
        const refusal = await wait('visible unavailable completion refusal', async () => {
          const visible = await evaluate(
            `[...document.querySelectorAll('[data-sonner-toast]')].filter(e=>e.checkVisibility() && e.innerText.includes('Could not open agent session')).map(e=>e.innerText)`,
          )
          return visible.at(-1) ?? null
        })
        unavailable = {
          refusal,
          unusedDefaultHistory,
          sessions: await cap('sessions'),
          terminals: await cap('terminals'),
          processes: await processes(false),
        }
        assert.equal(unavailable.sessions.length, 0)
        assert.equal(unavailable.terminals.length, 0)
        assert.equal(unavailable.processes.length, 0)
        if (unavailableBanner) {
          assert.match(refusal, /That native conversation is no longer available./u)
          unavailable.archive = await archivedConversation()
          assert(unavailable.archive, 'Refusal lost the archived native conversation')
          assert.equal(
            await evaluate(
              `document.querySelectorAll('[data-tab-key^="holi:session:agent:session:"]').length`,
            ),
            0,
          )
        }
        assert.deepEqual(await observed(), refusalEvents)
        assert.equal(native.completedCount, 2)
        await capture('completed-unavailable-refused')
      } finally {
        if (unusedDefaultHistory) await rm(unusedDefaultHistory.path)
        if (moved) await rename(renamed, completeHistory.path)
      }
      const retainedNotice = (await cap('inbox')).entries.find(
        (entry) => entry.id === savedNotice.id,
      )
      assert(retainedNotice, 'Unavailable completion notice was removed')
      if (historyBanner) {
        const { notice } = result.historyBanner
        assert.deepEqual(
          (await cap('inbox')).entries.filter((entry) => entry.id === notice.id),
          [notice],
        )
      }
      const unknownSessionId = sessionId === 'pffffffffffff' ? 'p000000000000' : 'pffffffffffff'
      const unknownTitle = `Unknown ${randomUUID()}`
      const unknownStatus = await notify(unknownTitle, 'Synthetic unknown target', unknownSessionId)
      assert.match(unknownStatus, /^(notified|added to the inbox)$/)
      const unknownEntry = (await cap('inbox')).entries.find(
        (entry) => entry.title === unknownTitle && entry.session === unknownSessionId,
      )
      assert(unknownEntry)
      await openInbox()
      const unknownEvents = await observed()
      await wait('earlier refusal toasts closed', () =>
        closeToasts(evaluate, 'Could not open agent session'),
      )
      await click('unknown-target notice', {
        selector: `li[data-inbox-entry=${JSON.stringify(unknownEntry.id)}] > button`,
        title: unknownTitle,
      })
      const unknownRefusal = await wait('unknown target visible refusal', () =>
        evaluate(
          `[...document.querySelectorAll('[data-sonner-toast]')].find(e=>e.checkVisibility() && e.innerText.includes('Could not open agent session'))?.innerText`,
        ),
      )
      assert.deepEqual(await cap('sessions'), [])
      assert.deepEqual(await cap('terminals'), [])
      assert.deepEqual(await processes(false), [])
      assert.deepEqual(await observed(), unknownEvents)
      assert.equal(native.completedCount, 2)
      assert((await cap('inbox')).entries.some((entry) => entry.id === unknownEntry.id))
      await capture('completed-unknown-refused')
      const betaSessions = await cap('sessions', undefined, beta.remote)
      const betaTerminals = await cap('terminals', undefined, beta.remote)
      const betaInbox = (await cap('inbox', undefined, beta.remote)).entries
      assert.deepEqual(betaSessions, betaBefore.sessions)
      assert.deepEqual(betaTerminals, betaBefore.terminals)
      assert.deepEqual(betaInbox, betaBefore.inbox)
      assert.deepEqual(
        (await cap('inbox')).entries.filter((entry) => entry.id === savedNotice.id),
        [savedNotice],
      )
      result.completedResume = {
        history: historyReceipt(firstHistory),
        original: {
          sessionId,
          conversationId,
          terminalId: originalTerminal,
          identity: originalIdentity,
        },
        resumed: {
          sessionId,
          conversationId,
          terminalId: stableTerminal,
          identity: stableIdentity,
          history: historyReceipt(completeHistory),
        },
        drainage: originalDrainage,
        unavailable,
        unknown: { sessionId: unknownSessionId, refusal: unknownRefusal },
        events: await observed(),
        beta: { sessions: betaSessions, terminals: betaTerminals, inbox: betaInbox },
      }
      result.notice = { title: completionTitle, sessionId, status: noticeStatus }
      return result
    }
    const focusedWindow = desktop ? await desktop.focusApp(inspect.pid, signal) : null
    const publishFirst = () =>
      notify(title, 'Synthetic notice from the owned alpha vault', sessionId)
    const first = desktop
      ? await desktop.verifyNoNotification(publishFirst, signal)
      : await publishFirst()
    if (desktop) assert.equal(first, 'added to the inbox')
    else assert.match(first, /^(notified|added to the inbox)$/)
    const repeat = desktop
      ? await desktop.verifyNoNotification(publishFirst, signal)
      : await publishFirst()
    assert.equal(repeat, 'already in the inbox, not repeated')
    const row = await notice(title, sessionId)
    if (desktop)
      result.focusedNotice = { title, result: first, repeated: repeat, nativeFocus: focusedWindow }
    await openInbox()
    await wait('one exact rendered notice row', () =>
      evaluate(`(() => {
      const rows = [...document.querySelectorAll('li[data-inbox-entry]')].filter(e => e.checkVisibility() && [...e.querySelectorAll('button span')].some(s => s.children.length === 0 && s.textContent === ${JSON.stringify(title)}));
      return rows.length === 1 && [...rows[0].children].some(button => button.matches(${JSON.stringify(row.selector)}));
    })()`),
    )
    await capture('inbox-notice')
    await click('exact production Inbox notice', row)
    await canonical('Inbox lands at the original session and focuses its terminal')
    await ensureSameNative()
    result.canonicalTabs.opened = 1
    await capture('inbox-opened-terminal')
    await click('close only the canonical session tab', {
      selector: `${tab} button[aria-label^="Close "]`,
    })
    await wait(
      'canonical tab and SessionTerminal unmounted',
      async () =>
        (await countTabs()) === 0 &&
        !(await evaluate(`document.querySelector(${JSON.stringify(surface)}) !== null`)),
    )
    await ensureSameNative()
    result.canonicalTabs.closed = 0
    await openInbox()
    await capture('view-closed')
    await click('same Inbox notice after closing the view', row)
    const before = await canonical('same native prompt and focus after reopening the canonical tab')
    await ensureSameNative()
    result.canonicalTabs.reopened = 1
    await capture('reopened-terminal')

    const originalSettings = await setting('read', { remote: alpha.remote })
    const settingPatch = async (enabled) =>
      setting('write', {
        remote: alpha.remote,
        committedJson: JSON.stringify({ agentInbox: enabled }),
      })
    const workLogDirectory = join(alpha.clone, '.holi/state/log')
    const snapshotWorkLog = async () => {
      const files = await readdir(workLogDirectory).catch((error) => {
        if (error.code === 'ENOENT') return []
        throw error
      })
      return Object.fromEntries(
        await Promise.all(
          files.map(async (file) => [file, await readFile(join(workLogDirectory, file), 'utf8')]),
        ),
      )
    }
    const entriesBeforeDisabled = (await cap('inbox')).entries
    const inboxFile = join(alpha.clone, '.holi/state/inbox.local.json')
    const persistedInboxBeforeDisabled = await readFile(inboxFile, 'utf8')
    const betaInboxBeforeDisabled = (await cap('inbox', undefined, beta.remote)).entries
    const workLogBeforeDisabled = await snapshotWorkLog()
    const disabledTitle = `Disabled ${randomUUID()}`
    const enabledTitle = `Enabled ${randomUUID()}`
    try {
      const disabledWrite = await settingPatch(false)
      assert.equal(disabledWrite.warnings.length, 0)
      result.settings = {
        originalAgentInbox: originalSettings.agentInbox,
        disabled: { title: disabledTitle, status: null, refusal: null },
        reenabled: { title: enabledTitle, status: null },
      }
      await capture('inbox-disabled')
      const refuse = () => notify(disabledTitle, 'Inbox disabled notice', sessionId, true)
      const disabledNotify = desktop
        ? await desktop.verifyNoNotification(refuse, signal)
        : await refuse()
      result.settings.disabled.noBanner = desktop ? true : null
      result.settings.disabled.status = disabledNotify.status
      result.settings.disabled.refusal = disabledNotify.stderr.trim() || disabledNotify.text
      assert.match(result.settings.disabled.refusal, /Inbox is disabled in Settings\./)
      assert.notEqual(disabledNotify.status, 0, 'Disabled CLI notice must be refused')
      assert.deepEqual((await cap('inbox')).entries, [])
      assert.equal(await readFile(inboxFile, 'utf8'), persistedInboxBeforeDisabled)
      assert.deepEqual(await snapshotWorkLog(), workLogBeforeDisabled)
      assert.deepEqual(
        (await cap('inbox', undefined, beta.remote)).entries,
        betaInboxBeforeDisabled,
      )
      await ensureSameNative()
      await capture('inbox-disabled-refused')
      const enabledWrite = await settingPatch(true)
      assert.equal(enabledWrite.warnings.length, 0)
      assert.deepEqual((await cap('inbox')).entries, entriesBeforeDisabled)
      const betaInboxBeforeReenabled = (await cap('inbox', undefined, beta.remote)).entries
      const enabledNotify = await notify(enabledTitle, 'Inbox re-enabled notice', sessionId, true)
      result.settings.reenabled.status = enabledNotify.status
      assert.equal(enabledNotify.status, 0)
      assert.match(enabledNotify.text, /^(notified|added to the inbox)$/)
      const enabledRow = await notice(enabledTitle, sessionId)
      await openInbox()
      await click('fresh enabled Inbox notice', enabledRow)
      await canonical('re-enabled Inbox notice returns to the original session')
      await ensureSameNative()
      assert.deepEqual(
        (await cap('inbox', undefined, beta.remote)).entries,
        betaInboxBeforeReenabled,
        'Re-enabled alpha Inbox notice must not change beta Inbox',
      )
      result.settings.reenabled.receipt = (await cap('inbox')).entries.find(
        (entry) => entry.title === enabledTitle,
      )
      assert(result.settings.reenabled.receipt)
      await capture('inbox-reenabled-notice')
    } finally {
      const restored = await settingPatch(originalSettings.agentInbox)
      assert.equal(restored.warnings.length, 0)
    }

    if (desktop) {
      await click('close canonical tab before native banner', {
        selector: `${tab} button[aria-label^="Close "]`,
      })
      await wait(
        'canonical view closed before native banner',
        async () =>
          (await countTabs()) === 0 &&
          !(await evaluate(`document.querySelector(${JSON.stringify(surface)}) !== null`)),
      )
      const bannerTitle = `Banner ${randomUUID()}`
      const bannerBody = 'Synthetic owned native notification'
      await switchVault('alpha', 'beta')
      const bannerStages = [{ stage: 'beta-selected-before-publication', vault: beta.remote }]
      await capture('banner-beta-selected')
      const burstTitles = [1, 2, 3].map(() => `Burst ${randomUUID()}`)
      result.banner = await desktop.interaction({
        title: bannerTitle,
        body: bannerBody,
        appPid: inspect.pid,
        publish: async () => {
          assert.equal(
            await evaluate('document.hasFocus()'),
            false,
            'Production app remains focused',
          )
          const sent = await notify(bannerTitle, bannerBody, sessionId)
          assert.equal(sent, 'notified')
          if (bannerTarget === 'ended-codex') {
            const entries = (await cap('inbox')).entries.filter(
              (entry) => entry.title === bannerTitle,
            )
            assert.equal(entries.length, 1)
            result.endedCodex = {
              title: bannerTitle,
              sessionId,
              terminalId,
              nativeIdentity,
              resumable: false,
              notice: entries[0],
            }
          }
          if (bannerTarget === 'ended-codex') {
            const target = (await cap('sessions')).find((entry) => entry.id === sessionId)
            assert(target, 'Codex target must still be live before banner publication')
            assert.equal(target.conversationId, undefined, 'Codex target must not be resumable')
          }
          assert.equal(await cap('sessions', undefined, beta.remote).then((rows) => rows.length), 0)
          assert.equal(
            await cap('terminals', undefined, beta.remote).then((rows) => rows.length),
            0,
          )
          assert.deepEqual((await cap('inbox', undefined, beta.remote)).entries, [])
          return sent
        },
        publishBurst: (bannerTarget === 'ended-codex' ? [] : burstTitles).map(
          (burstTitle) => async () => {
            const sent = await notify(burstTitle, 'Distinct burst notice', sessionId)
            assert.match(sent, /^(notified|added to the inbox)$/)
            return sent
          },
        ),
        verifyOpened: async () => {
          if (bannerTarget === 'ended-codex') {
            await wait('ended banner click selects alpha', () =>
              evaluate(
                `[...document.querySelectorAll('button[aria-label="Switch vault"]')].some(e=>e.checkVisibility() && e.innerText.trim() === 'alpha')`,
              ),
            )
            const selectedVault = await evaluate(
              `[...document.querySelectorAll('button[aria-label=\"Switch vault\"]')].find(e=>e.checkVisibility())?.innerText.trim()`,
            )
            assert.equal(selectedVault, 'alpha')
            const refusal = await wait('visible stopped Codex session refusal', () =>
              evaluate(
                `[...document.querySelectorAll('[data-sonner-toast]')].find(e => e.checkVisibility() && e.innerText.includes('Could not open agent session'))?.innerText`,
              ),
            )
            assert.equal(await cap('sessions').then((rows) => rows.length), 0)
            assert.equal(await cap('terminals').then((rows) => rows.length), 0)
            assert.deepEqual(await processes(false), [])
            assert.deepEqual(await listPtySession(nativeIdentity.sid), [])
            assert.equal(await countTabs(), 0)
            assert.equal(
              await evaluate(
                `document.querySelectorAll('[data-tab-key^="holi:session:agent:session:"]').length`,
              ),
              0,
            )
            const retained = (await cap('inbox')).entries.filter(
              (entry) => entry.title === bannerTitle,
            )
            assert.equal(retained.length, 1)
            assert.equal(retained[0].session, sessionId)
            assert.equal(retained[0].id, result.endedCodex.notice.id)
            assert.deepEqual((await cap('inbox', undefined, beta.remote)).entries, [])
            result.endedCodex = {
              ...result.endedCodex,
              refusal,
              selectedVault,
            }
            await capture('codex-stopped-banner-refused')
            return
          }
          await wait('physical banner click selects alpha', () =>
            evaluate(
              `[...document.querySelectorAll('button[aria-label="Switch vault"]')].some(e=>e.checkVisibility() && e.innerText.trim() === 'alpha')`,
            ),
          )
          await canonical('native banner foregrounds and reopens the same terminal')
          await ensureSameNative()
        },
        onVisible: async (visible) => {
          if (bannerTarget === 'ended-codex') {
            await stop()
            result.endedCodex = {
              ...result.endedCodex,
              beforeClickDrainage: result.cleanup,
            }
          }
          assert.equal(
            await evaluate(
              `[...document.querySelectorAll('button[aria-label="Switch vault"]')].some(e=>e.checkVisibility() && e.innerText.trim() === 'beta')`,
            ),
            true,
            'Banner publication selected alpha before the physical banner click',
          )
          await capture('banner-publication-still-beta')
          result.banner = {
            ...result.banner,
            ...visible,
            title: bannerTitle,
            body: bannerBody,
            clicked: false,
          }
          bannerStages.push({
            stage: 'banner-visible-beta-still-selected',
            vault: beta.remote,
          })
          await onBannerVisible?.(result.banner)
          signal.throwIfAborted()
        },
        signal,
      })
      result.banner.stages = bannerStages
      if (bannerTarget === 'ended-codex') {
        result.banner.clicked = true
        return
      }
      await canonical('native banner foregrounds and reopens the same terminal')
      await ensureSameNative()
      result.banner.stages.push({
        stage: 'physical-click-restored-alpha-terminal',
        vault: alpha.remote,
      })
      result.banner.foreground = true
      result.banner.canonicalTabs = await countTabs()
      assert.equal(
        await desktop.verifyNoNotification(
          () => notify(bannerTitle, bannerBody, sessionId),
          signal,
        ),
        'already in the inbox, not repeated',
      )
      const matchingEntries = (await cap('inbox')).entries.filter(
        (entry) => entry.title === bannerTitle,
      )
      assert.equal(
        matchingEntries.length,
        1,
        'Native banner notice must have exactly one Inbox entry',
      )
      assert.equal(
        matchingEntries[0].session,
        sessionId,
        'Native banner Inbox entry must target the original session',
      )
      result.banner.inboxRows = matchingEntries
      const inboxAfterBurst = (await cap('inbox')).entries
      result.banner.burstRows = burstTitles.map((burstTitle) => {
        const rows = inboxAfterBurst.filter((entry) => entry.title === burstTitle)
        assert.equal(rows.length, 1, 'Distinct burst notice must have exactly one Inbox entry')
        assert.equal(rows[0].session, sessionId)
        return rows[0]
      })
      await capture('banner-opened-terminal')
      await desktop.capture('banner-opened-desktop.png')
      await openInbox()
      await wait('all distinct burst notices rendered in the Inbox', () =>
        evaluate(`(() => {
          const rows = [...document.querySelectorAll('li[data-inbox-entry]')].filter(row => row.checkVisibility());
          return ${JSON.stringify(burstTitles)}.every(title => rows.filter(row => [...row.querySelectorAll('button span')].some(span => span.children.length === 0 && span.textContent === title)).length === 1);
        })()`),
      )
      await capture('burst-inbox-notices')
      await click(
        'return from burst Inbox to the original session',
        await notice(bannerTitle, sessionId),
      )
      await canonical('burst Inbox retains the same canonical terminal and focus')
      await ensureSameNative()
    }
    const outputBefore = (await observed()).sequence
    assert(await focused(), 'xterm lost input focus before the native key')
    if (native.provider === 'pi') {
      for (const type of ['rawKeyDown', 'keyUp'])
        await ui.untilDeadline(
          () =>
            page.call('Input.dispatchKeyEvent', {
              type,
              key: 'Escape',
              code: 'Escape',
              windowsVirtualKeyCode: 27,
            }),
          performance.now() + waitMs,
          'native project trust cancellation',
        )
      await wait('Pi native editor after trust cancellation', async () => {
        const events = await observed()
        return terminalSays(events.tail, 'Use /trust to save a trust decision')
      })
      const draft = `UNSUBMITTED-${randomUUID()}`
      assert(await focused(), 'Pi editor lost native input focus after trust cancellation')
      await page.call('Input.insertText', { text: draft })
      const inputEvidence = await wait('unsubmitted native editor text observed', async () => {
        const visibleText = await evaluate(
          `[...document.querySelectorAll(${JSON.stringify(`${surface} .xterm-rows > div`)})].map(row => row.textContent).join(' ')`,
        )
        return visibleText.includes(draft) && (await focused())
          ? { draft, observed: true, submitted: false }
          : null
      })
      await capture('unsubmitted-editor-draft')
      const clearSequence = (await observed()).sequence
      await page.call('Input.dispatchKeyEvent', {
        type: 'rawKeyDown',
        key: 'c',
        code: 'KeyC',
        modifiers: 2,
        windowsVirtualKeyCode: 67,
      })
      await page.call('Input.dispatchKeyEvent', {
        type: 'keyUp',
        key: 'c',
        code: 'KeyC',
        modifiers: 2,
        windowsVirtualKeyCode: 67,
      })
      const clearedDraft = await wait('Ctrl+C clears the native editor draft', async () => {
        const events = await observed()
        const visibleText = await evaluate(
          `[...document.querySelectorAll(${JSON.stringify(`${surface} .xterm-rows > div`)})].map(row => row.textContent).join(' ')`,
        )
        return !visibleText.includes(draft) && (await focused()) && events.sequence > clearSequence
          ? { cleared: true, sequence: events.sequence }
          : null
      })
      assert.equal(native.requests.length, 0, 'Unsubmitted Pi input reached the model')
      const redraw = await wait('PTY redraw after clearing the native draft', async () =>
        (await observed()).output.find(
          ({ id, sequence, bytes }) => id === terminalId && sequence > clearSequence && bytes > 0,
        ),
      )
      result.selection = {
        key: 'Escape',
        before,
        trustCancelled: true,
        unsubmittedInput: inputEvidence,
        clearedDraft,
        modelRequests: native.requests.length,
        redraw,
      }
    } else if (native.provider !== 'claude') {
      for (const type of ['rawKeyDown', 'keyUp'])
        await ui.untilDeadline(
          () =>
            page.call('Input.dispatchKeyEvent', {
              type,
              key: 'ArrowDown',
              code: 'ArrowDown',
              windowsVirtualKeyCode: 40,
            }),
          performance.now() + waitMs,
          'native ArrowDown',
        )
      const after = await wait('native redraw highlighting Quit without confirmation', () =>
        prompt('quit'),
      )
      const redraw = await wait(
        'PTY data of the same terminal carrying the new selection marker',
        async () =>
          (await observed()).output.find(
            ({ id, sequence, marker }) => id === terminalId && sequence > outputBefore && marker,
          ),
      )
      result.selection = { key: 'ArrowDown', before, after, redraw }
    }
    await ensureSameNative()
    if (native.provider !== 'claude')
      await capture(native.provider === 'pi' ? 'trust-cancelled-editor' : 'quit-highlighted')

    if (native.provider === 'codex') {
      const endedTitle = `Ended Codex ${randomUUID()}`
      assert.match(
        await notify(endedTitle, 'Notice for the stopped native Codex session', sessionId),
        /^(notified|added to the inbox)$/,
      )
      const endedNotice = await notice(endedTitle, sessionId)
      const originalNotice = (await cap('inbox')).entries.find(
        (entry) => entry.title === endedTitle && entry.session === sessionId,
      )
      const liveSession = (await cap('sessions')).find((entry) => entry.id === sessionId)
      assert(liveSession, 'Codex target must still be a live session')
      assert.equal(liveSession.conversationId, undefined, 'Codex target must not be resumable')
      await openInbox()
      await wait('exact rendered notice for the running Codex session', () =>
        evaluate(`(() => {
          const rows = [...document.querySelectorAll('li[data-inbox-entry]')].filter(e => e.checkVisibility() && [...e.querySelectorAll('button span')].some(s => s.children.length === 0 && s.textContent === ${JSON.stringify(endedTitle)}));
          return rows.length === 1 && [...rows[0].children].some(button => button.matches(${JSON.stringify(endedNotice.selector)}));
        })()`),
      )
      await click('close canonical Codex view before stopping', {
        selector: `${tab} button[aria-label^="Close "]`,
      })
      await wait(
        'canonical Codex view closed before stopping',
        async () =>
          (await countTabs()) === 0 &&
          !(await evaluate(`document.querySelector(${JSON.stringify(surface)}) !== null`)),
      )
      const stopped = await cap('stop', { id: sessionId })
      assert(stopped?.ok, `Production Codex stop refused: ${stopped?.message ?? 'unknown reason'}`)
      const drained = await waitUntil(
        ui,
        'Codex PTY exit and public and native process drainage before notice click',
        async () => {
          const events = await observed()
          const sessions = await cap('sessions')
          const terminals = await cap('terminals')
          const nativeProcesses = await processes(false)
          const ptyMembers = await listPtySession(nativeIdentity.sid)
          return events.exits.includes(terminalId) &&
            sessions.length === 0 &&
            terminals.length === 0 &&
            nativeProcesses.length === 0 &&
            ptyMembers.length === 0
            ? { ptyExit: terminalId, sessions, terminals, nativeProcesses, ptyMembers }
            : null
        },
      )
      result.endedCodex = {
        title: endedTitle,
        sessionId,
        terminalId,
        nativeIdentity,
        resumable: false,
        notice: originalNotice,
        beforeClickDrainage: drained,
      }
      await capture('codex-stopped-notice')
      await click('saved notice for stopped Codex session', endedNotice)
      const refusal = await wait('visible stopped Codex session refusal', () =>
        evaluate(
          `[...document.querySelectorAll('[data-sonner-toast]')].find(e => e.checkVisibility() && e.innerText.includes('Could not open agent session'))?.innerText`,
        ),
      )
      const selectedVault = await evaluate(
        `[...document.querySelectorAll('button[aria-label="Switch vault"]')].find(e => e.checkVisibility())?.innerText.trim()`,
      )
      assert.equal(selectedVault, 'alpha', 'Stopped notice changed the selected vault')
      assert.equal(await countTabs(), 0, 'Stopped notice created a replacement tab')
      assert.equal(await cap('sessions').then((rows) => rows.length), 0)
      assert.equal(await cap('terminals').then((rows) => rows.length), 0)
      assert.deepEqual(await processes(false), [], 'Stopped notice started native process')
      assert.deepEqual(await listPtySession(nativeIdentity.sid), [])
      const entriesAfterRefusal = (await cap('inbox')).entries
      const retainedNotice = entriesAfterRefusal.filter(
        (entry) => entry.title === endedTitle && entry.session === sessionId,
      )
      assert.equal(retainedNotice.length, 1, 'Stopped notice was lost from the Inbox')
      assert.equal(retainedNotice[0].id, originalNotice.id)
      const eventsAfterRefusal = await observed()
      assert(!eventsAfterRefusal.overflow)
      assert.deepEqual(eventsAfterRefusal.sessions, [sessionId])
      assert.deepEqual(eventsAfterRefusal.terminals, [terminalId])
      assert.deepEqual(eventsAfterRefusal.exits, [terminalId])
      assert.equal(
        await evaluate(
          `document.querySelectorAll('[data-tab-key^="holi:session:agent:session:"]').length`,
        ),
        0,
        'Stopped notice created a different session tab',
      )
      result.endedCodex.refusal = refusal
      result.endedCodex.selectedVault = selectedVault
      result.endedCodex.afterClick = {
        tabs: 0,
        sessions: [],
        terminals: [],
        nativeProcesses: [],
        ptyMembers: [],
      }
      await capture('codex-stopped-notice-refused')
    } else if (native.provider === 'pi') {
      const unavailableTitle = `Unavailable ${title}`
      const unavailableId = sessionId === 'pffffffffffff' ? 'p000000000000' : 'pffffffffffff'
      assert.match(
        await notify(unavailableTitle, 'Unavailable target', unavailableId),
        /^(notified|added to the inbox)$/,
      )
      const unavailable = await notice(unavailableTitle, unavailableId)
      await openInbox()
      await click('exact unavailable-session notice', unavailable)
      const refusal = await wait('visible unavailable session refusal', () =>
        evaluate(
          `[...document.querySelectorAll('[data-sonner-toast]')].find(e => e.checkVisibility() && e.innerText.includes('Could not open agent session'))?.innerText`,
        ),
      )
      await ensureSameNative()
      assert.equal(await countTabs(), 1)
      assert.equal(
        await evaluate(
          `document.querySelectorAll('[data-tab-key="holi:session:agent:session:${unavailableId}"]').length`,
        ),
        0,
      )
      result.unavailable = { sessionId: unavailableId, refusal }
      result.notice = { title, sessionId, first, repeat }
      await capture('unavailable-refused')
    }
  } catch (error) {
    primaryError = error
    result.nativeFailureMessage = String(error.message ?? error).slice(0, 2000)
    if (launchRequested) {
      try {
        result.nativeFailureProcesses = (
          await listNativeProcesses({ executable: native.executable }, { binding: true })
        )
          .slice(0, 8)
          .map((process) => ({
            pid: process.pid,
            ppid: process.ppid,
            startTicks: process.startTicks,
            cwd: process.cwd,
            conversation: process.conversation,
            session: process.HOLI_AGENT_SESSION,
            tty: process.tty,
            stdin: process.stdin,
            args: process.args
              .slice(0, 8)
              .map((arg) => arg.replace(/\b[0-9a-f]{32}\b/giu, '<redacted>').slice(0, 300)),
          }))
      } catch (diagnosticsError) {
        result.nativeFailureProcessObservationError = diagnosticsError.message.slice(0, 300)
      }
    }
    if (subscribed) {
      try {
        const diagnostics = createMdxSmokeUi(AbortSignal.timeout(5000))
        const events = await diagnostics.untilDeadline(
          observed,
          performance.now() + 5000,
          'bounded native failure output',
        )
        result.nativeFailureOutput = events.tail.replace(/\b[0-9a-f]{32}\b/giu, '<redacted>')
        result.nativeFailureViewport = await diagnostics.untilDeadline(
          () =>
            evaluate(
              `({focused: document.hasFocus(), activeElement: document.activeElement?.tagName, terminalRows: [...document.querySelectorAll('.xterm-rows > div')].map(row => row.textContent).join(' ').slice(-6000)})`,
            ),
          performance.now() + 5000,
          'bounded terminal failure viewport',
        )
      } catch (diagnosticsError) {
        result.nativeFailureObservationError = diagnosticsError.message
      }
      if (!signal.aborted) {
        try {
          await capture('diagnostic-failure')
        } catch (diagnosticsError) {
          result.nativeFailureCaptureError = diagnosticsError.message.slice(0, 300)
        }
      }
    }
  } finally {
    const errors = []
    try {
      if (launchRequested) await stop()
      else result.cleanup.confirmed = (await processes(false)).length === 0
    } catch (error) {
      result.cleanup.error = error.message
      errors.push(error)
    }
    try {
      if (subscribed)
        await evaluate(`(() => {
        if (window.__productionInboxObservation) window.__productionInboxObservation.unsubscribe();
        delete window.__productionInboxObservation;
      })()`)
    } catch (error) {
      errors.push(error)
    }
    if (frames.length > 0 && !signal.aborted) {
      try {
        await encodeVideo()
      } catch (error) {
        result.capture.video = null
        result.capture.fallback = `Production PNG sequence; WebM unavailable: ${error.message.slice(0, 300)}`
      }
    }
    if (errors.length) {
      const causes = [...(primaryError ? [primaryError] : []), ...errors]
      throw new AggregateError(
        causes,
        causes.map(({ message }) => message ?? String(message)).join('; '),
      )
    }
  }
  if (primaryError) throw primaryError
}

function terminalSays(output, text) {
  const squash = (value) =>
    value

      .replace(/\u001b\[[0-?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)/gu, '')
      .replace(/\s+/gu, '')
  return squash(output).includes(squash(text))
}
