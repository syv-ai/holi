import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { copyFile, readFile, stat, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { encodeScreencast } from './native-smoke-recording.mjs'
import { createMdxSmokeUi } from './mdx-native-smoke-ui.mjs'

const waitMs = 25_000
const maxFrames = 12
const maxImageBytes = 4 * 1024 * 1024
const maxFrameBytes = 32 * 1024 * 1024
const maxImageDimension = 4096
const maxVideoBytes = 16 * 1024 * 1024
const switcher = 'button[aria-label="Switch vault"]'
const editor = '.tiptap[contenteditable="true"]'
const treeRow = (name) => `[role="tree"] [role="treeitem"][aria-label=${JSON.stringify(name)}]`
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex')

async function interruptible(signal, operation) {
  signal?.throwIfAborted()
  if (!signal) return operation()
  let abort
  try {
    const cancelled = new Promise((_, reject) => {
      abort = () => reject(signal.reason)
      signal.addEventListener('abort', abort, { once: true })
    })
    const result = await Promise.race([cancelled, operation()])
    signal.throwIfAborted()
    return result
  } finally {
    signal.removeEventListener('abort', abort)
  }
}

async function waitFor(label, observe, signal) {
  const deadline = new AbortController()
  const timeout = setTimeout(
    () => deadline.abort(new Error(`Timed out waiting for ${label}`)),
    waitMs,
  )
  const bounded = signal ? AbortSignal.any([signal, deadline.signal]) : deadline.signal
  try {
    for (;;) {
      const observation = await interruptible(bounded, observe)
      if (observation) return observation
      await sleep(100, undefined, { signal: bounded })
    }
  } catch (error) {
    bounded.throwIfAborted()
    throw new Error(`Could not observe ${label}`, { cause: error })
  } finally {
    clearTimeout(timeout)
  }
}

function observeTarget({
  selector,
  active,
  descendant,
  text,
  includes = [],
  excludes = [],
  focused,
}) {
  function point(element) {
    if (!element?.checkVisibility({ visibilityProperty: true, opacityProperty: true })) return null
    const bounds = element.getBoundingClientRect()
    if (!bounds.width || !bounds.height) return null
    const x = bounds.left + bounds.width / 2
    const y = bounds.top + bounds.height / 2
    return element.contains(document.elementFromPoint(x, y)) ? { x, y } : null
  }

  if (active) {
    const button = document.querySelector(active.selector)
    if (!point(button) || button.innerText.trim() !== active.text) return null
  }
  for (const element of document.querySelectorAll(selector)) {
    if (focused && (!document.hasFocus() || document.activeElement !== element)) continue
    if (!includes.every((value) => element.innerText.includes(value))) continue
    if (excludes.some((value) => element.innerText.includes(value))) continue
    const candidates = descendant ? element.querySelectorAll(descendant) : [element]
    for (const candidate of candidates) {
      if (text !== undefined && candidate.innerText.trim() !== text) continue
      const hit = point(candidate)
      if (hit) return { ...hit, expanded: element.getAttribute('aria-expanded') === 'true' }
    }
  }
  return null
}

async function recordVideo(frames, { root, evidence, signal }) {
  const filename = 'production-app.webm'
  const output = join(root, filename)
  try {
    await encodeScreencast(frames, {
      root,
      evidence: root,
      filename,
      run(command, args, options) {
        signal?.throwIfAborted()
        const result = spawnSync(
          command,
          [
            '-nostdin',
            '-loglevel',
            'error',
            ...args.slice(0, -1),
            '-fs',
            String(maxVideoBytes + 1),
            output,
          ],
          { ...options, cwd: root, timeout: waitMs, killSignal: 'SIGKILL', maxBuffer: 256 * 1024 },
        )
        if (result.error) throw result.error
        return result
      },
    })
    signal?.throwIfAborted()
    const info = await stat(output)
    assert(info.isFile() && info.size > 0 && info.size <= maxVideoBytes, 'Invalid video size')
    await copyFile(output, join(evidence, filename), constants.COPYFILE_EXCL)
    return { video: filename, videoError: null }
  } catch (error) {
    signal?.throwIfAborted()
    return { video: null, videoError: error.message }
  }
}

export async function runProductionAppScenario({
  page,
  inspector,
  profile,
  evidence,
  signal,
  root,
}) {
  const frames = []
  const stages = []
  const started = performance.now()
  let totalFrameBytes = 0
  const capture = async (stage, screenshot) => {
    assert(frames.length < maxFrames, 'Production acceptance frame limit exceeded')
    const { data } = await call('Page.captureScreenshot', { format: 'png', fromSurface: true })
    assert(
      typeof data === 'string' && data.length <= 4 * Math.ceil(maxImageBytes / 3),
      'Production acceptance screenshot exceeds its encoded size limit',
    )
    const image = Buffer.from(data, 'base64')
    assert(
      image.length >= 24 &&
        image.subarray(0, 8).toString('hex') === '89504e470d0a1a0a' &&
        image.length <= maxImageBytes &&
        totalFrameBytes + image.length <= maxFrameBytes &&
        image.readUInt32BE(16) <= maxImageDimension &&
        image.readUInt32BE(20) <= maxImageDimension,
      'Invalid or oversized production acceptance screenshot',
    )
    totalFrameBytes += image.length
    frames.push({ image, timestamp: (performance.now() - started) / 1000, stage })
    if (screenshot) await writeFile(join(evidence, screenshot), image, { flag: 'wx', signal })
  }
  const call = (method, params) => interruptible(signal, () => page.call(method, params))
  const target = async (label, query) => ({
    ...(await waitFor(
      label,
      () => page.evaluate(`(${observeTarget})(${JSON.stringify(query)})`),
      signal,
    )),
    query,
  })
  const { clickPointerAt } = createMdxSmokeUi(signal ?? new AbortController().signal)
  async function click({ query }) {
    const deadline = performance.now() + waitMs
    await waitFor(
      `stable native pointer target ${query.selector}`,
      async () => {
        const point = await page.evaluate(`(${observeTarget})(${JSON.stringify(query)})`)
        if (!point) return null
        const { x, y } = point
        try {
          await clickPointerAt(
            page,
            { x, y },
            async () => {
              const current = await page.evaluate(`(${observeTarget})(${JSON.stringify(query)})`)
              return current?.x === x && current?.y === y
            },
            deadline,
          )
          return true
        } catch (error) {
          if (error.code !== 'NATIVE_TARGET_MOVED') throw error
          return null
        }
      },
      signal,
    )
  }
  async function press(key, windowsVirtualKeyCode, modifiers = 0) {
    for (const type of ['keyDown', 'keyUp']) {
      await call('Input.dispatchKeyEvent', {
        type: type === 'keyDown' && key !== 'Enter' ? 'rawKeyDown' : type,
        key,
        code: key,
        windowsVirtualKeyCode,
        modifiers,
        ...(type === 'keyDown' && key === 'Enter' ? { text: '\r', unmodifiedText: '\r' } : {}),
        ...(type === 'keyDown' && key === 'ArrowDown' && modifiers === 4
          ? { commands: ['moveToEndOfDocument'] }
          : {}),
      })
    }
  }
  const hold = (ms) => sleep(ms, undefined, { signal })
  const active = (vault) => ({ selector: switcher, text: vault.name })
  const row = (vault, name) => ({
    selector: treeRow(name),
    active: active(vault),
    descendant: '[data-slot="tree-item-label"]',
  })
  const visibleNote = (vault, marker, focused = false) =>
    target(`${vault.name} editor showing ${marker ?? vault.body}${focused ? ' with focus' : ''}`, {
      selector: editor,
      active: active(vault),
      descendant: 'p',
      text: marker ?? vault.body,
      includes: [vault.heading, vault.body],
      excludes: [vault.otherMarker],
      focused,
    })

  async function switchTo(from, to) {
    await click(await target(`${from.name} vault switcher`, active(from)))
    const menuItem = { selector: '[role="menuitem"]', descendant: 'span', text: to.name }
    await target(`${to.name} in the vault menu`, menuItem)
    await capture(`select-${to.name}`)
    await hold(350)
    await click(await target(`${to.name} in the vault menu`, menuItem))
  }

  async function openNote(vault, marker) {
    const folder = await target(`${vault.name} vault and notes folder`, row(vault, 'notes'))
    if (!folder.expanded) await click(folder)
    await click(
      await target(
        `${vault.name} ${vault.notePath} tree row`,
        row(vault, basename(vault.notePath)),
      ),
    )
    await visibleNote(vault, marker)
  }

  async function editNote(vault) {
    await call('Page.bringToFront')
    await click(await visibleNote(vault))
    await visibleNote(vault, undefined, true)
    const mac = process.platform === 'darwin'
    await press(mac ? 'ArrowDown' : 'End', mac ? 40 : 35, mac ? 4 : 2)
    await waitFor(
      `${vault.name} native caret at document end`,
      () =>
        page.evaluate(`(() => {
      const editor = document.querySelector(${JSON.stringify(editor)});
      const selection = getSelection();
      if (!document.hasFocus() || document.activeElement !== editor || !selection?.isCollapsed || !editor?.contains(selection.focusNode)) return false;
      const tail = document.createRange();
      tail.selectNodeContents(editor);
      tail.setStart(selection.focusNode, selection.focusOffset);
      return tail.toString() === '';
    })()`),
      signal,
    )
    await press('Enter', 13)
    await call('Input.insertText', { text: vault.marker })
    await capture('entered-' + vault.name, 'input-' + vault.name + '.png')
    await writeFile(
      join(evidence, 'input-' + vault.name + '.json'),
      JSON.stringify(
        await page.evaluate(
          '({focused:document.hasFocus(),active:document.activeElement?.outerHTML,editors:Array.from(document.querySelectorAll(".tiptap")).map(e=>({text:e.innerText,visible:e.checkVisibility()}))})',
        ),
        null,
        2,
      ),
      { flag: 'wx', signal },
    )
    await visibleNote(vault, vault.marker)
    await waitFor(
      `${vault.name} edit to reach ${vault.notePath} on disk`,
      async () => {
        const bytes = await readFile(vault.file, { signal })
        return bytes.includes(vault.marker)
      },
      signal,
    )
  }

  async function proveStage(stage, vault, screenshot) {
    await visibleNote(vault, vault.marker)
    await capture(stage, screenshot)
    stages.push({
      stage,
      vault: vault.remote,
      notePath: vault.notePath,
      marker: vault.marker,
      screenshot,
    })
  }

  assert(root, 'Production acceptance needs an owned recording directory')
  assert.equal(profile.vaults.length, 2, 'Production acceptance requires alpha and beta fixtures')
  const runId = randomUUID()
  const [alpha, beta] = ['alpha', 'beta'].map((name, index, names) => {
    const vault = profile.vaults.find(({ remote }) => remote.endsWith(`/${name}`))
    assert(vault, `Missing ${name} fixture vault`)
    const [heading, body] = vault.content.trim().split('\n\n')
    return {
      ...vault,
      name,
      heading: heading.replace(/^# /, ''),
      body,
      file: join(vault.clone, vault.notePath),
      marker: `Production acceptance ${name} ${runId}`,
      otherMarker: `Production acceptance ${names[1 - index]} ${runId}`,
    }
  })

  await call('Page.enable')
  const inspect = await interruptible(signal, () =>
    inspector.evaluate(
      `({versions:process.versions, appPath:require('electron').app.getAppPath(), userData:require('electron').app.getPath('userData'), url:require('electron').BrowserWindow.getAllWindows()[0]?.webContents.getURL()})`,
    ),
  )
  const viewport = await interruptible(signal, () =>
    page.evaluate('({width:innerWidth,height:innerHeight})'),
  )

  await openNote(alpha)
  await capture('open-alpha')
  await hold(350)
  await editNote(alpha)
  await proveStage('saved-alpha', alpha, 'alpha.png')
  await hold(350)

  await switchTo(alpha, beta)
  await openNote(beta)
  await capture('open-beta')
  await hold(350)
  await editNote(beta)
  await proveStage('saved-beta', beta, 'beta.png')
  await hold(350)

  await switchTo(beta, alpha)
  await openNote(alpha, alpha.marker)
  await proveStage('returned-alpha', alpha, 'returned-alpha.png')
  await hold(800)
  await visibleNote(alpha, alpha.marker)
  await capture('end-on-alpha')

  const editedVaults = {}
  for (const vault of [alpha, beta]) {
    const bytes = await readFile(vault.file, { signal })
    assert(bytes.includes(vault.marker), `${vault.remote}:${vault.notePath} is missing its marker`)
    assert(
      !bytes.includes(vault.otherMarker),
      `${vault.remote}:${vault.notePath} contains the other vault's marker`,
    )
    assert(bytes.includes(vault.body), `${vault.remote}:${vault.notePath} lost its original text`)
    editedVaults[vault.remote] = digest(bytes)
  }

  const recording = await recordVideo(frames, { root, evidence, signal })
  signal?.throwIfAborted()
  return {
    inspector: inspect,
    viewport,
    input: 'CDP Input.dispatchMouseEvent, Input.dispatchKeyEvent, Input.insertText',
    editedVaults,
    stages,
    screenshots: stages.map(({ screenshot }) => screenshot),
    capture: {
      method: 'CDP Page.captureScreenshot',
      frames: frames.map(({ stage, timestamp }) => ({ stage, timestamp })),
    },
    ...recording,
  }
}
