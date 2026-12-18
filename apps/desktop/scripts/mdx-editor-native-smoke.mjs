import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'

export async function runEditorNativeAcceptance(page, { checks, ui, saveImage, saveVideo }) {
  const { waitFor } = ui
  const evaluate = page.evaluate
  const probe = (action, input = {}) =>
    evaluate(
      'window.holiSmoke.call("smoke:execution", ' + JSON.stringify({ action, ...input }) + ')',
    )
  const click = async (label, role = 'button') => {
    await ui.settledPaint(page)
    await evaluate(
      'Promise.all(document.getAnimations().filter(animation => animation.effect?.getTiming().iterations !== Infinity).map(animation => animation.finished.catch(() => {})))',
    )
    const expression =
      '(() => { const target=[...document.querySelectorAll(' +
      JSON.stringify(role === 'tab' ? '[role="tab"]' : 'button') +
      ')].find(el=>el.textContent.trim()===' +
      JSON.stringify(label) +
      '); if (!target) return null; const r=target.getBoundingClientRect(); return r.width && r.height ? {x:r.x+r.width/2,y:r.y+r.height/2} : null })()'
    const selector = role === 'tab' ? '[role="tab"]' : 'button'
    await ui.clickPointerAtCurrentTarget(page, async (deadline) => {
      const point = await waitFor(() => evaluate(expression), 'visible ' + label, { deadline })
      return {
        point,
        hitTest: (p) =>
          evaluate(
            '(() => {const e=document.elementFromPoint(' +
              p.x +
              ',' +
              p.y +
              ')?.closest(' +
              JSON.stringify(selector) +
              '); return e?.textContent.trim()===' +
              JSON.stringify(label) +
              '})()',
          ),
      }
    })
  }
  const source = () => click('Source', 'tab')
  const preview = () => click('Preview', 'tab')
  const key = async (key, code, windowsVirtualKeyCode, modifiers = 0) => {
    for (const type of ['keyDown', 'keyUp'])
      await page.call('Input.dispatchKeyEvent', {
        type,
        key,
        code,
        windowsVirtualKeyCode,
        modifiers,
      })
  }
  const focusEditor = async () => {
    const point = await waitFor(
      () =>
        evaluate(
          '(() => { const r=document.querySelector(".cm-content").getBoundingClientRect(); return r.width && r.height ? {x:r.x+20,y:r.y+12} : null })()',
        ),
      'visible source editor',
    )
    await ui.clickPointerAt(page, point, (p) =>
      evaluate(
        'document.querySelector(".cm-content").contains(document.elementFromPoint(' +
          p.x +
          ',' +
          p.y +
          '))',
      ),
    )
    await waitFor(
      () => evaluate('document.activeElement?.classList.contains("cm-content")'),
      'source focus',
    )
  }
  const replaceSource = async (text) => {
    await source()
    await focusEditor()
    await key('a', 'KeyA', 65, process.platform === 'darwin' ? 4 : 2)
    await page.call('Input.insertText', { text })
    await waitFor(
      () => evaluate('window.__mdxSmoke.source()===' + JSON.stringify(text)),
      'trusted source edit',
    )
  }
  const currentGuest = () =>
    waitFor(async () => {
      if (await evaluate(`!!document.querySelector('[aria-label="Loading preview"]')`)) return null
      return probe('current')
    }, 'ready attached preview guest')
  const retired = (id) => waitFor(() => probe('closed', { id }), 'retired preview destroyed')
  const previewError = () =>
    waitFor(
      () =>
        evaluate(
          'document.querySelector("[role=alert]")?.textContent.includes("Preview could not be shown")',
        ),
      'recoverable preview error',
    )
  const frames = []
  const started = performance.now()
  const capture = async (filename) => {
    await ui.settledPaint(page)
    const rect = await evaluate('({x:0,y:0,width:innerWidth,height:innerHeight})')
    const image = Buffer.from((await probe('capture-placement', { rect })).png, 'base64')
    await saveImage(filename, image)
    frames.push({ image, timestamp: (performance.now() - started) / 1000 })
  }
  let initial = ''
  let recording = true
  const recordingTask = (async () => {
    while (recording && frames.length < 500) {
      try {
        const before = await probe('current')
        const rect = await evaluate('({x:0,y:0,width:innerWidth,height:innerHeight})')
        const snapshot = await probe('capture-placement', { rect })
        const after = await probe('current')
        if ((before?.id ?? null) === (after?.id ?? null))
          frames.push({
            image: Buffer.from(snapshot.png, 'base64'),
            timestamp: (performance.now() - started) / 1000,
          })
      } catch {}
      try {
        await ui.delay(200)
      } catch {
        break
      }
    }
  })()
  try {
    await waitFor(
      () =>
        evaluate(
          'document.body.innerText.includes("Review MDX trust") && !!document.querySelector(".cm-editor")',
        ),
      'unapproved production source',
    )
    initial = await evaluate('window.__mdxSmoke.source()')
    assert.equal(await probe('current'), null)
    await preview()
    await waitFor(
      () => evaluate('document.body.innerText.includes("Preview is unavailable")'),
      'unapproved preview refusal',
    )
    assert.equal(await probe('current'), null)
    await source()
    await focusEditor()
    await evaluate('window.__mdxSmoke.originalEditor = window.__mdxSmoke.editor(); true')
    checks.push('unapproved Source remains editable and Preview cannot create an execution guest')
    await evaluate('window.__mdxSmoke.theme("light")')
    await click('Review MDX trust')
    await click('Approve vault')
    await preview()
    let guest = await currentGuest()
    assert.equal((await probe('state', guest)).counter, 'Count: 0')
    await capture('editor-before-input-light.png')
    await probe('click', guest)
    await waitFor(
      async () => (await probe('state', guest)).counter === 'Count: 1',
      'trusted native counter input',
    )
    await capture('editor-preview-light.png')
    await evaluate('window.__mdxSmoke.theme("dark")')
    await waitFor(async () => (await probe('state', guest)).theme === 'dark', 'live dark theme')
    assert.equal((await probe('current')).id, guest.id)
    assert.equal((await probe('state', guest)).counter, 'Count: 1')
    await capture('editor-preview-dark.png')
    checks.push('trusted native preview interaction; live light/dark theme preserves guest state')
    await source()
    await retired(guest.id)
    assert.equal(
      await evaluate('window.__mdxSmoke.editor() === window.__mdxSmoke.originalEditor'),
      true,
    )
    assert.equal(await evaluate('window.__mdxSmoke.source()'), initial)
    await capture('editor-source-dark.png')
    const changed = initial + '\nDraft survives preview and undo.\n'
    await replaceSource(changed)
    await preview()
    guest = await currentGuest()
    await source()
    await retired(guest.id)
    await focusEditor()
    await key('z', 'KeyZ', 90, process.platform === 'darwin' ? 4 : 2)
    await waitFor(
      () => evaluate('window.__mdxSmoke.source()===' + JSON.stringify(initial)),
      'undo preserved across Preview roundtrip',
    )
    assert.equal(
      await evaluate('window.__mdxSmoke.editor() === window.__mdxSmoke.originalEditor'),
      true,
    )
    checks.push(
      'Source/Preview roundtrip retains CodeMirror identity, current draft and native undo',
    )
    for (const [label, invalid] of [
      ['syntax', '# Broken\n\n{1 + }\n'],
      ['dependency', "import Missing from './missing.jsx'\n\n<Missing />\n"],
      ['external', "import Remote from 'https://denied.invalid/remote.jsx'\n\n<Remote />\n"],
    ]) {
      await replaceSource(invalid)
      await preview()
      await previewError()
      assert.equal(await probe('current'), null)
      await click('Retry')
      await previewError()
      await capture('editor-' + label + '-error.png')
      await source()
      await focusEditor()
      assert.equal(await evaluate('window.__mdxSmoke.source()'), invalid)
      await replaceSource(initial)
      await preview()
      guest = await currentGuest()
      await source()
      await retired(guest.id)
      checks.push(label + ' failure and Retry preserve independent editable source; repair renders')
    }
    const postCommit =
      'export function Failure() { return <button id="counter" onClick={() => { throw new Error("synthetic runtime failure") }}>Fail preview</button> }\n\n<Failure />\n'
    await replaceSource(postCommit)
    await preview()
    guest = await currentGuest()
    await probe('click', guest).catch((error) =>
      assert.match(String(error), /target closed|destroyed|execution context/i),
    )
    await previewError()
    await retired(guest.id)
    await capture('editor-runtime-error.png')
    await source()
    await focusEditor()
    checks.push('post-commit runtime exception retires guest without trapping Source')
    const hang = 'export const stuck = (() => { while (true) {} })()\n\n# Stuck guest\n'
    await replaceSource(hang)
    await preview()
    await ui.delay(400)
    await source()
    await focusEditor()
    await page.call('Input.insertText', { text: 'Recovered source ' })
    await waitFor(
      () => evaluate('window.__mdxSmoke.source().includes("Recovered source ")'),
      'typing after pending guest hang',
    )
    checks.push('pending startup hang cannot trap source recovery or trusted typing')
    await replaceSource(initial)
    await preview()
    guest = await currentGuest()
    await probe('click', guest)
    await waitFor(
      async () => (await probe('state', guest)).counter === 'Count: 1',
      'recovered native preview',
    )
    await capture('editor-recovered-dark.png')
    await source()
    await retired(guest.id)
    await evaluate('window.__mdxSmoke.theme("light")')
    await capture('editor-recovered-source-light.png')
    assert.equal(
      await evaluate('window.__mdxSmoke.editor() === window.__mdxSmoke.originalEditor'),
      true,
    )
  } finally {
    recording = false
    await recordingTask
  }
  assert(frames.length >= 3, 'Only a few actual native recovery frames were captured')
  await saveVideo('editor-recovery.webm', frames)
  return {
    sourceSha256: createHash('sha256').update(initial).digest('hex'),
    capturedFrames: frames.length,
    trustedInput: true,
  }
}
