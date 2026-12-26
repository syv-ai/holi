import assert from 'node:assert/strict'
import xterm from '@xterm/headless'

const url = 'https://example.invalid/fixture'
function paintedRows(lines) {
  return lines.flatMap((line) =>
    Array.from(
      line
        .toUpperCase()
        .replaceAll(/[ØO]/g, '0')
        .replaceAll(/[^A-Z0-9]/g, '')
        .matchAll(/SCR0LLR0W(\d{3})/g),
      (match) => Number(match[1]),
    ),
  )
}

export async function runTranscriptScroll({
  page,
  controls,
  proof,
  until,
  hints,
  cancel,
  snapshot,
  observeStage,
}) {
  const cases = []
  for (const path of ['surface', 'agents'])
    for (const theme of ['light', 'dark']) {
      await controls({ path, theme })
      if (path === 'agents')
        await page.locator('[data-agents-main="session"] [data-session-terminal]').waitFor()
      let baseline
      await hints(undefined, (current) => {
        baseline = current
      })
      await cancel()
      const cancelled = await proof()
      for (const field of ['writes', 'opened', 'modelRequests'])
        assert.deepEqual(
          cancelled[field],
          baseline[field],
          'hint discovery and cancellation: ' + field,
        )
      const screen = page.locator('.xterm-screen')
      await screen.hover()
      const witness = await screen.evaluateHandle((screen) => {
        const root = screen.closest('[data-session-terminal]')
        const input = root.querySelector('textarea')
        const wheels = []
        const onWheel = (event) =>
          wheels.push({
            trusted: event.isTrusted,
            delta: event.deltaY,
            terminal: event.target.closest('[data-session-terminal]')?.dataset.sessionTerminal,
          })
        root.addEventListener('wheel', onWheel, true)
        return {
          read: () => ({
            wheels,
            attached:
              screen.isConnected &&
              root.querySelector('.xterm-screen') === screen &&
              root.querySelector('textarea') === input,
            box: screen.getBoundingClientRect().toJSON(),
            presentation: window.codexHintFixtureState().presentation,
            current: window.codexHintCurrent(),
          }),
          close: () => root.removeEventListener('wheel', onWheel, true),
        }
      })
      const name = 'scroll-' + path + '-' + theme + '-'
      const stages = []
      const stage = async (label) => {
        await page.evaluate(
          () =>
            new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
        )
        await snapshot(name + label)
        const current = await proof()
        const observed = await observeStage(current, 0, name + label, path, theme)
        const view = await witness.evaluate((w) => w.read())
        const refused =
          label === 'initial' || label === 'activated'
            ? null
            : !(await page.evaluate(() => window.codexHintActivateRemembered()))
        stages.push({
          ...observed,
          ...view,
          label,
          screen: await replay(current),
          refused,
          offset: current.offset,
          resizes: current.resizeReceipts.length,
          generation: current.snapshot.native.at(-1).generation,
        })
      }
      assert(await page.evaluate(() => window.codexHintRemember()))
      await stage('initial')
      const scroll = async (delta) => {
        const before = await proof()
        for (let n = 0; n < steps; n++) {
          await page.mouse.wheel(0, delta)
          await until(
            (p) => p.writes.length > before.writes.length + n && p.writes.at(-1).applied,
            'native wheel delivery',
          )
        }
        let last = before.offset
        await until((p) => {
          const stable = p.offset > before.offset && p.offset === last
          last = p.offset
          return stable
        }, 'native scroll redraw')
      }
      await scroll(-900)
      await stage('away')
      await scroll(900)
      await stage('returned')
      const key = await hints()
      await stage('fresh')
      await page.keyboard.type(key)
      await until(
        (current) => current.opened.length === stages[0].opened.length + 1,
        'fresh scroll link callback',
      )
      await stage('activated')
      await witness.evaluate((w) => w.close())
      await witness.dispose()
      const receipt = { path, theme, stages }
      validateScroll(receipt)
      cases.push(receipt)
    }
  return cases
}

const steps = 8
export async function replay(current) {
  const terminal = new xterm.Terminal({ ...current.geometry, allowProposedApi: true })
  try {
    await new Promise((resolve) => terminal.write(current.output, resolve))
    const buffer = terminal.buffer.active
    return Array.from({ length: terminal.rows }, (_, i) =>
      buffer.getLine(buffer.viewportY + i).translateToString(true),
    )
  } finally {
    terminal.dispose()
  }
}
export function validateScroll({ path, theme, stages }) {
  assert.deepEqual(
    stages.map((s) => s.label),
    ['initial', 'away', 'returned', 'fresh', 'activated'],
  )
  const [initial, away, returned] = stages
  const { owner, presentation } = initial
  assert.equal(presentation.path, path)
  assert.equal(presentation.theme, theme)
  assert(
    presentation.visible && initial.generation && initial.native.alive && initial.stream.completed,
  )
  for (const key of ['remote', 'account', 'sessionId', 'terminalId'])
    assert.equal(presentation[key], owner[key])
  assert.equal(initial.requests.filter((r) => r.source === 'user').length, 1)
  const bottom = paintedRows(initial.screen)
  assert.equal(bottom.at(-1), 72)
  assert(away.offset > initial.offset && returned.offset > away.offset)
  for (const [i, s] of stages.entries()) {
    for (const key of [
      'owner',
      'presentation',
      'generation',
      'native',
      'launchCount',
      'box',
      'resizes',
      'requests',
      'stream',
    ])
      assert.deepEqual(s[key], initial[key], s.label + ' ' + key)
    assert(s.attached)
    assert.equal(s.current, i === 0)
    if (i > 0 && i < 4) assert.equal(s.refused, true)
    const rows = paintedRows(s.screen)
    assert(rows.length >= 3)
    assert.deepEqual(paintedRows(s.recognized), rows, s.label + ' painted transcript')
    assert.equal(s.screen.join('').includes(url), i !== 1)
    if (i === 1) assert(rows[0] < bottom[0] && rows.at(-1) < bottom.at(-1))
    else assert.deepEqual(rows, bottom)
    assert.deepEqual(s.opened, i === 4 ? [...initial.opened, url] : initial.opened)
    const count = Math.min(i, 2) * steps
    assert.equal(s.wheels.length, count)
    const writes = s.writes.slice(initial.writes.length)
    assert.equal(writes.length, count)
    for (const [j, w] of writes.entries()) {
      const wheel = s.wheels[j]
      assert(wheel.trusted && wheel.terminal === owner.terminalId)
      assert.equal(Math.sign(wheel.delta), j < steps ? -1 : 1)
      assert(
        w.applied &&
          w.id === owner.terminalId &&
          w.sessionId === owner.sessionId &&
          w.remote === owner.remote,
      )
      assert.match(w.data, j < steps ? /^\x1b\[<64;\d+;\d+M$/ : /^\x1b\[<65;\d+;\d+M$/)
    }
  }
}
