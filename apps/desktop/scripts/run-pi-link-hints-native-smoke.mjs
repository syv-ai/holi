import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { mkdir, mkdtemp, readFile, readdir, realpath, rename, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createPiVaultSmokeLifecycle } from './pi-vault-hints-native-smoke-lifecycle.mjs'
import { createCdpClient } from './native-smoke-cdp.mjs'
import { verifyPiLinkSmokeDrainage } from './pi-link-hints-native-smoke-lifecycle.mjs'
import { runPiNativeTuiFixture } from '../../../scripts/pi-native-tui-fixture.mjs'
import { verifyPiProvenance } from '../../../scripts/pi-native-tui-provenance.mjs'
import {
  validateAccountTransitionReceipts,
  validatePointerActivationReceipts,
} from './pi-link-hints-native-smoke-receipts.mjs'

const desktop = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const repository = resolve(desktop, '../..')
const [bin, expectedVersion, destination] = process.argv.slice(2)
assert(
  bin && expectedVersion && destination,
  'usage: node run-pi-link-hints-native-smoke.mjs BIN VERSION OUTSIDE_REPO_EVIDENCE',
)
await verifyPiProvenance({ bin, expectedVersion })
await mkdir(destination, { recursive: true })
const evidence = await realpath(destination)
assert(relative(repository, evidence).startsWith('..'), 'evidence must be outside the repository')
assert.deepEqual(await readdir(evidence), [], 'evidence directory must be empty')
const root = await mkdtemp(join(tmpdir(), 'holi-805-native-'))
const lifecycle = createPiVaultSmokeLifecycle({ root, shutdownMs: 5000 })
const inventory = {
  root,
  evidence,
  worktree: repository,
  electronPid: null,
  listenerPorts: [],
  nativePids: [],
  nativeGroups: [],
  native: null,
}
const recordInventory = async () => {
  const temporary = join(evidence, 'runtime-inventory.json.tmp')
  await writeFile(temporary, JSON.stringify(inventory, null, 2))
  await rename(temporary, join(evidence, 'runtime-inventory.json'))
}
const token = randomBytes(24).toString('hex')
const delay = (ms) =>
  lifecycle.run(
    () =>
      new Promise((resolve) => {
        const timer = setTimeout(done, ms)
        function done() {
          clearTimeout(timer)
          lifecycle.abortSignal.removeEventListener('abort', done)
          resolve()
        }
        lifecycle.abortSignal.addEventListener('abort', done, { once: true })
      }),
  )
let terminal,
  geometry,
  child,
  client,
  quitting = false,
  ws,
  cdp,
  evaluate,
  log = '',
  inputQueue = Promise.resolve()
const inputs = [],
  cases = [],
  frames = []
const bridge = createServer(async (request, response) => {
  try {
    if (request.headers.authorization !== `Bearer ${token}`) {
      response.writeHead(403).end()
      return
    }
    const url = new URL(request.url, 'http://127.0.0.1')
    let result = null
    if (request.method === 'GET' && url.pathname === '/output') {
      const output = terminal?.output ?? Buffer.alloc(0)
      const offset = Number(url.searchParams.get('offset'))
      assert(Number.isSafeInteger(offset) && offset >= 0 && offset <= output.length)
      result = { offset: output.length, data: output.subarray(offset).toString('base64') }
    } else if (request.method === 'POST') {
      let body = ''
      for await (const chunk of request) {
        body += chunk
        assert(body.length <= 65536)
      }
      const value = JSON.parse(body)
      if (url.pathname === '/geometry') {
        assert(Number.isInteger(value.cols) && Number.isInteger(value.rows))
        geometry = value
      } else if (url.pathname === '/input') {
        assert(terminal && typeof value.data === 'string', 'native producer must own input')
        inputs.push([...Buffer.from(value.data)])
        inputQueue = inputQueue.then(() => terminal.write(value.data))
        await inputQueue
      } else throw new Error('unknown fixture bridge path')
    } else throw new Error('unknown fixture bridge operation')
    response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(result))
  } catch (error) {
    response.writeHead(400).end(JSON.stringify({ error: error.message }))
  }
})
let outcome = 'unverified',
  error,
  native,
  shutdown,
  video
