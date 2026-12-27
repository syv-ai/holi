import assert from 'node:assert/strict'
import { replay } from './codex-link-hints-native-smoke-scroll.mjs'

const text = 'fjord'
const placeholder = 'Ask Codex to do anything'
function binding(current) {
  const { mirror, ...owner } = current.presentation
  assert.equal(current.presentationEpoch, owner.epoch)
  return owner
}
const keys = [...text, ...Array(text.length).fill('Backspace')]

export async function runNativeTyping({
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
      let previous
      for (const vim of [false, true]) {
        await controls({ path, theme, vim })
        if (path === 'agents')
          await page.locator('[data-agents-main="session"] [data-session-terminal]').waitFor()
        const stages = []
        if (!vim) {
          await page.locator('#host-focus').focus()
          await until(
            async (current) =>
              current.geometry &&
              (await replay(current)).some((line) =>
                line.includes('https://example.invalid/fixture'),
              ),
            'native transcript before focus',
          )
        }
        await page.locator('.xterm-helper-textarea').focus()
        await page.keyboard.press('Shift')
        await until(
          async (current) =>
            (vim || current.writes.at(-1)?.data === '\x1b[I') &&
            current.geometry &&
            (await replay(current)).some((line) =>
              line.includes('https://example.invalid/fixture'),
            ),
          'native reply',
        )
        await page.evaluate(
          () =>
            new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
        )
        const beforeKeys = await page.evaluate(
          () => window.codexHintFixtureState().keyEvents.length,
        )
        await page.evaluate(() => {
          window.__codexTypingHintSeen = false
          window.__codexTypingHintObserver?.disconnect()
          window.__codexTypingHintObserver = new MutationObserver((records) => {
            if (
              records.some((record) =>
                [...record.addedNodes].some(
                  (node) =>
                    node instanceof Element &&
                    (node.matches('[data-host-hints]') || node.querySelector('[data-host-hints]')),
                ),
              )
            )
              window.__codexTypingHintSeen = true
          })
          window.__codexTypingHintObserver.observe(document.documentElement, {
            childList: true,
            subtree: true,
          })
        })
        const name = `typing-${path}-${theme}-vim-${vim ? 'on' : 'off'}`
        const capture = async (label) => {
          await page.evaluate(
            () =>
              new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
          )
          const current = await proof()
          await snapshot(name + '-' + label)
          const observed = await observeStage(current, 0, name + '-' + label, path, theme)
          const renderer = await page.evaluate(() => window.codexHintFixtureState())
          const screen = await replay(current)
          const overlays = await page.locator('[data-host-hints]').count()
          const overlaySeen = await page.evaluate(() => window.__codexTypingHintSeen)
          const record = {
            ...observed,
            binding: binding(current),
            label,
            screen,
            keyEvents: renderer.keyEvents.slice(beforeKeys),
            overlays,
            overlaySeen,
            vim: renderer.vim,
            presentation: renderer.presentation,
            generation: current.snapshot.native.at(-1).generation,
          }
          stages.push(record)
        }
        await capture('initial')
        const initial = stages[0]
        await page.keyboard.type(text)
        await until(
          async (current) =>
            current.writes.length >= initial.writes.length + text.length &&
            current.writes.at(-1).applied &&
            (await replay(current)).some((line) => line.includes(text)),
          'trusted native typing writes',
        )
        await capture('typed')
        for (let index = 0; index < text.length; index++) await page.keyboard.press('Backspace')
        await until(
          async (current) =>
            current.writes.length >= initial.writes.length + text.length * 2 &&
            current.writes.at(-1).applied &&
            (await replay(current)).every(
              (line, i) => !initial.screen[i].includes('›') || line === initial.screen[i],
            ),
          'trusted native erase writes',
        )
        await capture('erased')
        await page.evaluate(() => window.__codexTypingHintObserver.disconnect())
        if (previous)
          for (const field of [
            'native',
            'owner',
            'generation',
            'requests',
            'opened',
            'writes',
            'binding',
          ])
            assert.deepEqual(stages[0][field], previous[field])
        previous = stages.at(-1)
        const receipt = { path, theme, vim, stages }
        validateNativeTyping(receipt)
        cases.push(receipt)
      }
      let baseline
      const hintKey = await hints(undefined, (current) => {
        baseline = current
      })
      assert(hintKey)
      assert.deepEqual(binding(baseline), previous.binding)
      assert.deepEqual(baseline.opened, previous.opened)
      assert.equal(baseline.modelRequests.length, previous.requestCount)
      assert.deepEqual(baseline.writes.slice(0, previous.writes.length), previous.writes)
      const focus = baseline.writes.slice(previous.writes.length)
      if (focus.length) {
        assert.equal(focus.length, 1)
        const [w] = focus
        assert.equal(w.data, '\x1b[O')
        assert(
          w.applied &&
            w.id === previous.owner.terminalId &&
            w.presentationEpoch === previous.binding.epoch,
        )
      }
      await snapshot('typing-' + path + '-' + theme + '-hints')
      assert(
        await page.locator('[data-host-hints]').count(),
        'Explicit hint discovery did not show hints',
      )
      await cancel()
      const cancelled = await proof()
      assert.deepEqual(binding(cancelled), previous.binding)
      assert.deepEqual(cancelled.writes, baseline.writes, 'Hint cancellation leaked native input')
      assert.deepEqual(cancelled.opened, baseline.opened, 'Hint cancellation activated a link')
      assert.deepEqual(
        cancelled.modelRequests,
        baseline.modelRequests,
        'Hint cancellation requested a turn',
      )
      assert.equal(await page.locator('[data-host-hints]').count(), 0)
      cases.at(-1).explicitHint = { key: hintKey, cancelled: true }
    }
  return cases
}

