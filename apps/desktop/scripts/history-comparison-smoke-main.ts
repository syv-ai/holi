import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { join } from 'node:path'
import { mkdir, writeFile } from 'node:fs/promises'
import { app, BrowserWindow, ipcMain, session } from 'electron'
import { compareRevisions } from '../src/main/vault/compare-revisions'

const exec = promisify(execFile)
const root = process.env.HOLI_HISTORY_ROOT!
const evidence = process.env.HOLI_HISTORY_EVIDENCE!
const vault = join(root, 'vault')
const remote = 'smoke/history-comparison'
const allowed = new Set([
  'history.list',
  'history.fileDiff',
  'history.compareRevisions',
  'github.fileContributors',
])
const denied: string[] = []
const errors: string[] = []
let windowRef: BrowserWindow | null = null
let frameIndex = 0
let frameWrite = Promise.resolve()
const frameManifest: { file: string; timestamp: number }[] = []
const frameDir = join(evidence, 'recording')
let collectingFrames = true
let recordingFinalization: Promise<void> | undefined
let finishing: Promise<void> | undefined

async function git(args: string[]) {
  const { stdout } = await exec('git', args, {
    cwd: vault,
    env: {
      ...process.env,
      GIT_CONFIG_GLOBAL: join(root, 'gitconfig'),
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_TERMINAL_PROMPT: '0',
    },
    maxBuffer: 1024 * 1024,
  })
  return stdout.trim()
}

async function history(path: string) {
  const raw = await git([
    'log',
    '--follow',
    '--format=%H%x00%aI%x00%an%x00%s',
    '--numstat',
    '--',
    path,
  ])
  return raw
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const [sha, date, author, subject] = line.split('\0')
      return { sha, date, author, subject, added: 0, removed: 0 }
    })
    .filter((row) => row.sha && /^[0-9a-f]{40,64}$/i.test(row.sha))
}

async function readFileAt(path: string, sha: string) {
  try {
    return await git(['show', `${sha}:${path}`])
  } catch {
    return ''
  }
}

async function dispatch(
  event: Electron.IpcMainInvokeEvent,
  op: { path: string; type: string; input: any },
) {
  if (!windowRef || windowRef.isDestroyed() || event.sender !== windowRef.webContents)
    throw new Error('Unauthorized smoke sender')
  if (op.type !== 'query' || !allowed.has(op.path))
    throw new Error(`Denied smoke RPC: ${op.type} ${op.path}`)
  const input = op.input ?? {}
  if (op.path === 'github.fileContributors') return { ok: true, data: [] }
  if (op.path === 'history.list') {
    assert.equal(typeof input.path, 'string')
    return { ok: true, data: await history(input.path) }
  }
  if (op.path === 'history.fileDiff') {
    assert.equal(typeof input.path, 'string')
    assert.match(input.sha, /^[0-9a-f]{40,64}$/i)
    const [parent] = (await git(['rev-list', '--parents', '-n', '1', input.sha]))
      .split(' ')
      .slice(1)
    return {
      ok: true,
      data: {
        before: parent ? await readFileAt(input.path, parent) : '',
        after: await readFileAt(input.path, input.sha),
      },
    }
  }
  if (op.path === 'history.compareRevisions') {
    assert.equal(input.remote, remote)
    const data = await compareRevisions(vault, input.path, input.before, input.after)
    return { ok: true, data }
  }
  throw new Error(`Denied smoke RPC: ${op.path}`)
}