try {
  await recordInventory()
  lifecycle.check()
  await new Promise((resolve, reject) => {
    bridge.once('error', reject)
    bridge.listen(0, '127.0.0.1', resolve)
  })
  inventory.listenerPorts.push(bridge.address().port)
  await recordInventory()
  lifecycle.check()
  for (const name of ['home', 'app-data', 'profile', 'session', 'frames'])
    await mkdir(join(root, name))
  const builder = lifecycle.start(
    process.execPath,
    [
      fileURLToPath(new URL('./pi-link-hints-native-smoke-build.mjs', import.meta.url)),
      desktop,
      root,
    ],
    {
      detached: true,
      stdio: 'inherit',
      env: { PATH: process.env.PATH, HOME: join(root, 'home'), TMPDIR: root },
    },
  )
  inventory.buildPid = builder.pid
  inventory.buildGroup = builder.pid
  await recordInventory()
  const built = await lifecycle.run(() => lifecycle.wait(builder, 120000))
  assert.equal(built?.code, 0, 'native fixture build failed or timed out')
  const electron = createRequire(import.meta.url)('electron')
  const env = {
    PATH: process.env.PATH,
    LANG: process.env.LANG,
    HOME: join(root, 'home'),
    TMPDIR: tmpdir(),
    HOLI_805_ROOT: root,
    HOLI_805_EVIDENCE: evidence,
    HOLI_805_BRIDGE: `http://127.0.0.1:${bridge.address().port}`,
    HOLI_805_TOKEN: token,
  }
  child = lifecycle.start(electron, [root, '--remote-debugging-port=0'], {
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: true,
  })
  inventory.electronPid = child.pid
  inventory.electronGroup = child.pid
  const electronIdentity = spawnSync(
    '/bin/ps',
    ['-o', 'ppid=,pgid=,lstart=,command=', '-p', String(child.pid)],
    {
      encoding: 'utf8',
      env: { ...process.env, LC_ALL: 'C' },
    },
  )
  inventory.electronLaunch = { pid: child.pid, identity: electronIdentity.stdout?.trim() }
  child.once('close', () => {
    if (!quitting) lifecycle.cancel(new Error('Owned Electron closed before acceptance completed'))
  })
  await recordInventory()
  for (const stream of [child.stdout, child.stderr])
    stream.on('data', (chunk) => {
      log += chunk
      process.stdout.write(chunk)
    })
  let endpoint
  for (let n = 0; n < 120 && !endpoint; n++) {
    endpoint = log.match(/DevTools listening on (ws:\/\/127\.0\.0\.1:\d+\/[^\s]+)/)?.[1]
    if (!endpoint) await delay(100)
  }
  assert(endpoint, 'isolated Electron debugging endpoint missing')
  const port = new URL(endpoint).port
  inventory.cdpEndpoint = endpoint
  inventory.listenerPorts.push(Number(port))
  await recordInventory()
  const targets = await lifecycle.run(async () =>
    (await fetch(`http://127.0.0.1:${port}/json/list`, { signal: lifecycle.abortSignal })).json(),
  )
  const target = targets.find((item) => item.type === 'page')
  assert(target?.webSocketDebuggerUrl)
  ws = new WebSocket(target.webSocketDebuggerUrl)
  await lifecycle.run(
    () =>
      new Promise((resolve, reject) => {
        ws.addEventListener('open', resolve, { once: true })
        ws.addEventListener('error', reject, { once: true })
      }),
  )
  client = createCdpClient(ws)
  cdp = (method, params = {}) => lifecycle.run(() => client.call(method, params))
  evaluate = async (expression) => {
    const result = await cdp('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: true,
    })
    assert(!result.exceptionDetails, JSON.stringify(result.exceptionDetails))
    return result.result.value
  }
  const waitFor = async (expression, label) => {
    for (let n = 0; n < 100; n++) {
      const result = await evaluate(expression)
      if (result) return result
      await delay(100)
    }
    const diagnostic = await evaluate('window.piHintFixtureState?.()')
    await writeFile(
      join(evidence, 'failure-state.json'),
      JSON.stringify({ label, diagnostic, proof: await proof() }, null, 2),
    )
    throw new Error(`timeout: ${label}; ${await evaluate('document.body.innerText')}`)
  }
  const key = async (key, modifiers = 0) => {
    const fields = {
      key,
      modifiers,
      code: key.length === 1 ? `Key${key.toUpperCase()}` : key,
      windowsVirtualKeyCode: key === 'Escape' ? 27 : key.toUpperCase().charCodeAt(0),
    }
    await cdp('Input.dispatchKeyEvent', {
      type: 'keyDown',
      ...fields,
      ...(key.length === 1 && !modifiers ? { text: key } : {}),
    })
    await cdp('Input.dispatchKeyEvent', { type: 'keyUp', ...fields })
    if (terminal) await captureFrame()
  }
  const proof = () => evaluate(`window.holi.trpc({path:'fixture.proof'}).then(r=>r.data)`)
  const link = `document.querySelector('[data-hint-target="https://example.invalid/fixture"]')`
  const hints = async () => {
    let ready = false
    let lastSignature
    let stableSince = Date.now()
    for (let n = 0; n < 100; n++) {
      const current = await proof()
      const targets = await evaluate('window.piHintFixtureState().targets')
      const bytes = terminal.output.length
      const signature = JSON.stringify({
        bytes,
        offset: current.offset,
        writes: current.writes,
        targets,
      })
      if (signature !== lastSignature) stableSince = Date.now()
      lastSignature = signature
      if (current.offset === bytes && Date.now() - stableSince >= 600) {
        ready = true
        break
      }
      await delay(200)
    }
    assert(ready, 'native output did not settle at the renderer bridge')
    await evaluate(
      'new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))',
    )
    await evaluate(`document.getElementById('host-focus').focus()`)
    for (let attempt = 0; attempt < 3; attempt++) {
      const targets = await evaluate('window.piHintFixtureState().targets')
      const generation = JSON.stringify(targets)
      await key('f')
      const prepared = await waitFor(
        `(() => {
          const changed = JSON.stringify(window.piHintFixtureState().targets) !== ${JSON.stringify(generation)};
          const label = ${link}?.getAttribute('data-hint-key');
          return changed ? {invalidated:true} : label ? {label} : null;
        })()`,
        'native link hint or observed presentation invalidation',
      )
      await evaluate(
        'new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))',
      )
      const current = await evaluate('window.piHintFixtureState().targets')
      if (prepared.invalidated || JSON.stringify(current) !== generation) {
        await cancel()
        continue
      }
      const label = await evaluate(`${link}?.getAttribute('data-hint-key')`)
      assert.equal(label, prepared.label, 'unchanged native hint request disappeared')
      const labels = await evaluate(
        `Array.from(document.querySelectorAll('[data-hint-target]')).map(e=>e.getAttribute('data-hint-target'))`,
      )
      assert(
        !labels.some((label) => /allow this tool|Yes|No\./.test(label)),
        'native-looking prose became a target',
      )
      return label
    }
    throw new Error('native hint preparation repeatedly changed presentation')
  }
  const cancel = async () => {
    await key('Escape')
    await waitFor(`!document.querySelector('[data-host-hints]')`, 'cancel hints')
  }
  const captureFrame = async () => {
    const image = await evaluate(`window.holi.trpc({path:'fixture.capture'}).then(r=>r.data)`)
    const bytes = Buffer.from(image, 'base64')
    assert(bytes.length > 100, 'native capture was empty')
    frames.push({ at: Date.now(), bytes })
    return bytes
  }
  const snapshot = async (name) => {
    await writeFile(join(evidence, `${name}.png`), await captureFrame())
  }
  await cdp('Page.enable')
  await cdp('Runtime.enable')
  await waitFor('typeof window.piHintFixture === "function"', 'production terminal fixture')
  for (let n = 0; n < 100 && !geometry; n++) await delay(100)
  assert(geometry, 'real terminal geometry missing')
  const initialGeometry = { ...geometry }
  native = await runPiNativeTuiFixture({
    signal: lifecycle.abortSignal,
    onRuntime: async (runtime) => {
      inventory.native = runtime
      inventory.nativePid = runtime.launches.at(-1)?.nativePid
      inventory.nativeGroup = runtime.launches.at(-1)?.anchorPid
      inventory.nativePids = runtime.launches.map((launch) => launch.nativePid)
      inventory.nativeGroups = runtime.launches.map((launch) => launch.anchorPid)
      for (const port of runtime.listenerPorts)
        if (!inventory.listenerPorts.includes(port)) inventory.listenerPorts.push(port)
      await recordInventory()
    },
    bin,
    expectedVersion,
    artifactDirectory: join(evidence, 'producer'),
    timeout: 180000,
    terminalSize: { columns: initialGeometry.cols, rows: initialGeometry.rows },
    observeTerminal: async (handle) => {
      terminal = handle
      for (const path of ['surface', 'agents']) {
        await evaluate(`window.piHintFixture({path:${JSON.stringify(path)}})`)
        if (path === 'agents')
          await waitFor(
            `!!document.querySelector('[data-agents-main="session"] [data-session-terminal]')`,
            'actual second caller',
          )
        for (const theme of ['light', 'dark']) {
          await evaluate(`window.piHintFixture({theme:${JSON.stringify(theme)}})`)
          const label = await hints()
          await snapshot(`${path}-${theme}`)
          const baseline = await proof()
          const before = baseline.opened.length
          for (const character of label) await key(character)
          await waitFor(
            `window.holi.trpc({path:'fixture.proof'}).then(r=>r.data.opened.length===${before + 1})`,
            'original modifier-sensitive activation callback',
          )
          const activated = await proof()
          assert.equal(activated.opened.at(-1), 'https://example.invalid/fixture')
          assert.deepEqual(
            activated.writes,
            baseline.writes,
            'hint keys leaked into native PTY input',
          )
          await snapshot(`${path}-${theme}-activated`)
          cases.push({ path, theme, action: 'native-link-activation', status: 'pass' })
        }
      }
      await evaluate(`window.piHintFixture({path:'surface'})`)
      const mutations = [
        [
          'provider',
          `window.piHintFixture({provider:'claude'});window.piHintFixture({provider:'pi'})`,
        ],
        [
          'ownership',
          `window.piHintFixture({owner:null});window.piHintFixture({owner:'native-pi-hint-session'})`,
        ],
        [
          'account',
          `window.piHintFixture({account:'other'});window.piHintFixture({account:'isolated-native-fixture'})`,
        ],
        [
          'vault',
          `window.piHintFixture({remote:'other/vault'});window.piHintFixture({remote:'native-fixture/pi-links'})`,
        ],
      ]
      for (const [name, mutation] of mutations) {
        const label = await hints(),
          before = (await proof()).opened.length
        await evaluate(mutation)
        for (const character of label) await key(character)
        assert.equal(
          (await proof()).opened.length,
          before,
          `${name} A-to-B-to-A activated stale target`,
        )
        await cancel()
        cases.push({ action: `${name}-a-b-a-rejected`, status: 'pass' })
      }
      for (const path of ['surface', 'agents']) {
        await evaluate(`window.piHintFixture({path:'surface'})`)
        if (path === 'agents') {
          await evaluate(`window.piHintFixture({path:'agents'})`)
          await waitFor(
            `!!document.querySelector('[data-agents-main="session"] [data-session-terminal]')`,
            'account transition caller',
          )
        }
        for (const theme of ['light', 'dark']) {
          await evaluate(
            `window.piHintFixture({theme:${JSON.stringify(theme)},account:'isolated-native-fixture'})`,
          )
          const originalUrl = 'https://example.invalid/fixture'
          const startingProof = await proof()
          const before = startingProof.opened.length
          const retained = await hints()
          const inputBaseline = async () => {
            await evaluate(
              'new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))',
            )
            await inputQueue
            return proof()
          }
          const observe = async (stage, account, beforeInput) => {
            const state = await evaluate('window.piHintFixtureState()')
            const committedAccount = await evaluate(
              `document.querySelector('[data-fixture-account]')?.getAttribute('data-fixture-account')`,
            )
            assert.equal(committedAccount, account)
            assert.equal(state.account?.login, account)
            const terminalState = state.terminals?.[0]
            assert(terminalState?.id && terminalState.launchedFor === state.sessions?.[0]?.id)
            assert.equal(handle.nativeExit, undefined)
            assert.equal(handle.failure, undefined)
            const ps = spawnSync(
              '/bin/ps',
              ['-o', 'ppid=,pgid=,lstart=,command=', '-p', String(handle.nativePid)],
              { encoding: 'utf8', env: { ...process.env, LC_ALL: 'C' } },
            )
            assert.equal(ps.status, 0)
            const match = ps.stdout
              .trim()
              .match(
                /^(\d+)\s+(\d+)\s+([A-Za-z]{3}\s+[A-Za-z]{3}\s+\d{1,2}\s+\d{2}:\d{2}:\d{2}\s+\d{4})\s+(.+)$/,
              )
            assert(match && match[3] && match[4])
            const ownership = {
              pid: handle.nativePid,
              ppid: Number(match[1]),
              pgid: Number(match[2]),
              start: match[3],
              command: match[4],
              alive: true,
            }
            const currentProof = await proof()
            assert.deepEqual(currentProof.writes, beforeInput.writes, 'hint key leaked to PTY')
            return {
              stage,
              account,
              sessionId: state.sessions[0].id,
              terminalId: terminalState.id,
              native: ownership,
              opened: currentProof.opened.slice(before),
              writesBefore: beforeInput.writes,
              writes: currentProof.writes,
            }
          }
          await snapshot(`account-${path}-${theme}-remembered-a`)
          const observations = [
            await observe('initial-a', 'isolated-native-fixture', await inputBaseline()),
          ]
          await evaluate(`window.piHintFixture({account:'other'})`)
          await waitFor(
            `document.querySelector('[data-fixture-account]')?.getAttribute('data-fixture-account')==='other'`,
            'account B presentation observed',
          )
          await snapshot(`account-${path}-${theme}-observed-b`)
          const beforeBInput = await inputBaseline()
          for (const character of retained) await key(character)
          assert.equal((await proof()).opened.length, before, 'stale A hint opened under B')
          observations.push(await observe('rejected-b', 'other', beforeBInput))
          await snapshot(`account-${path}-${theme}-b-rejected`)
          await evaluate(`window.piHintFixture({account:'isolated-native-fixture'})`)
          await waitFor(
            `document.querySelector('[data-fixture-account]')?.getAttribute('data-fixture-account')==='isolated-native-fixture'&&window.piHintFixtureState().targets.length>0`,
            'account A presentation observed again',
          )
          const beforeRestoredInput = await inputBaseline()
          for (const character of retained) await key(character)
          assert.equal((await proof()).opened.length, before, 'retained A hint revived on return')
          observations.push(
            await observe('rejected-restored-a', 'isolated-native-fixture', beforeRestoredInput),
          )
          await snapshot(`account-${path}-${theme}-a-return-rejected`)
          const fresh = await hints()
          await snapshot(`account-${path}-${theme}-fresh-presentation`)
          const beforeFreshInput = await inputBaseline()
          for (const character of fresh) await key(character)
          await waitFor(
            `window.holi.trpc({path:'fixture.proof'}).then(r=>r.data.opened.length===${before + 1})`,
            'fresh URL callback settlement',
          )
          const activated = await proof()
          assert.equal(activated.opened.length, before + 1)
          assert.equal(activated.opened.at(-1), originalUrl)
          assert.deepEqual(
            activated.writes,
            beforeFreshInput.writes,
            'fresh hint key leaked to PTY',
          )
          observations.push(
            await observe('fresh-activation', 'isolated-native-fixture', beforeFreshInput),
          )
          await snapshot(`account-${path}-${theme}-fresh-activated`)
          cases.push({
            path,
            theme,
            action: 'account-a-b-a-fresh-activation',
            status: 'pass',
            stages: observations,
          })
        }
      }
      await evaluate(`window.piHintFixture({path:'surface'})`)
      validateAccountTransitionReceipts(
        cases.filter((entry) => entry.action === 'account-a-b-a-fresh-activation'),
      )
      const pointerCases = []
      for (const path of ['surface', 'agents']) {
        for (const theme of ['light', 'dark']) {
          await evaluate(
            `window.piHintFixture({path:${JSON.stringify(path)},theme:${JSON.stringify(theme)},account:'isolated-native-fixture',remote:'native-fixture/pi-links',provider:'pi',owner:'native-pi-hint-session',visible:true})`,
          )
          if (path === 'agents')
            await waitFor(
              `!!document.querySelector('[data-agents-main="session"] [data-session-terminal]')`,
              'Pi pointer caller',
            )
          await hints()
          await cancel()
          await evaluate(`document.querySelector('.xterm-helper-textarea').focus()`)
          const pointerTarget = () =>
            evaluate(`(() => {
              const state = window.piHintFixtureState()
              const target = state.targets.find(item => item.label === 'https://example.invalid/fixture')
              if (!target) return null
              const hit = document.elementFromPoint(target.x, target.y)
              const terminal = hit?.closest('[data-session-terminal]')
              if (!terminal || !hit.closest('.xterm-screen')) return null
              const rect = terminal.getBoundingClientRect()
              return {
                x: target.x,
                y: target.y,
                token: target.token,
                bounds: { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom },
                displayed: {
                  path: document.querySelector('[data-agents-main="session"]') ? 'agents' : 'surface',
                  theme: document.documentElement.dataset.theme,
                  account: state.account?.login,
                  remote: state.remote,
                  provider: state.sessions[0]?.provider,
                  sessionId: state.sessions[0]?.id,
                  terminalId: terminal.getAttribute('data-session-terminal'),
                  launchedFor: state.terminals[0]?.launchedFor,
                },
              }
            })()`)
          const target = await pointerTarget()
          assert(target, 'Fresh Pi terminal URL geometry missing')
          const identity = async () => {
            const ps = spawnSync(
              '/bin/ps',
              ['-o', 'ppid=,pgid=,lstart=,command=', '-p', String(handle.nativePid)],
              { encoding: 'utf8', env: { ...process.env, LC_ALL: 'C' } },
            )
            assert.equal(ps.status, 0)
            const match = ps.stdout
              .trim()
              .match(
                /^(\d+)\s+(\d+)\s+([A-Za-z]{3}\s+[A-Za-z]{3}\s+\d{1,2}\s+\d{2}:\d{2}:\d{2}\s+\d{4})\s+(.+)$/,
              )
            assert(match)
            return {
              pid: handle.nativePid,
              ppid: Number(match[1]),
              pgid: Number(match[2]),
              start: match[3],
              command: match[4],
              alive: true,
            }
          }
          const native = await identity()
          const activations = []
          for (const modifier of ['none', 'meta']) {
            const fresh = await pointerTarget()
            assert.deepEqual(fresh, target, 'Pi pointer target or display owner changed')
            const before = await proof()
            const nativeBefore = await identity()
            const observationsBefore = await evaluate('window.piHintObservePointer()')
            const modifiers = modifier === 'meta' ? 4 : 0
            await cdp('Input.dispatchMouseEvent', {
              type: 'mouseMoved',
              x: fresh.x,
              y: fresh.y,
            })
            await cdp('Input.dispatchMouseEvent', {
              type: 'mousePressed',
              x: fresh.x,
              y: fresh.y,
              button: 'left',
              clickCount: 1,
              modifiers,
            })
            await cdp('Input.dispatchMouseEvent', {
              type: 'mouseReleased',
              x: fresh.x,
              y: fresh.y,
              button: 'left',
              clickCount: 1,
              modifiers,
            })
            await delay(250)
            const after = await proof()
            const observations = await evaluate('window.piHintObservePointer()')
            const nativeAfter = await identity()
            assert.deepEqual(nativeAfter, nativeBefore, 'Pi native process identity changed')
            assert.equal(
              observations.length,
              1,
              'Expected one trusted Pi terminal pointer observation',
            )
            const event = observations[0]
            const afterTarget = await pointerTarget()
            assert.deepEqual(afterTarget, fresh, 'Pi pointer changed terminal display')
            activations.push({
              ...event,
              modifier,
              bounds: fresh.bounds,
              target: { x: fresh.x, y: fresh.y, token: fresh.token },
              displayedBefore: fresh.displayed,
              displayedAfter: afterTarget.displayed,
              opened: after.opened.slice(before.opened.length),
              callbackCount: after.opened.length - before.opened.length,
              writesBefore: before.writes,
              writes: after.writes,
              nativeBefore,
              nativeAfter,
              observationsBefore,
              observations,
            })
            assert.equal(event.trusted, true)
            assert.equal(event.button, 0)
            assert.equal(event.metaKey, modifier === 'meta')
            assert.deepEqual(after.writes, before.writes, 'Pi pointer leaked into PTY input')
            assert.deepEqual(
              activations.at(-1).opened,
              modifier === 'meta' ? ['https://example.invalid/fixture'] : [],
            )
            await snapshot(`pointer-${path}-${theme}-${modifier}`)
          }
          pointerCases.push({
            ...target.displayed,
            action: 'terminal-pointer-activation',
            status: 'pass',
            native,
            activations,
          })
        }
      }
      validatePointerActivationReceipts(pointerCases)
      cases.push(...pointerCases)
      await writeFile(join(evidence, 'pointer-cases.json'), JSON.stringify(pointerCases, null, 2))
      let label = await hints(),
        before = (await proof()).opened.length
      await evaluate(`window.piHintFixture({visible:false})`)
      await waitFor(`!!document.querySelector('[hidden]')`, 'hidden terminal')
      for (const character of label) await key(character)
      assert.equal((await proof()).opened.length, before)
      await evaluate(`window.piHintFixture({visible:true})`)
      await cancel()
      cases.push({ action: 'hidden-target-rejected', status: 'pass' })
      label = await hints()
      before = (await proof()).opened.length
      const outputBefore = handle.output.length
      await handle.write('f')
      for (let n = 0; n < 100 && handle.output.length === outputBefore; n++) await delay(20)
      assert(handle.output.length > outputBefore, 'real native redraw missing')
      await waitFor(
        `window.holi.trpc({path:'fixture.proof'}).then(r=>r.data.offset>${outputBefore})`,
        'native redraw admitted by renderer bridge',
      )
      for (const character of label) await key(character)
      assert.equal((await proof()).opened.length, before)
      await cancel()
      await handle.write('\u007f')
      cases.push({ action: 'live-native-output-invalidates', status: 'pass' })
      await evaluate(`document.querySelector('.xterm-helper-textarea').focus()`)
      const writesBefore = (await proof()).writes.length
      await key('f')
      await waitFor(
        `window.holi.trpc({path:'fixture.proof'}).then(r=>r.data.writes.slice(${writesBefore}).includes('f'))`,
        'plain f preserved as native PTY input',
      )
      await key('c', 2)
      await waitFor(
        `window.holi.trpc({path:'fixture.proof'}).then(r=>r.data.writes.slice(${writesBefore}).includes('\\u0003'))`,
        'native Ctrl+C input preserved',
      )
      await inputQueue
      await cancel()
      cases.push({ action: 'plain-f-passthrough', status: 'pass' })
      await snapshot('native-input')
      const receipt = await proof()
      const renderer = await evaluate('window.piHintFixtureState()')
      const keyEvents = renderer.hintEvents.filter((event) => event.kind === 'keydown')
      assert(keyEvents.length > 0 && keyEvents.every((event) => event.trusted === true))
      assert.equal(receipt.native.visible, false, 'native window became visible')
      assert.equal(receipt.native.focused, false, 'native window received focus')
      assert.deepEqual(receipt.native.events, [], 'native window activation was observed')
      await writeFile(
        join(evidence, 'renderer-proof.json'),
        JSON.stringify({ initialGeometry, ...receipt, cases, inputs, renderer }, null, 2),
      )
      return {
        renderer:
          'production AgentSurface and AgentsView SessionTerminal with production preload and agentEvents',
        cases,
        initialGeometry,
        opened: receipt.opened,
        nativeInput: inputs,
        externalNavigation: 'recorded callback only; no browser launch or URL request',
        producerResize:
          'initial native PTY uses measured renderer geometry; dynamic producer resizing not exercised',
      }
    },
  })
  assert.equal(native.outcome, 'pass', native.detail)
  assert.equal(native.source.dirty, false, 'acceptance requires a committed feature state')
  outcome = 'pass'
} catch (caught) {
  error = caught
  console.error(caught)
} finally {
  quitting = true
  if (!lifecycle.abortSignal.aborted && client) {
    await lifecycle
      .run(() =>
        client.call('Runtime.evaluate', {
          expression: `window.holi.trpc({path:'fixture.quit'})`,
          awaitPromise: true,
        }),
      )
      .catch(() => {})
  }
  client?.close()
  try {
    ws?.close()
  } catch (caught) {
    outcome = 'unverified'
    error ??= caught
  }
  bridge.closeAllConnections()
  if (bridge.listening) await new Promise((resolve) => bridge.close(resolve))
  try {
    if (child) shutdown = await lifecycle.stop(child, { grace: !lifecycle.abortSignal.aborted })
  } catch (caught) {
    outcome = 'unverified'
    error ??= caught
  }
  try {
    if (frames.length && !lifecycle.abortSignal.aborted) {
      const lines = ['ffconcat version 1.0']
      for (let n = 0; n < frames.length; n++) {
        const file = join(root, 'frames', `${n}.png`)
        await writeFile(file, frames[n].bytes)
        lines.push(
          `file '${file}'`,
          `duration ${Math.max(0.04, ((frames[n + 1]?.at ?? frames[n].at + 250) - frames[n].at) / 1000)}`,
        )
      }
      await writeFile(join(root, 'frames.ffconcat'), lines.join('\n'))
      const encoder = lifecycle.start(
        'ffmpeg',
        [
          '-hide_banner',
          '-loglevel',
          'error',
          '-f',
          'concat',
          '-safe',
          '0',
          '-i',
          join(root, 'frames.ffconcat'),
          '-vf',
          'fps=12,format=yuv420p',
          '-movflags',
          '+faststart',
          join(evidence, 'interaction.mp4'),
        ],
        { stdio: ['ignore', 'ignore', 'pipe'], detached: true },
      )
      let encodingError = ''
      encoder.stderr.on('data', (bytes) => {
        encodingError = (encodingError + bytes).slice(-8192)
      })
      inventory.encoderPid = encoder.pid
      inventory.encoderGroup = encoder.pid
      await recordInventory()
      const rendered = await lifecycle.run(() => lifecycle.wait(encoder, 60000))
      if (rendered?.code === 0 && (await readFile(join(evidence, 'interaction.mp4'))).length > 1000)
        video = {
          file: 'interaction.mp4',
          sha256: createHash('sha256')
            .update(await readFile(join(evidence, 'interaction.mp4')))
            .digest('hex'),
        }
      else {
        outcome = 'unverified'
        error ??= new Error(`interaction encoding failed: ${encodingError}`)
      }
    }
  } catch (caught) {
    outcome = 'unverified'
    error ??= caught
  }
  if (outcome === 'pass' && !video) {
    outcome = 'unverified'
    error ??= new Error('required native interaction video missing or empty')
  }
  try {
    await writeFile(join(evidence, 'electron.log'), log)
  } catch (caught) {
    outcome = 'unverified'
    error ??= caught
  }
  let drainage
  try {
    await lifecycle.finish({
      verify: async () => {
        drainage = await verifyPiLinkSmokeDrainage({
          root,
          native,
          inventory,
          bridgeClosed: !bridge.listening,
        })
      },
      admit: async () => {
        if (outcome === 'pass' && shutdown?.code !== 0)
          throw new Error('Electron cleanup was not confirmed')
      },
    })
  } catch (caught) {
    outcome = 'unverified'
    error ??= caught
  }
  const scratchRemoved = await realpath(root).then(
    () => false,
    (caught) => caught.code === 'ENOENT',
  )
  if (lifecycle.signal) outcome = 'cancelled'
  if (!scratchRemoved && outcome === 'pass') outcome = 'unverified'
  inventory.cleanup = {
    ...drainage,
    electron: shutdown,
    bridgeClosed: !bridge.listening,
    scratchRemoved,
  }
  await recordInventory()
  await writeFile(
    join(evidence, 'result.json'),
    JSON.stringify(
      {
        outcome,
        detail: error?.message,
        nativeOutcome: native?.outcome,
        cases,
        video,
        cleanup: inventory.cleanup,
        ...(lifecycle.signal ? { signal: lifecycle.signal } : {}),
      },
      null,
      2,
    ),
  )
  lifecycle.dispose()
}
if (outcome !== 'pass')
  process.exitCode = lifecycle.signal === 'SIGINT' ? 130 : lifecycle.signal === 'SIGTERM' ? 143 : 1
console.log(JSON.stringify({ outcome, evidence, cases: cases.length }))