export function validateNativeTyping({ path, theme, vim, stages }) {
  assert(['surface', 'agents'].includes(path))
  assert(['light', 'dark'].includes(theme))
  assert.equal(typeof vim, 'boolean')
  assert.deepEqual(
    stages.map((stage) => stage.label),
    ['initial', 'typed', 'erased'],
  )
  const [initial, typed, erased] = stages
  const { owner, presentation, binding } = initial
  assert(binding.live && binding.leaseId && binding.epoch > 0 && binding.attachmentEpoch > 0)
  for (const field of ['remote', 'terminalId', 'sessionId'])
    assert.equal(binding[field], owner[field])
  const row = initial.screen.indexOf('› ' + placeholder)
  assert(row >= 0)
  assert(
    presentation.visible && initial.native.alive && initial.generation && initial.stream.completed,
  )
  assert.equal(presentation.path, path)
  assert.equal(presentation.theme, theme)
  for (const field of ['remote', 'account', 'terminalId', 'sessionId'])
    assert.equal(presentation[field], owner[field])
  for (const stage of stages) {
    assert.equal(stage.vim, vim)
    for (const field of [
      'presentation',
      'binding',
      'owner',
      'generation',
      'native',
      'requests',
      'opened',
      'stream',
    ])
      assert.deepEqual(stage[field], initial[field])
    assert.equal(stage.overlays, 0)
    assert.equal(stage.overlaySeen, false)
    const draft = stage === typed
    assert.equal(stage.screen[row], '› ' + (draft ? text : placeholder))
    const paint = stage.recognized.join(' ').toLowerCase()
    assert.equal(paint.includes(text), draft)
    assert.equal(paint.includes(placeholder.toLowerCase()), !draft)
    assert.deepEqual(
      stage.keyEvents.map((event) => event.key),
      stage.label === 'initial' ? [] : stage.label === 'typed' ? [...text] : keys,
    )
    assert(
      stage.keyEvents.every(
        (event) =>
          event.trusted && event.target === 'terminal' && event.terminalId === owner.terminalId,
      ),
    )
  }
  assert.deepEqual(erased.writes.slice(0, initial.writes.length), initial.writes)
  const accepted = erased.writes.slice(initial.writes.length)
  assert.deepEqual(typed.writes, [...initial.writes, ...accepted.slice(0, text.length)])
  assert.deepEqual(
    accepted.map((write) => write.data),
    [...text, ...Array(text.length).fill('\x7f')],
  )
  assert(
    accepted.every(
      (write) =>
        write.applied &&
        write.presentationEpoch === binding.epoch &&
        write.id === owner.terminalId &&
        write.sessionId === owner.sessionId &&
        write.remote === owner.remote,
    ),
  )
  return true
}
