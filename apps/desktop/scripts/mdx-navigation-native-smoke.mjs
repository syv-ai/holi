import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

export async function seedMdxNavigationFixture(vault) {
  const files = {
    'notes/nav/value.js': 'export const label = "Navigation counter"',
    'notes/nav/card.jsx': `import React, {useEffect,useRef,useState} from 'react'
import {label} from './value.js'
export function Counter() {
  const [count,setCount] = useState(0)
  const dot = useRef(null)
  useEffect(() => {
    const animation = dot.current.animate([{transform:'translateX(0px)'},{transform:'translateX(160px)'}],{duration:900,iterations:Infinity,direction:'alternate'})
    return () => animation.cancel()
  },[])
  return <section><p>{label}</p><button id="counter" onClick={event => { if(event.isTrusted) setCount(count+1) }}>Count: {count}</button><span id="animation" ref={dot} style={{display:'inline-block',pointerEvents:'none'}}>●</span><button id="synthetic-active" onClick={event => { window.syntheticActivation = {trusted:event.isTrusted, active:navigator.userActivation.isActive}; document.querySelector('#target').click() }}>Synthetic anchor under active gesture</button></section>
}`,
    'notes/nav/child.mdx': '## Imported child\n',
    'notes/nav/target.mdx': '# Destination\n\n## Target café\n\nActual target source.\n',
    'notes/nav/ordinary.md': '# Ordinary Markdown\n\n## Intro\n',
    'notes/nav/private.local.mdx': '# Private\n',
    '.holi/memory/secret.mdx': '# Agent memory\n',
    'notes/unrelated.mdx': '# Unrelated source remains usable\n',
  }
  const source = `import { Counter } from './nav/card.jsx'
import Child from './nav/child.mdx'

# Navigation fixture

<Counter />

<a id="unicode" href="#café-">Unicode heading</a>
<a id="repeat" href="#repeat-1">Repeated heading</a>
<a id="explicit" href="#chosen-id">Explicit heading</a>
<a id="target" href="./nav/target.mdx#target-café">Open MDX destination</a>
<a id="markdown" href="./nav/ordinary.md#intro">Open Markdown</a>
<a id="http" href="http://example.invalid/path">HTTP receipt</a>
<a id="https" href="https://example.invalid/path">HTTPS receipt</a>
<a id="mail" href="mailto:fixture@example.invalid">Mail receipt</a>
<a id="unsupported" href="javascript:alert(1)">Unsupported</a>
<a id="protected" href="./nav/private.local.mdx">Protected local</a>
<a id="memory" href="../.holi/memory/secret.mdx">Protected memory</a>
<a id="cross" href="holi://fixture/isolated-mdx-b/notes/probe.mdx">Cross vault</a>
<a id="missing" href="./nav/missing.mdx">Missing</a>

<div style={{height:900}} />

## Café 🪿

<div style={{height:900}} />

## Repeat

<div style={{height:900}} />

## Repeat

<div style={{height:900}} />

<h2 id="chosen-id">Explicit anchor</h2>

<div style={{height:900}} />

<Child />
`
  files['notes/fixture.mdx'] = source
  for (const [path, text] of Object.entries(files)) {
    await mkdir(join(vault, path, '..'), { recursive: true })
    await writeFile(join(vault, path), text)
  }
  return source
}

