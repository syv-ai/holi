import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const css = readFileSync(join(__dirname, '../../index.css'), 'utf8')
const editorTheme = readFileSync(join(__dirname, '../theme.ts'), 'utf8')

const referenced = [...editorTheme.matchAll(/var\(--(syntax-[a-z-]+)\)/g)].map((m) => m[1]!)

function valuesUnder(selector: string): Record<string, string> {
  const blocks = [...css.matchAll(/(?:^|\n)([^\n{}]+)\{([^}]*)\}/g)].filter(
    (m) => m[1]!.trim() === selector,
  )
  expect(blocks.length, `${selector} block not found`).toBeGreaterThan(0)
  return Object.fromEntries(
    blocks.flatMap((m) =>
      [...m[2]!.matchAll(/--(syntax-[a-z-]+)\s*:\s*([^;]+);/g)].map((v) => [v[1]!, v[2]!.trim()]),
    ),
  )
}

describe('syntax colour tokens', () => {
  it('the editor references some', () => {
    expect(referenced.length).toBeGreaterThan(5)
  })

  it('defines every referenced token in the dark theme', () => {
    const dark = Object.keys(valuesUnder("[data-theme='dark']"))
    for (const name of referenced) expect(dark).toContain(name)
  })

  it('defines every referenced token in the light theme', () => {
    const light = Object.keys(valuesUnder(':root'))
    for (const name of referenced) expect(light).toContain(name)
  })

  it('gives the two themes different values, not the same ramp twice', () => {
    const dark = valuesUnder("[data-theme='dark']")
    const light = valuesUnder(':root')
    const moved = referenced.filter((n) => dark[n] !== light[n])
    expect(moved.length).toBeGreaterThanOrEqual(referenced.length - 1)
  })

  it('leaves no hardcoded hex colours in the highlight style', () => {
    const style = editorTheme.slice(editorTheme.indexOf('HighlightStyle.define'))
    expect(style).not.toMatch(/color: '#[0-9a-f]{3,8}'/i)
  })
})
