import assert from 'node:assert/strict'
import { replay } from './codex-link-hints-native-smoke-scroll.mjs'

const text = 'fjord'
const keys = [...text, 'Backspace', ...text]
const ownerFields = [
  'remote',
  'sessionId',
  'terminalId',
  'epoch',
  'leaseId',
  'attachmentEpoch',
  'live',
]
const ownerOf = (presentation) =>
  Object.fromEntries(ownerFields.map((field) => [field, presentation[field]]))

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
      await controls({ path, theme, vim: false })
      if (path === 'agents')
        await page.locator('[data-agents-main="session"] [data-session-terminal]').waitFor()
      const stages = []
      for (const vim of [false, true]) {
        await controls({ path, theme, vim })
        await page.locator('.xterm-helper-textarea').waitFor()
        const initial = await proof()
        const beforeKeys = await page.evaluate(
          () => window.codexHintFixtureState().keyEvents.length,
        )
        const beforeOpened = [...initial.opened]
        const beforeRequests = [...initial.modelRequests]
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
          const observed = await observeStage(current, 0, name + '-' + label, path, theme)
          const renderer = await page.evaluate(() => window.codexHintFixtureState())
          const screen = await replay(current)
          const overlays = await page.locator('[data-host-hints]').count()
          const overlaySeen = await page.evaluate(() => window.__codexTypingHintSeen)
          const record = {
            ...observed,
            label,
            screen,
            keyEvents: renderer.keyEvents.slice(beforeKeys),
            overlays,
            overlaySeen,
            opened: current.opened,
            modelRequests: current.modelRequests,
            presentation: current.presentation,
            native: current.snapshot.native,
            writes: current.writes,
          }
          await snapshot(name + '-' + label)
          stages.push(record)
          return current
        }
        await page.locator('.xterm-helper-textarea').focus()
        await capture('initial')
        await page.keyboard.type(text)
        await until(
          (current) =>
            current.writes.slice(initial.writes.length).filter((write) => write.applied).length >=
            text.length,
          'trusted native typing writes',
        )
        await capture('typed')
        for (let index = 0; index < text.length; index++) await page.keyboard.press('Backspace')
        await until(
          (current) =>
            current.writes.slice(initial.writes.length).filter((write) => write.applied).length >=
            text.length * 2,
          'trusted native erase writes',
        )
        await capture('erased')
        const receipt = {
          path,
          theme,
          vim,
          owner: ownerOf(initial.presentation),
          initialWrites: initial.writes.length,
          initialOpened: beforeOpened,
          initialModelRequests: beforeRequests,
          stages,
        }
        validateNativeTyping(receipt)
        cases.push(receipt)
      }
      const baseline = await proof()
      const hintKey = await hints()
      assert(
        await page.locator('[data-host-hints]').count(),
        'Explicit hint discovery did not show hints',
      )
      await cancel()
      const cancelled = await proof()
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

export function validateNativeTyping({
  path,
  theme,
  vim,
  owner,
  initialWrites,
  initialOpened,
  initialModelRequests,
  stages,
}) {
  assert(['surface', 'agents'].includes(path))
  assert(['light', 'dark'].includes(theme))
  assert.equal(typeof vim, 'boolean')
  assert.deepEqual(
    stages.map((stage) => stage.label),
    ['initial', 'typed', 'erased'],
  )
  const [initial, typed, erased] = stages
  for (const stage of stages) {
    assert.deepEqual(ownerOf(stage.presentation), owner)
    assert.deepEqual(stage.native, initial.native)
    assert.deepEqual(stage.opened, initialOpened)
    assert.deepEqual(stage.modelRequests, initialModelRequests)
    assert.equal(stage.overlays, 0)
    assert.equal(stage.overlaySeen, false)
    assert(stage.screen.every((line) => !line.includes('fjord') || stage.label === 'typed'))
    assert.deepEqual(
      stage.keyEvents.map((event) => event.key),
      stage.label === 'initial' ? [] : stage.label === 'typed' ? [...'fjord'] : keys,
    )
    assert(
      stage.keyEvents.every(
        (event) =>
          event.trusted && event.target === 'terminal' && event.terminalId === owner.terminalId,
      ),
    )
  }
  assert(typed.screen.some((line) => line.includes('fjord')))
  assert(!erased.screen.some((line) => line.includes('fjord')))
  assert.equal(initial.writes.length, initialWrites)
  const accepted = erased.writes.slice(initialWrites)
  assert.deepEqual(
    accepted.map((write) => write.data),
    [...'fjord', ...Array(5).fill('\x7f')],
  )
  assert(
    accepted.every(
      (write) =>
        write.applied &&
        write.id === owner.terminalId &&
        write.sessionId === owner.sessionId &&
        write.remote === owner.remote,
    ),
  )
  return true
}