export async function runNavigationNativeAcceptance(
  page,
  { vault, source, checks, ui, saveImage, saveVideo, report },
) {
  const evaluate = page.evaluate
  const probe = (action, input = {}) =>
    evaluate(`window.holiSmoke.call('smoke:navigation', ${JSON.stringify({ action, ...input })})`)
  const execution = (action, input = {}) =>
    evaluate(`window.holiSmoke.call('smoke:execution', ${JSON.stringify({ action, ...input })})`)
  const rpc = async (path, input, type = 'mutation') => {
    const result = await evaluate(`window.holi.trpc(${JSON.stringify({ path, input, type })})`)
    assert(result.ok, path + ': ' + JSON.stringify(result))
    return result.data
  }
  const remote = 'fixture/isolated-mdx'
  const click = async (label, role = 'button') => {
    await ui.settledPaint(page)
    await evaluate(
      'Promise.all(document.getAnimations().filter(a => a.effect?.getTiming().iterations !== Infinity).map(a => a.finished.catch(() => {})))',
    )
    const selector = role === 'tab' ? '[role="tab"]' : 'button'
    const point = await ui.waitFor(
      () =>
        evaluate(`(() => {
      const target = [...document.querySelectorAll(${JSON.stringify(selector)})].find(el => el.textContent.trim() === ${JSON.stringify(label)});
      if (!target) return null;
      const r = target.getBoundingClientRect();
      return r.width && r.height ? {x:r.x+r.width/2,y:r.y+r.height/2} : null;
    })()`),
      label,
    )
    await ui.clickPointerAt(page, point, (p) =>
      evaluate(
        `document.elementFromPoint(${p.x},${p.y})?.closest(${JSON.stringify(selector)})?.textContent.trim() === ${JSON.stringify(label)}`,
      ),
    )
  }
  const showSource = () => click('Source', 'tab')
  const preview = async () => {
    await click('Preview', 'tab')
    return ui.waitFor(async () => {
      if (await evaluate(`!!document.querySelector('[aria-label="Loading preview"]')`)) return null
      const guest = await execution('current')
      if (!guest) return null
      return (await probe('evaluate', {
        id: guest.id,
        expression: '!!document.querySelector("#counter")',
      }))
        ? guest
        : null
    }, 'interactive navigation preview')
  }
  const guestEval = (guest, expression) => probe('evaluate', { id: guest.id, expression })
  const input = (guest, selector, keyboard = false) =>
    probe('input', { id: guest.id, selector, keyboard })
  const increment = async (guest) => {
    await input(guest, '#counter')
    await ui
      .waitFor(
        async () => (await execution('state', guest)).counter === 'Count: 1',
        'trusted native counter increment',
      )
      .catch(async (error) => {
        throw new Error(error.message + ': ' + JSON.stringify(await probe('receipts')))
      })
  }
  const receipts = () => probe('receipts')
  const completed = async (before, extra = 1) =>
    ui.waitFor(async () => {
      const state = await receipts()
      return state.callbacks.length >= before.callbacks.length + extra &&
        state.callbacks.slice(before.callbacks.length).every((item) => item.completed)
        ? state
        : null
    }, 'accepted native navigation callback completion')
  const noDelivery = (before, after) => {
    assert.deepEqual(after.deliveries, before.deliveries)
    assert.deepEqual(after.external, before.external)
  }
  const open = async (path) => {
    await evaluate(`window.__mdxSmoke.open(${JSON.stringify(path)})`)
    await ui.waitFor(
      () =>
        evaluate(
          `window.__mdxSmoke.path===${JSON.stringify(path)} && !!document.querySelector('.cm-editor')`,
        ),
      'actual FileView source mounted',
    )
    await ui.waitFor(
      () => evaluate(`window.__mdxSmoke.source().length > 0`),
      'actual source loaded',
    )
  }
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
  const replaceSource = async (text) => {
    const point = await evaluate(
      `(() => {const r=document.querySelector('.cm-content').getBoundingClientRect();return {x:r.x+20,y:r.y+12}})()`,
    )
    await ui.clickPointerAt(page, point, (p) =>
      evaluate(
        `document.querySelector('.cm-content').contains(document.elementFromPoint(${p.x},${p.y}))`,
      ),
    )
    await key('a', 'KeyA', 65, process.platform === 'darwin' ? 4 : 2)
    await page.call('Input.insertText', { text })
    await ui.waitFor(
      () => evaluate(`window.__mdxSmoke.source()===${JSON.stringify(text)}`),
      'native corrective source edit',
    )
  }
  const frames = []
  const started = performance.now()
  const capture = async (name) => {
    await ui.settledPaint(page)
    const rect = await evaluate('({x:0,y:0,width:innerWidth,height:innerHeight})')
    const before = await execution('current')
    const image = Buffer.from((await execution('capture-placement', { rect })).png, 'base64')
    const after = await execution('current')
    if ((before?.id ?? null) !== (after?.id ?? null)) return
    if (name) await saveImage(name, image)
    frames.push({ image, timestamp: (performance.now() - started) / 1000 })
  }
  let recording = true
  const recordingTask = (async () => {
    while (recording && frames.length < 700) {
      try {
        await capture()
      } catch {}
      try {
        await ui.delay(200)
      } catch {
        break
      }
    }
  })()
  Object.assign(report, {
    qualification:
      'Unsigned synthetic app.asar using production router/compiler/runtime/FileView; Markdown receipt only; injected OS opener, no browser/network',
    sourceSha256: createHash('sha256').update(source).digest('hex'),
  })
  try {
    await ui.waitFor(
      () => evaluate('document.body.innerText.includes("Review MDX trust")'),
      'trust review',
    )
    await click('Review MDX trust')
    await click('Approve vault')
    let guest = await preview()
    const url = await guestEval(guest, 'location.href')
    await increment(guest)
    const positions = []
    for (const duration of [0, 100, 180]) {
      if (duration) await ui.delay(duration)
      positions.push(
        await guestEval(guest, `document.querySelector('#animation').getBoundingClientRect().x`),
      )
    }
    assert(
      Math.max(...positions) - Math.min(...positions) > 1,
      'Native preview animation did not move',
    )
    report.animationPositions = positions
    await capture('navigation-interactive-preview.png')
    for (const [selector, text, index, keyboard] of [
      ['#unicode', 'Café 🪿', 0, false],
      ['#repeat', 'Repeat', 1, true],
      ['#explicit', 'Explicit anchor', 0, false],
    ]) {
      const before = await receipts()
      await input(guest, selector, keyboard)
      await completed(before)
      await ui.waitFor(
        () =>
          guestEval(
            guest,
            `(() => {const h=[...document.querySelectorAll('h1,h2,h3,h4,h5,h6')].filter(el=>el.textContent===${JSON.stringify(text)})[${index}];const r=h?.getBoundingClientRect();return r && r.top>=-1 && r.top<100})()`,
          ),
        'same-guest heading scroll ' + text,
      )
      assert.equal((await execution('current')).id, guest.id)
      assert.equal((await execution('state', guest)).counter, 'Count: 1')
      assert.equal(await guestEval(guest, 'location.href'), url)
      await capture('navigation-heading-' + selector.slice(1) + '.png')
    }
    checks.push(
      'trusted primary and Enter anchors scroll Unicode, repeated and explicit headings without guest, URL or counter reset',
    )
    const beforeForgery = await receipts()
    report.forgery = await guestEval(
      guest,
      `(() => {
      let binding; try { globalThis.__holiMdxActivate(JSON.stringify({href:'./nav/target.mdx'}));binding='callable' } catch(error) { binding=error.name }
      document.querySelector('#target').click();
      return {binding};
    })()`,
    )
    report.decorationOverlap = await guestEval(
      guest,
      `(() => {
        const target = document.querySelector('#synthetic-active');
        const decoration = document.querySelector('#animation');
        target.scrollIntoView({block:'center'});
        const animation = decoration.getAnimations()[0];
        animation.pause();
        animation.currentTime = 0;
        const targetRect = target.getBoundingClientRect();
        const decorationRect = decoration.getBoundingClientRect();
        const offset = targetRect.x + targetRect.width / 2 - (decorationRect.x + decorationRect.width / 2);
        animation.currentTime = Math.max(0, Math.min(900, offset / 160 * 900));
        const hit = document.elementFromPoint(
          Math.round(targetRect.x + targetRect.width / 2),
          Math.round(targetRect.y + targetRect.height / 2),
        );
        return {
          overlaps: decoration.getBoundingClientRect().right > targetRect.x && decoration.getBoundingClientRect().left < targetRect.right,
          hit: hit?.id ?? null,
          target: target.id,
        };
      })()`,
    )
    assert.equal(report.decorationOverlap.overlaps, true)
    assert.equal(report.decorationOverlap.hit, 'synthetic-active')
    await input(guest, '#synthetic-active')
    assert.deepEqual(await guestEval(guest, 'window.syntheticActivation'), {
      trusted: true,
      active: true,
    })
    await ui.delay(300)
    const afterForgery = await receipts()
    noDelivery(beforeForgery, afterForgery)
    assert.equal(afterForgery.callbacks.length, beforeForgery.callbacks.length)
    checks.push(
      'forged main-world binding and synthetic anchors, including trusted active button handler, cannot reach navigation callback',
    )
    for (const selector of ['#unsupported', '#protected', '#memory', '#cross', '#missing']) {
      const before = await receipts()
      await input(guest, selector)
      noDelivery(before, await completed(before))
    }
    for (const [selector, expected] of [
      ['#http', 'http://example.invalid/path'],
      ['#https', 'https://example.invalid/path'],
      ['#mail', 'mailto:fixture@example.invalid'],
    ]) {
      const before = await receipts()
      await input(guest, selector)
      const after = await completed(before)
      assert.deepEqual(after.external, [...before.external, expected])
      assert.deepEqual(after.deliveries, before.deliveries)
    }
    checks.push(
      'unsupported/protected/cross-vault/missing links denied; http/https/mailto reach only injected OS opener receipts',
    )
    let before = await receipts()
    await input(guest, '#markdown')
    let after = await completed(before)
    assert.deepEqual(after.deliveries.at(-1), {
      remote,
      path: 'notes/nav/ordinary.md',
      heading: 'intro',
    })
    assert.equal(after.deliveries.length, before.deliveries.length + 1)
    checks.push('source-relative Markdown delivery receipt (rich Markdown renderer not exercised)')
    before = await receipts()
    await input(guest, '#target', true)
    await completed(before)
    await ui.waitFor(
      () =>
        evaluate(
          `window.__mdxSmoke.path==='notes/nav/target.mdx' && !!document.querySelector('.cm-editor') && window.__mdxSmoke.editor().state.doc.lineAt(window.__mdxSmoke.editor().state.selection.main.head).text==='## Target café' && document.querySelector('[role=tab][data-state=active]')?.textContent==='Source'`,
        ),
      'real destination FileView Source and heading caret',
    )
    await capture('navigation-target-source.png')
    checks.push(
      'source-relative MDX delivery mounts actual production FileView Source-first with CodeMirror caret on target heading',
    )
    await open('notes/fixture.mdx')
    for (const lifecycle of ['hide', 'stale', 'supersede', 'revoke']) {
      guest = await preview()
      before = await receipts()
      await probe('arm')
      await input(guest, '#target')
      await ui.waitFor(
        async () => (await receipts()).held,
        'native accepted callback paused at real trust dependency',
      )
      try {
        if (lifecycle === 'hide') await showSource()
        if (lifecycle === 'stale') {
          await rpc('vaults.open', { remote: 'fixture/isolated-mdx-b' })
        }
        if (lifecycle === 'supersede') {
          await rpc('notes.write', {
            remote,
            path: 'notes/fixture.mdx',
            text: source + '\nSuperseded source.\n',
          })
        }
        if (lifecycle === 'revoke') {
          const status = await rpc('mdxTrust.status', { remote }, 'query')
          await rpc('mdxTrust.revoke', { remote, context: status.context })
        }
      } finally {
        await probe('release')
      }
      noDelivery(before, await completed(before))
      await ui.waitFor(
        () => probe('closed', { id: guest.id }),
        'captured guest retired by ' + lifecycle,
      )
      if (lifecycle === 'stale') await rpc('vaults.open', { remote })
      if (lifecycle === 'revoke') {
        const status = await rpc('mdxTrust.status', { remote }, 'query')
        await rpc('mdxTrust.approve', { remote, context: status.context })
      }
      await open('notes/unrelated.mdx')
      await open('notes/fixture.mdx')
      if (lifecycle === 'supersede') {
        await ui.waitFor(
          () => evaluate('window.__mdxSmoke.source().includes("Superseded source.")'),
          'superseding bytes loaded',
        )
        await replaceSource(source)
        await ui.waitFor(
          async () => (await readFile(join(vault, 'notes/fixture.mdx'), 'utf8')) === source,
          'saved supersede recovery',
        )
      }
      checks.push(
        'native accepted navigation loses delivery after real ' + lifecycle + ' owner transition',
      )
    }
    for (const [name, expression] of [
      ['direct', `location.href='https://example.invalid/blocked';true`],
      ['popup', `window.open('https://example.invalid/popup')===null`],
      [
        'download',
        `(() => {const a=document.createElement('a');a.href='https://example.invalid/download';a.download='fixture.txt';document.body.append(a);a.click();return true})()`,
      ],
      ['history', `history.pushState({},'',location.pathname+'#forged');true`],
    ]) {
      guest = await preview()
      const policyUrl = await guestEval(guest, 'location.href')
      before = await receipts()
      const attempted = await guestEval(guest, expression).catch((error) =>
        assert.match(String(error), /destroyed|closed|context/i),
      )
      if (name === 'popup')
        assert.equal(attempted, true, 'Production popup handler denied native window creation')
      if (name === 'download') {
        await probe('download', { id: guest.id })
        await ui.waitFor(
          async () =>
            (await receipts()).policy.some(
              (item) =>
                item.id === guest.id &&
                item.event === 'request-error' &&
                item.url === 'https://example.invalid/native-download' &&
                item.error === 'net::ERR_BLOCKED_BY_CLIENT',
            ),
          'native download denied by session',
        )
      }
      if (name === 'history')
        await ui.waitFor(
          () => probe('closed', { id: guest.id }),
          'history mutation retires captured guest',
        )
      if (name === 'direct')
        await ui.waitFor(
          async () =>
            (await probe('closed', { id: guest.id })) ||
            (await receipts()).policy.some(
              (item) => item.id === guest.id && item.event === 'navigation' && item.prevented,
            ),
          'direct native navigation prevented or retired',
        )
      noDelivery(before, await receipts())
      if (!(await probe('closed', { id: guest.id }))) {
        assert.equal(await guestEval(guest, 'location.href'), policyUrl)
        await increment(guest)
      }
      await showSource()
      await ui.waitFor(() => probe('closed', { id: guest.id }), 'policy guest retired')
      checks.push(name + ' cannot navigate or deliver; guest blocked or retired')
    }
    await open('notes/unrelated.mdx')
    assert.match(await evaluate('window.__mdxSmoke.source()'), /Unrelated source/)
    await open('notes/fixture.mdx')
    await rpc('notes.move', {
      remote,
      moves: [{ from: 'notes/fixture.mdx', to: 'relocated/fixture.mdx' }],
      folders: [{ from: 'notes', to: 'relocated' }],
    })
    assert.equal(await readFile(join(vault, 'relocated/fixture.mdx'), 'utf8'), source)
    await open('relocated/fixture.mdx')
    guest = await preview()
    await increment(guest)
    before = await receipts()
    await input(guest, '#target')
    after = await completed(before)
    assert.equal(after.deliveries.at(-1).path, 'relocated/nav/target.mdx')
    await ui.waitFor(
      () =>
        evaluate(
          `window.__mdxSmoke.path==='relocated/nav/target.mdx' && window.__mdxSmoke.editor().state.doc.lineAt(window.__mdxSmoke.editor().state.selection.main.head).text==='## Target café'`,
        ),
      'folder-relocated actual MDX heading',
    )
    checks.push(
      'real notes.move folder relocation preserves source bytes, relative imports, interaction and actual MDX navigation',
    )
    await open('relocated/fixture.mdx')
    await rpc('notes.move', {
      remote,
      moves: [{ from: 'relocated/fixture.mdx', to: 'alone/fixture.mdx' }],
      folders: [],
    })
    assert.equal(await readFile(join(vault, 'alone/fixture.mdx'), 'utf8'), source)
    await open('alone/fixture.mdx')
    await click('Preview', 'tab')
    await ui.waitFor(
      () =>
        evaluate(
          `document.querySelector('[role=alert]')?.textContent.includes('Preview could not be shown')`,
        ),
      'file-only relocation dependency error',
    )
    await capture('navigation-file-only-error.png')
    await showSource()
    assert.equal(await evaluate('window.__mdxSmoke.source()'), source)
    const repaired = source
      .replaceAll("'./nav/", "'../relocated/nav/")
      .replaceAll('href="./nav/', 'href="../relocated/nav/')
    await replaceSource(repaired)
    await ui.waitFor(
      async () => (await readFile(join(vault, 'alone/fixture.mdx'), 'utf8')) === repaired,
      'corrective native edit saved',
    )
    guest = await preview()
    await increment(guest)
    await capture('navigation-corrected-preview.png')
    checks.push(
      'file-only notes.move preserves source bytes and editable Source on failure; native corrective edit restores Preview interaction',
    )
    before = await receipts()
    await input(guest, '#target')
    await completed(before)
    await ui.waitFor(
      () =>
        evaluate(
          `window.__mdxSmoke.path==='relocated/nav/target.mdx' && window.__mdxSmoke.editor().state.doc.lineAt(window.__mdxSmoke.editor().state.selection.main.head).text==='## Target café'`,
        ),
      'corrected source-relative navigation mounts actual target Source',
    )
    await capture('navigation-corrected-target-source.png')
    report.receipts = await receipts()
    assert(
      !report.receipts.policy.some((item) => item.event === 'popup-created'),
      'Guest created a native popup',
    )
    report.repairedSourceSha256 = createHash('sha256').update(repaired).digest('hex')
  } finally {
    report.receipts = await receipts().catch(() => null)
    recording = false
    await recordingTask
    report.capturedFrames = frames.length
    if (frames.length >= 3) await saveVideo('navigation-native.webm', frames)
  }
  assert(frames.length >= 3, 'Insufficient actual native composition frames')
  return report
}