ipcMain.handle('holi:trpc', dispatch)
async function finalizeRecording() {
  if (recordingFinalization) return recordingFinalization
  collectingFrames = false
  recordingFinalization = (async () => {
    try {
      await windowRef?.webContents.debugger.sendCommand('Page.stopScreencast')
    } catch (error) {
      errors.push(`screencast stop failed: ${String(error)}`)
    }
    await frameWrite.catch((error) => errors.push(`frame preservation failed: ${String(error)}`))
    await writeFile(join(frameDir, 'frames.json'), JSON.stringify(frameManifest, null, 2)).catch(
      (error) => errors.push(`frame manifest preservation failed: ${String(error)}`),
    )
  })()
  return recordingFinalization
}
function finish(exitCode: 0 | 1) {
  if (finishing) return finishing
  finishing = (async () => {
    await finalizeRecording()
    if (exitCode === 0) app.quit()
    else app.exit(1)
  })()
  return finishing
}
process.once('SIGTERM', () => {
  void finish(0)
})
async function run() {
  app.setName('Holi history comparison smoke')
  app.setPath('appData', join(root, 'app-data'))
  app.setPath('userData', join(root, 'user-data'))
  app.setPath('sessionData', join(root, 'session-data'))
  await app.whenReady()
  await mkdir(frameDir, { recursive: true })
  session.defaultSession.webRequest.onBeforeRequest((details, callback) => {
    if (/^(file|data|devtools):/.test(details.url)) return callback({})
    denied.push(details.url)
    callback({ cancel: true })
  })
  windowRef = new BrowserWindow({
    width: 1100,
    height: 820,
    show: true,
    webPreferences: {
      preload: join(root, 'preload.cjs'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
    },
  })
  const webContents = windowRef.webContents
  const phase = (name: string) => console.log(`[history-smoke:bootstrap] ${name}`)
  webContents.on('did-start-navigation', (_event, url, isInPlace, isMainFrame) =>
    phase(`did-start-navigation main=${isMainFrame} inPlace=${isInPlace} url=${url}`),
  )
  webContents.on('dom-ready', () => phase('dom-ready'))
  webContents.on('did-finish-load', () => phase('did-finish-load'))
  webContents.on('did-fail-load', (_event, code, description, url, isMainFrame) =>
    phase(`did-fail-load main=${isMainFrame} code=${code} description=${description} url=${url}`),
  )
  webContents.on('preload-error', (_event, path, error) =>
    phase(`preload-error path=${path} error=${error.message}`),
  )
  webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  webContents.on('will-navigate', (event) => event.preventDefault())
  webContents.on('console-message', (_event, level, message) => {
    if (level === 3) errors.push(message)
  })
  webContents.on('render-process-gone', (_event, details) => {
    phase(`render-process-gone reason=${details.reason} exitCode=${details.exitCode}`)
    errors.push(`renderer gone: ${details.reason}`)
  })
  windowRef.webContents.debugger.on('message', (_event, method, params: any) => {
    if (method !== 'Page.screencastFrame') return
    if (collectingFrames) {
      const name = `frame-${String(frameIndex++).padStart(6, '0')}.jpg`
      frameWrite = frameWrite
        .then(async () => {
          await writeFile(join(frameDir, name), Buffer.from(params.data, 'base64'))
          frameManifest.push({ file: name, timestamp: params.metadata.timestamp })
        })
        .catch((error: unknown) => {
          errors.push(`frame preservation failed: ${String(error)}`)
        })
    }
    void windowRef?.webContents.debugger
      .sendCommand('Page.screencastFrameAck', { sessionId: params.sessionId })
      .catch((error: unknown) => errors.push(`screencast acknowledgement failed: ${String(error)}`))
  })
  phase('window-created')
  webContents.debugger.attach('1.3')
  phase('debugger-attached')
  phase('loadFile:start')
  await windowRef.loadFile(join(root, 'renderer.html'))
  phase('loadFile:complete')
  phase('Page.enable:start')
  await webContents.debugger.sendCommand('Page.enable')
  phase('Page.enable:complete')
  phase('Page.startScreencast:start')
  await webContents.debugger.sendCommand('Page.startScreencast', {
    format: 'jpeg',
    quality: 75,
    maxWidth: 1100,
    maxHeight: 820,
    everyNthFrame: 2,
  })
  phase('Page.startScreencast:complete')
  void journey()
}

async function waitFor(expression: string, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (
      windowRef &&
      !windowRef.isDestroyed() &&
      (await windowRef.webContents.executeJavaScript(`Boolean(${expression})`))
    )
      return
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  throw new Error(`Timed out waiting for ${expression}`)
}

async function click(label: string) {
  const deadline = Date.now() + 10_000
  let target: { x: number; y: number } | undefined
  let candidateCount = 0
  while (!target && Date.now() < deadline) {
    if (!windowRef || windowRef.isDestroyed())
      throw new Error('History smoke window is unavailable')
    const result = await windowRef.webContents.executeJavaScript(
      `(()=>{const label=${JSON.stringify(label)};const candidates=label==='Archived file history'?[...document.querySelectorAll('section[aria-label="Archived file history"] button[aria-label="History"]')]:label==='History'?[...document.querySelectorAll('section[aria-label="File record detail"] button[aria-label="History"]')]:[...document.querySelectorAll('button,[role=button],[role=combobox],[role=option]')].filter(x=>x.getAttribute('aria-label')===label||x.innerText.trim()===label||x.innerText.includes(label));const actionable=candidates.filter(x=>{const r=x.getBoundingClientRect();const style=getComputedStyle(x);if(!r.width||!r.height||style.visibility!=='visible'||style.display==='none'||style.pointerEvents==='none'||x.disabled||x.getAttribute('aria-disabled')==='true')return false;const hit=document.elementFromPoint(r.x+r.width/2,r.y+r.height/2);return hit===x||x.contains(hit)});if(actionable.length!==1)return {candidateCount:candidates.length};const r=actionable[0].getBoundingClientRect();return {candidateCount:candidates.length,x:r.x+r.width/2,y:r.y+r.height/2}})()`,
    )
    candidateCount = result.candidateCount
    if (typeof result.x === 'number' && typeof result.y === 'number')
      target = { x: result.x, y: result.y }
    else await new Promise((resolve) => setTimeout(resolve, 50))
  }
  if (!target)
    throw new Error(`Timed out waiting for actionable ${label} control; found ${candidateCount}`)
  windowRef!.webContents.sendInputEvent({ type: 'mouseMove', x: target.x, y: target.y })
  windowRef!.webContents.sendInputEvent({
    type: 'mouseDown',
    x: target.x,
    y: target.y,
    button: 'left',
    clickCount: 1,
  })
  windowRef!.webContents.sendInputEvent({
    type: 'mouseUp',
    x: target.x,
    y: target.y,
    button: 'left',
    clickCount: 1,
  })
}

async function capture(name: string, expectedTheme: 'light' | 'dark') {
  const stamp = await windowRef!.webContents.executeJavaScript(`(async () => {
    const deadline = performance.now() + 5000
    const visible = (element) => {
      const rect = element.getBoundingClientRect()
      return rect.width > 0 && rect.height > 0 && getComputedStyle(element).visibility === 'visible'
    }
    const contrast = (foreground, background, backing = background) => {
      const canvas = document.createElement('canvas')
      canvas.width = canvas.height = 1
      const context = canvas.getContext('2d', { willReadFrequently: true })
      if (!context) throw Error('Unable to evaluate rendered color contrast')
      context.fillStyle = backing
      context.fillRect(0, 0, 1, 1)
      context.fillStyle = background
      context.fillRect(0, 0, 1, 1)
      const [bgRed, bgGreen, bgBlue] = context.getImageData(0, 0, 1, 1).data
      const [br, bg, bb] = [bgRed, bgGreen, bgBlue].map((value) => {
        const channel = value / 255
        return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4
      })
      const backgroundLuminance = 0.2126 * br + 0.7152 * bg + 0.0722 * bb
      context.fillStyle = foreground
      context.fillRect(0, 0, 1, 1)
      const [red, green, blue] = context.getImageData(0, 0, 1, 1).data
      const [r, g, b] = [red, green, blue].map((value) => {
        const channel = value / 255
        return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4
      })
      const foregroundLuminance = 0.2126 * r + 0.7152 * g + 0.0722 * b
      return (Math.max(foregroundLuminance, backgroundLuminance) + 0.05) /
        (Math.min(foregroundLuminance, backgroundLuminance) + 0.05)
    }
    const visual = () => {
      const dialog = [...document.querySelectorAll('[role="dialog"], [role="alertdialog"]')]
        .find((element) => visible(element) && element.innerText.includes('All commits'))
      if (!dialog) return null
      const dialogStyle = getComputedStyle(dialog)
      const controls = [...dialog.querySelectorAll('button, [role="button"], [role="combobox"]')]
        .filter(visible)
      if (!controls.length) return null
      const dialogBackground = dialogStyle.backgroundColor
      if (dialogBackground === 'rgba(0, 0, 0, 0)') return null
      const controlStyles = controls.map((control) => {
        const style = getComputedStyle(control)
        const background = style.backgroundColor === 'rgba(0, 0, 0, 0)'
          ? dialogBackground
          : style.backgroundColor
        return { background, foreground: style.color }
      })
      return {
        theme: document.documentElement.getAttribute('data-theme'),
        dialog: { background: dialogBackground, foreground: dialogStyle.color },
        controls: controlStyles,
        animations: dialog.getAnimations({ subtree: true })
          .filter((animation) => animation.playState === 'running' || animation.playState === 'pending').length,
      }
    }
    let stableFrames = 0
    let previous = ''
    while (performance.now() < deadline) {
      await new Promise((resolve) => requestAnimationFrame(() => resolve()))
      const sample = visual()
      if (!sample || sample.theme !== ${JSON.stringify(expectedTheme)} || sample.animations) {
        stableFrames = 0
        previous = ''
        continue
      }
      const current = JSON.stringify(sample)
      stableFrames = current === previous ? stableFrames + 1 : 0
      previous = current
      if (stableFrames >= 3) {
        if (contrast(sample.dialog.foreground, sample.dialog.background) < 4.5)
          throw Error('Rendered dialog text is not readable against its background')
        for (const control of sample.controls) {
          if (contrast(control.foreground, control.background, sample.dialog.background) < 4.5)
            throw Error('Rendered dialog control text is not readable against its background')
        }
        await new Promise((resolve) => requestAnimationFrame(() => resolve()))
        return sample
      }
    }
    throw Error('Timed out waiting for settled, readable production dialog theme')
  })()`)
  assert.equal(stamp.theme, expectedTheme)
  const { writeFile } = await import('node:fs/promises')
  await writeFile(join(evidence, name), (await windowRef!.capturePage()).toPNG())
  return stamp
}

async function journey() {
  const captures: string[] = []
  const checks: string[] = []
  try {
    await waitFor(
      `document.querySelector('section[aria-label="File record detail"] button[aria-label="History"]')`,
    )
    await click('History')
    await waitFor(`document.body.innerText.includes('later HEAD D')`)
    await click('revision C')
    await waitFor(`document.body.innerText.includes('All commits')`)
    await click('Compare revisions')
    await waitFor(`document.body.innerText.includes('Choose a revision to compare')`)
    checks.push('production-history-entry-and-commit-detail')
    const lightStamp = await capture('history-empty-from-light.png', 'light')
    captures.push('history-empty-from-light.png')
    await windowRef!.webContents.executeJavaScript(
      `document.documentElement.setAttribute('data-theme','dark')`,
    )
    const darkStamp = await capture('history-empty-from-dark.png', 'dark')
    assert.notEqual(darkStamp.dialog.background, lightStamp.dialog.background)
    assert.notEqual(darkStamp.dialog.foreground, lightStamp.dialog.foreground)
    assert.notDeepEqual(darkStamp.controls, lightStamp.controls)
    captures.push('history-empty-from-dark.png')
    await windowRef!.webContents.executeJavaScript(
      `document.documentElement.setAttribute('data-theme','light')`,
    )
    await click('From revision')
    await waitFor(`document.querySelector('[role="option"]')`)
    await click('revision C')
    await waitFor(`document.body.innerText.includes('These revisions are unchanged')`)
    checks.push('valid-identical-revision-comparison-renders-unchanged-content')
    await click('From revision')
    await waitFor(`document.querySelector('[role="option"]')`)
    await click('revision A')
    await waitFor(
      `document.body.innerText.includes('Third version') && document.body.innerText.includes('First version')`,
    )
    checks.push('non-adjacent-A-to-C-comparison-while-HEAD-is-D')
    await waitFor(`document.body.innerText.includes('Final newline added')`)
    checks.push('final-newline-addition-is-visible')
    await capture('history-a-to-c-light.png', 'light')
    captures.push('history-a-to-c-light.png')
    await windowRef!.webContents.executeJavaScript(
      `document.documentElement.setAttribute('data-theme','dark')`,
    )
    await capture('history-a-to-c-dark.png', 'dark')
    captures.push('history-a-to-c-dark.png')
    await windowRef!.webContents.executeJavaScript(
      `document.documentElement.setAttribute('data-theme','light')`,
    )
    await click('File at this commit')
    await waitFor(
      `document.body.innerText.includes('Third version') && !document.body.innerText.includes('First version') && !document.body.innerText.includes('Second version')`,
    )
    checks.push('ordinary-commit-file-mode-works')
    windowRef!.show()
    windowRef!.focus()
    const focusDeadline = Date.now() + 10_000
    while (!windowRef!.isFocused() && Date.now() < focusDeadline)
      await new Promise((resolve) => setTimeout(resolve, 50))
    if (!windowRef!.isFocused())
      throw new Error('History smoke window did not receive focus for Escape')
    windowRef!.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'ESC' })
    windowRef!.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'ESC' })
    await waitFor(`!document.querySelector('[role="dialog"]')`)
    await click('Archived file history')
    await waitFor(`document.body.innerText.includes('revision B')`)
    await click('revision B')
    await waitFor(`document.body.innerText.includes('All commits')`)
    await click('Compare revisions')
    await waitFor(`document.querySelector('[role="combobox"][aria-label="From revision"]')`)
    await click('From revision')
    await waitFor(`document.querySelector('[role="option"]')`)
    await click('revision A')
    await waitFor(`document.body.innerText.includes('Comparison unavailable')`)
    const comparison = await compareRevisions(vault, 'archived.md', revisions.a, revisions.b)
    assert.deepEqual(comparison, { kind: 'unavailable', reason: 'missing' })
    checks.push('deleted-historical-path-renders-honest-unavailable')
    await finalizeRecording()
    assert.deepEqual(denied, [])
    assert.deepEqual(errors, [])
    const { writeFile } = await import('node:fs/promises')
    await writeFile(join(frameDir, 'frames.json'), JSON.stringify(frameManifest, null, 2))
    await writeFile(
      join(evidence, 'outcomes.json'),
      JSON.stringify(
        {
          value: { ok: true, checks, captures, revisions },
          denied,
          errors,
          electron: process.versions.electron,
          chromium: process.versions.chrome,
        },
        null,
        2,
      ),
    )
    await finish(0)
  } catch (error) {
    errors.push(error instanceof Error ? (error.stack ?? error.message) : String(error))
    const { writeFile } = await import('node:fs/promises')
    await writeFile(
      join(evidence, 'outcomes.json'),
      JSON.stringify(
        { value: { ok: false, checks, captures, revisions }, denied, errors },
        null,
        2,
      ),
    )
    await finish(1)
  }
}

const revisions = JSON.parse(process.env.HOLI_HISTORY_REVISIONS!) as {
  a: string
  b: string
  c: string
  d: string
}

void run().catch(async (error: unknown) => {
  console.error(error)
  await finish(1)
})
