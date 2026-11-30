import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { access, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { externalizeDepsPlugin } from 'electron-vite'
import { createCdpClient } from './native-smoke-cdp.mjs'

// This phase covers real-shell Mail composers and their native fields/body.
// Input travels through CDP, not a physical keyboard or the OS event queue.
const desktop = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const require = createRequire(import.meta.url)
const pause = (ms) => new Promise((done) => setTimeout(done, ms))
const temporary = await realpath(tmpdir())
let evidence
if (process.argv[2]) {
  const requested = resolve(process.argv[2])
  const parent = await realpath(dirname(requested))
  assert(
    parent === temporary || parent.startsWith(temporary + sep),
    'Evidence must be in a fresh temporary directory',
  )
  evidence = join(parent, requested.slice(dirname(requested).length + 1))
  // Refuse existing directories, including symlinks and their existing files.
  await mkdir(evidence)
} else evidence = await mkdtemp(join(temporary, 'holi-600-evidence-'))
const root = await mkdtemp(join(temporary, 'holi-600-shell-'))
let child, socket, cdp, page, target, closed
let exited = false
let log = ''
let failure, stopSignal, exitStatus
let forcedTermination = false
let processGroupGone = true
let rootRemoved = false
let trustedBackspaceNoop = false
const cases = []
const saves = []
const readState = async () => JSON.parse(await readFile(join(evidence, 'main-state.json'), 'utf8'))
function checkCancellation() {
  if (stopSignal) throw new Error(`Interrupted by ${stopSignal}`)
}
function onSignal(signal) {
  stopSignal = signal
  if (child?.pid && !exited) signalGroup('SIGTERM')
}
process.on('SIGINT', onSignal)
process.on('SIGTERM', onSignal)

async function waitFor(predicate, label) {
  const deadline = Date.now() + 20_000
  while (Date.now() < deadline) {
    checkCancellation()
    if (exited) throw new Error(`Electron exited while waiting for ${label}\n${log}`)
    const value = await predicate()
    if (value) return value
    await pause(60)
  }
  throw new Error(`Timed out waiting for ${label}`)
}

async function click(expression) {
  const point = await page.evaluate(`(() => {
    const node = ${expression};
    if (!node) throw new Error('Missing click target');
    node.scrollIntoView({block:'center'});
    const r = node.getBoundingClientRect();
    if (!r.width || !r.height) throw new Error('Hidden click target');
    return {x:r.x+r.width/2,y:r.y+r.height/2};
  })()`)
  for (const type of ['mousePressed', 'mouseReleased'])
    await page.call('Input.dispatchMouseEvent', { type, ...point, button: 'left', clickCount: 1 })
}

async function key(key, code, virtual, text) {
  const shiftedAt = key === '@'
  const fields = {
    key: shiftedAt ? '2' : key,
    code: shiftedAt ? 'Digit2' : code,
    windowsVirtualKeyCode: shiftedAt ? 50 : virtual,
    nativeVirtualKeyCode: shiftedAt ? 50 : virtual,
    ...(shiftedAt ? { modifiers: 8 } : {}),
  }
  await page.call('Input.dispatchKeyEvent', {
    type: 'keyDown',
    ...fields,
    ...(text ? { text, unmodifiedText: shiftedAt ? '2' : text } : {}),
  })
  await page.call('Input.dispatchKeyEvent', { type: 'keyUp', ...fields })
}

async function checkMessage(vim) {
  const selector = '.cm-content[aria-label="Message"]'
  await click(`document.querySelector(${JSON.stringify(selector)})`)
  assert.equal(await page.evaluate(`document.activeElement?.getAttribute('aria-label')`), 'Message')
  assert.equal(
    await page.evaluate(`document.querySelector(${JSON.stringify(selector)}).textContent`),
    '',
  )
  assert.equal(await page.evaluate(`!!document.querySelector('[data-testid="vim-mode"]')`), vim)
  if (vim) {
    await key('i', 'KeyI', 73, 'i')
    await waitFor(
      () =>
        page.evaluate(`document.querySelector('[data-testid="vim-mode"]')?.innerText === 'INSERT'`),
      'Vim insert mode in the mail body',
    )
  }
  await page.evaluate('window.__backspaceProof.events.length = 0')
  for (const ch of 'abc')
    await key(ch, `Key${ch.toUpperCase()}`, ch.toUpperCase().charCodeAt(0), ch)
  const value = () =>
    page.evaluate(`document.querySelector(${JSON.stringify(selector)}).textContent`)
  const before = await value()
  assert.equal(before, 'abc', 'Message must be an actual focused CodeMirror document')
  await key('Backspace', 'Backspace', 8)
  await pause(250)
  const immediate = await value()
  if (immediate === before) {
    trustedBackspaceNoop = true
    throw new Error('Trusted Backspace produced no content change in the Message editor')
  }
  await waitFor(async () => (await value()) === 'ab', 'Message Backspace deletion')
  await pause(60)
  const after = await value()
  const events = await page.evaluate('window.__backspaceProof.events.splice(0)')
  const downs = events.filter((event) => event.type === 'keydown')
  assert.equal(downs.length, 1)
  assert.equal(downs[0].key, 'Backspace')
  assert.equal(downs[0].label, 'Message')
  assert.equal(downs[0].trusted, true)
  // CodeMirror may handle Backspace in its keymap without emitting an
  // uncancelled native beforeinput. The acceptance signal is the content.
  cases.push({
    vim,
    route: 'Mail → Compose new email → Markdown body',
    label: 'Message',
    before,
    after,
    events,
  })
  await writeFile(join(evidence, 'cases.json'), JSON.stringify(cases, null, 2))
  console.log(`PASS vim=${vim} Message: abc → ab`)
}

async function checkField(vim, label, route = 'Mail → Compose new email') {
  const selector = `input[aria-label="${label}"]`
  await click(`document.querySelector(${JSON.stringify(selector)})`)
  assert.equal(await page.evaluate(`document.activeElement?.getAttribute('aria-label')`), label)
  assert.equal(await page.evaluate(`document.querySelector(${JSON.stringify(selector)}).value`), '')
  if (vim) {
    await waitFor(
      () => page.evaluate(`!!document.querySelector('[aria-label="Vim insert mode"]')`),
      `${label}: Vim insert mode`,
    )
  } else {
    assert.equal(
      await page.evaluate(`!!document.querySelector('[aria-label="Vim insert mode"]')`),
      false,
    )
  }
  await page.evaluate('window.__backspaceProof.events.length = 0')
  for (const ch of 'abc')
    await key(ch, `Key${ch.toUpperCase()}`, ch.toUpperCase().charCodeAt(0), ch)
  const value = () => page.evaluate(`document.querySelector(${JSON.stringify(selector)}).value`)
  const before = await value()
  assert.equal(before, 'abc', `${label}: native typing must reach the focused field`)
  await key('Backspace', 'Backspace', 8)
  await pause(250)
  const immediate = await value()
  if (immediate === before) {
    trustedBackspaceNoop = true
    throw new Error(`Trusted Backspace produced no content change in ${label}`)
  }
  await waitFor(async () => (await value()) === 'ab', `${label}: Backspace deletion`)
  await pause(60) // Let passive, post-dispatch event samples settle.
  const after = await value()
  const events = await page.evaluate('window.__backspaceProof.events.splice(0)')
  const downs = events.filter((event) => event.type === 'keydown')
  assert.equal(downs.length, 1)
  assert.equal(downs[0].key, 'Backspace')
  assert.equal(downs[0].label, label)
  assert.equal(downs[0].trusted, true)
  assert.equal(downs[0].prevented, false)
  assert(
    events.some(
      (event) =>
        event.type === 'beforeinput' &&
        event.inputType === 'deleteContentBackward' &&
        event.trusted &&
        !event.prevented,
    ),
  )
  cases.push({ vim, route, label, before, after, events })
  await writeFile(join(evidence, 'cases.json'), JSON.stringify(cases, null, 2))
  console.log(`PASS vim=${vim} ${label}: abc → ab`)
}

function signalGroup(signal) {
  try {
    process.kill(-child.pid, signal)
  } catch (error) {
    if (error.code !== 'ESRCH') throw error
  }
}

try {
  checkCancellation()
  const electron = process.env.ELECTRON_EXECUTABLE || require('electron')
  await access(electron)
  const sources = [
    'src/renderer/index.html',
    'src/renderer/src/main.tsx',
    'src/preload/index.ts',
    'src/main/menu.ts',
    'src/plugins/google/renderer/mail-composer.tsx',
    'src/plugins/google/renderer/chip-input.tsx',
    'src/renderer/src/editor/extensions.ts',
    'src/renderer/src/editor/vim.ts',
    'scripts/backspace-shell-smoke-main.ts',
    'scripts/run-backspace-shell-smoke.mjs',
  ]
  const hashes = Object.fromEntries(
    await Promise.all(
      sources.map(async (path) => [
        path,
        createHash('sha256')
          .update(await readFile(join(desktop, path)))
          .digest('hex'),
      ]),
    ),
  )
  await writeFile(
    join(evidence, 'scope.json'),
    JSON.stringify(
      {
        input: 'trusted CDP Input.dispatchKeyEvent',
        rendererEntry: 'src/renderer/src/main.tsx',
        rendererHtml: 'src/renderer/index.html',
        preload: 'src/preload/index.ts',
        menu: 'src/main/menu.ts',
        data: 'synthetic main-side IPC fixtures',
        fields: ['Subject', 'To', 'Cc', 'Bcc', 'Message body'],
        routes: ['Mail → Compose new email → Cc/Bcc and markdown body'],
        vim: [false, true],
        remaining: [
          'resumed-draft navigation',
          'inline reply navigation',
          'rich notes',
          'plain/code editors',
          'Markdown source and structural deletion',
          'native inputs outside the composer',
          'shell dialogs and hint-open/cancel/focus-return transitions',
          'physical-keyboard/OS routing',
        ],
        hashes,
      },
      null,
      2,
    ),
  )
  await build({
    configFile: false,
    root: join(desktop, 'src/renderer'),
    base: './',
    resolve: { alias: { '@': join(desktop, 'src/renderer/src') } },
    plugins: [react(), tailwindcss()],
    build: {
      target: 'chrome140',
      outDir: join(root, 'renderer'),
      rollupOptions: { input: join(desktop, 'src/renderer/index.html') },
    },
  })
  for (const [input, name] of [
    ['scripts/backspace-shell-smoke-main.ts', 'main.cjs'],
    ['src/preload/index.ts', 'preload.cjs'],
  ]) {
    checkCancellation()
    await build({
      configFile: false,
      root: desktop,
      plugins: [externalizeDepsPlugin({ exclude: ['@holi/shared'] })],
      build: {
        ssr: true,
        target: 'node24',
        outDir: root,
        emptyOutDir: false,
        rollupOptions: {
          input: join(desktop, input),
          external: ['electron'],
          output: {
            format: 'cjs',
            entryFileNames: name,
            ...(name === 'main.cjs'
              ? {
                  banner: `module.paths.unshift(${JSON.stringify(join(desktop, 'node_modules'))});`,
                }
              : {}),
          },
        },
      },
    })
  }
  await writeFile(
    join(root, 'package.json'),
    JSON.stringify({ name: 'holi-600-private-smoke', main: 'main.cjs' }),
  )
  const home = join(root, 'home')
  await mkdir(home)
  checkCancellation()
  // No inherited provider credentials, Node hooks, proxy settings or real HOME.
  child = spawn(
    electron,
    [root, '--remote-debugging-address=127.0.0.1', '--remote-debugging-port=0'],
    {
      detached: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: {
        PATH: process.env.PATH,
        HOME: home,
        TMPDIR: root,
        LANG: 'en_US.UTF-8',
        HOLI_600_ROOT: root,
        HOLI_600_EVIDENCE: evidence,
        HOLI_VAULT_ROOT: join(root, 'vaults'),
      },
    },
  )
  closed = new Promise((done) => {
    child.once('close', (code, signal) => {
      exited = true
      exitStatus = { code, signal }
      done(exitStatus)
    })
    child.once('error', (error) => {
      exited = true
      log += String(error)
      exitStatus = { error: String(error) }
      done(exitStatus)
    })
  })
  for (const stream of [child.stdout, child.stderr])
    stream.on('data', (data) => {
      log += data
      process.stdout.write(data)
    })
  const port = await waitFor(
    () => /DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//.exec(log)?.[1],
    'owned debugger port',
  )
  const get = (path) =>
    fetch(`http://127.0.0.1:${port}/${path}`, { signal: AbortSignal.timeout(3000) }).then(
      (response) => response.json(),
    )
  await waitFor(() => log.includes('HOLI_600_READY '), 'initial production document load')
  const version = await get('json/version')
  await writeFile(
    join(evidence, 'runtime.json'),
    JSON.stringify({ ...version, electronPid: child.pid, privateRoot: root }, null, 2),
  )
  socket = new WebSocket(version.webSocketDebuggerUrl)
  await new Promise((done, reject) => {
    const timer = setTimeout(() => reject(new Error('CDP connection timed out')), 10_000)
    socket.addEventListener(
      'open',
      () => {
        clearTimeout(timer)
        done()
      },
      { once: true },
    )
    socket.addEventListener(
      'error',
      (error) => {
        clearTimeout(timer)
        reject(error)
      },
      { once: true },
    )
  })
  cdp = createCdpClient(socket)
  target = await waitFor(
    async () =>
      (await get('json/list')).find(
        (item) => item.type === 'page' && item.url.startsWith('file://' + root),
      ),
    'production renderer target',
  )
  page = await cdp.attach(target.id)
  await page.call('Page.enable')
  await page.call('Runtime.enable')
  await page.call('Page.addScriptToEvaluateOnNewDocument', {
    source: `
    window.__backspaceProof = {events:[],errors:[]};
    for (const type of ['keydown','beforeinput','input','focusout']) window.addEventListener(type, event => {
      if (type === 'keydown' && event.key !== 'Backspace') return;
      const target = event.target;
      const record = {type,key:event.key,inputType:event.inputType,trusted:event.isTrusted,label:target.getAttribute?.('aria-label'),tag:target.tagName,before:target.value??target.textContent};
      window.__backspaceProof.events.push(record);
      setTimeout(() => {record.prevented=event.defaultPrevented;record.after=target.value??target.textContent}, 0);
    }, true);
    window.addEventListener('error', event => window.__backspaceProof.errors.push(event.message));
    window.addEventListener('unhandledrejection', event => window.__backspaceProof.errors.push(String(event.reason)));
  `,
  })
  for (const vim of [false, true]) {
    await page.evaluate(`localStorage.setItem('holi:vimCodeEditing', '${vim}')`)
    await page.call('Page.reload')
    await waitFor(
      () =>
        page.evaluate(
          `document.body?.innerText.includes('Backspace fixture') && !![...document.querySelectorAll('button')].find(node => node.innerText.trim()==='Mail' && node.getBoundingClientRect().width>0)`,
        ),
      'connected shell Mail route',
    )
    assert.equal(await page.evaluate(`localStorage.getItem('holi:vimCodeEditing')`), String(vim))
    await click(
      `[...document.querySelectorAll('button')].find(node => node.innerText.trim()==='Mail' && node.getBoundingClientRect().width>0)`,
    )
    await waitFor(
      () => page.evaluate(`!!document.querySelector('[aria-label="Compose new email"]')`),
      'Mail composition action',
    )
    await click(`document.querySelector('[aria-label="Compose new email"]')`)
    await waitFor(
      () => page.evaluate(`!!document.querySelector('input[aria-label="Subject"]')`),
      'standalone composer',
    )
    const baseline = (await readState()).saves.length
    await checkField(vim, 'Subject')
    // Keep Subject focused through production's two-second idle debounce.
    const saved = await waitFor(async () => {
      const state = await readState()
      return state.saves.length > baseline ? state.saves[baseline] : null
    }, `vim=${vim}: a fresh idle draft save`)
    assert.equal(
      await page.evaluate(`document.activeElement?.getAttribute('aria-label')`),
      'Subject',
    )
    assert.equal(
      await page.evaluate(
        `window.__backspaceProof.events.some(event => event.type==='focusout' && event.label==='Subject')`,
      ),
      false,
      'Subject must not blur before its idle save',
    )
    assert.deepEqual(saved.mail.to, [])
    assert.equal(saved.mail.subject, 'ab')
    assert.equal(saved.mail.body, '')
    assert.equal(saved.mail.html, '')
    saves.push({ vim, trigger: 'idle', ...saved })
    await key('x', 'KeyX', 88, 'x')
    assert.equal(
      await page.evaluate(`document.querySelector('input[aria-label="Subject"]').value`),
      'abx',
    )
    await checkField(vim, 'To')
    await page.evaluate(`document.querySelector('input[aria-label="To"]').setSelectionRange(0, 2)`)
    await key('Backspace', 'Backspace', 8)
    await waitFor(
      () => page.evaluate(`document.querySelector('input[aria-label="To"]').value === ''`),
      'To selection deletion',
    )
    await click(`document.querySelector('input[aria-label="To"]')`)
    for (const ch of 'person@example.test') {
      const code = /[a-z]/i.test(ch) ? `Key${ch.toUpperCase()}` : ch === '.' ? 'Period' : 'Digit2'
      const virtual = /[a-z]/i.test(ch) ? ch.toUpperCase().charCodeAt(0) : ch === '.' ? 190 : 50
      await key(ch, code, virtual, ch)
    }
    assert.equal(
      await page.evaluate(`document.querySelector('input[aria-label="To"]').value`),
      'person@example.test',
    )
    assert.equal(await page.evaluate(`document.querySelectorAll('[data-testid="chip"]').length`), 0)
    await key('Enter', 'Enter', 13)
    await waitFor(
      () =>
        page.evaluate(
          `document.querySelector('[data-testid="chip-name"]')?.textContent === 'person@example.test'`,
        ),
      'recipient chip commit',
    )
    assert.equal(await page.evaluate(`document.querySelector('input[aria-label="To"]').value`), '')
    await key('Backspace', 'Backspace', 8)
    await waitFor(
      () => page.evaluate(`document.querySelectorAll('[data-testid="chip"]').length === 0`),
      'empty recipient input removes selected chip',
    )
    cases.push({
      vim,
      route: 'Mail → Compose new email → To recipient chip',
      before: 'person@example.test',
      after: '',
    })
    await writeFile(join(evidence, 'cases.json'), JSON.stringify(cases, null, 2))
    const updated = await waitFor(async () => {
      const state = await readState()
      return state.saves.length > baseline + 1 ? state.saves[baseline + 1] : null
    }, `vim=${vim}: blur updates the existing draft`)
    assert.equal(updated.draftId, saved.draftId)
    assert.equal(updated.mail.subject, 'abx')
    assert.deepEqual(updated.mail.to, [])
    saves.push({ vim, trigger: 'blur', ...updated })

    await click(
      `[...document.querySelectorAll('button')].find(node => node.innerText.trim()==='Cc')`,
    )
    await waitFor(
      () => page.evaluate(`!!document.querySelector('input[aria-label="Cc"]')`),
      'Cc field',
    )
    await checkField(vim, 'Cc', 'Mail → Compose new email → Cc')
    await click(
      `[...document.querySelectorAll('button')].find(node => node.innerText.trim()==='Bcc')`,
    )
    await waitFor(
      () => page.evaluate(`!!document.querySelector('input[aria-label="Bcc"]')`),
      'Bcc field',
    )
    await checkField(vim, 'Bcc', 'Mail → Compose new email → Bcc')
    const bcc = 'input[aria-label="Bcc"]'
    await page.evaluate(`document.querySelector(${JSON.stringify(bcc)}).setSelectionRange(0, 2)`)
    assert.deepEqual(
      await page.evaluate(
        `(() => { const input=document.querySelector(${JSON.stringify(bcc)}); return [input.value,input.selectionStart,input.selectionEnd]; })()`,
      ),
      ['ab', 0, 2],
    )
    await key('Backspace', 'Backspace', 8)
    await waitFor(
      async () =>
        (await page.evaluate(`document.querySelector(${JSON.stringify(bcc)}).value`)) === '',
      'selected recipient text deletion',
    )
    cases.push({ vim, route: 'Mail → Compose new email → Bcc selection', before: 'ab', after: '' })
    if (vim) {
      await key('Escape', 'Escape', 27)
      await waitFor(
        () => page.evaluate(`!!document.querySelector('[aria-label="Vim normal mode"]')`),
        'Vim normal mode',
      )
      assert.equal(await page.evaluate(`document.activeElement?.getAttribute('aria-label')`), 'Bcc')
      await key('Backspace', 'Backspace', 8)
      assert.equal(await page.evaluate(`document.querySelector(${JSON.stringify(bcc)}).value`), '')
      cases.push({
        vim,
        route: 'Mail → Compose new email → Bcc Vim normal mode',
        before: '',
        after: '',
      })
    }
    await checkMessage(vim)
    const extended = await waitFor(async () => {
      const state = await readState()
      return state.saves.length > baseline + 2 ? state.saves[baseline + 2] : null
    }, `vim=${vim}: idle save after body edit`)
    assert.equal(extended.draftId, saved.draftId)
    assert.equal(extended.mail.subject, 'abx')
    assert.deepEqual(extended.mail.to, [])
    assert.equal(extended.mail.body, 'ab')
    saves.push({ vim, trigger: 'body idle', ...extended })
    await writeFile(join(evidence, 'saves.json'), JSON.stringify(saves, null, 2))
    assert.deepEqual(await page.evaluate('window.__backspaceProof.errors'), [])
    const shot = await page.call('Page.captureScreenshot', { format: 'png' })
    await writeFile(join(evidence, `vim-${vim}.png`), Buffer.from(shot.data, 'base64'))
    const state = await readState()
    assert.deepEqual(state.missing, [], 'Every consumed RPC must have a fixture contract')
    assert.deepEqual(state.errors, [], 'Renderer and IPC must remain error-free')
  }
} catch (error) {
  failure = error
  if (page) {
    try {
      await writeFile(
        join(evidence, 'failure-body.txt'),
        await page.evaluate('document.body?.innerText ?? ""'),
      )
      const shot = await page.call('Page.captureScreenshot', { format: 'png' })
      await writeFile(join(evidence, 'failure.png'), Buffer.from(shot.data, 'base64'))
    } catch {
      /* Preserve the original failure if the renderer has exited. */
    }
  }
} finally {
  try {
    if (cdp && target && !exited) {
      try {
        await cdp.call('Target.closeTarget', { targetId: target.id })
      } catch {
        /* Exit status and final state below decide shutdown success. */
      }
    }
    cdp?.close()
    socket?.close()
    if (child?.pid) {
      await Promise.race([closed, pause(2000)])
      if (!exited) {
        forcedTermination = true
        signalGroup('SIGTERM')
        await Promise.race([closed, pause(2000)])
      }
      const groupExists = () => {
        try {
          process.kill(-child.pid, 0)
          return true
        } catch (error) {
          if (error.code === 'ESRCH') return false
          throw error
        }
      }
      if (groupExists()) {
        forcedTermination = true
        signalGroup('SIGKILL')
      }
      if (!exited) await Promise.race([closed, pause(2000)])
      const deadline = Date.now() + 2000
      while (groupExists() && Date.now() < deadline) await pause(50)
      processGroupGone = !groupExists()
      assert(processGroupGone, 'Owned Electron process group must terminate')
      assert(exited, 'Electron exit must be observed')
      assert.deepEqual(exitStatus, { code: 0, signal: null }, 'Electron must shut down cleanly')
      assert.equal(forcedTermination, false, 'Successful evidence requires graceful shutdown')
      const state = await readState()
      assert.deepEqual(state.missing, [], 'Final IPC report must have no missing contracts')
      assert.deepEqual(state.errors, [], 'Final report must remain error-free through shutdown')
      assert.equal(
        state.saves.length,
        saves.length,
        'All draft saves must belong to measured iterations',
      )
    }
  } catch (error) {
    failure ??= error
  } finally {
    await writeFile(join(evidence, 'run.log'), log)
    if (processGroupGone) {
      await rm(root, { recursive: true, force: true })
      rootRemoved = true
    }
    process.off('SIGINT', onSignal)
    process.off('SIGTERM', onSignal)
  }
}
if (stopSignal) failure ??= new Error(`Interrupted by ${stopSignal}`)
await writeFile(
  join(evidence, 'result.json'),
  JSON.stringify(
    {
      status: failure ? 'failed' : 'passed',
      cases: cases.length,
      scope:
        'new standalone Mail composer fields/body plus chip, selection and Vim mode behavior; Vim off/on; idle and blur saves',
      remaining: [
        'resumed-draft and inline-reply routes',
        'rich notes, plain/code, Markdown-source and structural deletion',
        'native fields outside the composer',
        'enclosing-dialog and hint-open/cancel/focus-return transitions',
        'physical-keyboard/OS routing',
      ],
      input: 'trusted CDP',
      issueReproduced: trustedBackspaceNoop ? true : null,
      classification: trustedBackspaceNoop
        ? 'trusted-backspace-noop-observed'
        : failure
          ? 'harness-or-incomplete'
          : 'incomplete-investigation',
      ...(failure ? { message: String(failure) } : {}),
      cleanup: { exitStatus, forcedTermination, processGroupGone, rootRemoved },
    },
    null,
    2,
  ),
)
console.log(`Evidence: file://${evidence}`)
if (failure) throw failure
