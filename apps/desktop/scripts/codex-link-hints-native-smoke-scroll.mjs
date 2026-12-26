import assert from 'node:assert/strict'
import { stripVTControlCharacters } from 'node:util'

const url = 'https://example.invalid/fixture'
export function paintedRows(lines) {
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
      await hints()
      await cancel()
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
        const rows = paintedRows(observed.recognized)
        console.log(
          label,
          JSON.stringify({
            view,
            rows,
            text: observed.recognized,
            offset: current.offset,
            resize: current.resizeReceipts.length,
            writes: current.writes.length,
          }),
        )
        const refused =
          label === 'initial'
            ? null
            : !(await page.evaluate(() => window.codexHintActivateRemembered()))
        stages.push({
          ...observed,
          ...view,
          rows,
          refused,
          offset: current.offset,
          resizes: current.resizeReceipts.length,
          generation: current.snapshot.native.at(-1).generation,
        })
      }
      assert(await page.evaluate(() => window.codexHintRemember()))
      await stage('initial')
      await page.mouse.wheel(0, -900)
      await stage('away')
      await page.mouse.wheel(0, 900)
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
      const output = stripVTControlCharacters((await proof()).output)
      cases.push({ path, theme, stages, output })
    }
  return cases
}
