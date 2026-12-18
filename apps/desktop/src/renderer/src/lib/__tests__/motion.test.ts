import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { compile } from 'tailwindcss'
import { describe, expect, test } from 'vitest'

describe('index.css is the one motion vocabulary', () => {
  const css = readFileSync(join(__dirname, '../../index.css'), 'utf8')

  test('the size-named duration tier is gone', () => {
    expect(css).not.toMatch(/--duration-(micro|base|enter)\s*:/)
  })

  test('every animation named in the file has a keyframe to run', () => {
    const referenced = [
      ...css.matchAll(/animation:\s*([A-Za-z][\w-]*)/g),
      ...css.matchAll(/--animate-[\w-]+:\s*([A-Za-z][\w-]*)/g),
    ]
      .map((m) => m[1]!)
      .filter((name) => !['none', 'inherit', 'initial', 'unset', 'revert'].includes(name))
    const defined = new Set([...css.matchAll(/@keyframes\s+([A-Za-z][\w-]*)/g)].map((m) => m[1]!))
    expect(referenced.length).toBeGreaterThan(0)
    expect([...new Set(referenced)].filter((name) => !defined.has(name))).toEqual([])
  })

  test.each(['--motion-stagger', '--motion-slide', '--ease-slide'])(
    '%s is declared outside @theme, where it cannot be tree-shaken',
    (token) => {
      const themeBlocks = [...css.matchAll(/@theme\s*\{/g)].map((m) => {
        let depth = 0
        let i = m.index + m[0].length - 1
        do {
          if (css[i] === '{') depth++
          else if (css[i] === '}') depth--
          i++
        } while (depth > 0 && i < css.length)
        return css.slice(m.index, i)
      })
      const declared = new RegExp(`${token}\\s*:`)
      expect(themeBlocks.some((b) => declared.test(b))).toBe(false)
      expect(css).toMatch(declared)
    },
  )

  test('compiled reduced-motion rules cover state-prefixed overlay entrances and exits', async () => {
    const utilities = [...css.matchAll(/@utility motion-(?:in|out)-[\w-]+\s*\{/g)]
      .map((match) => {
        let depth = 0
        let i = match.index + match[0].length - 1
        do {
          if (css[i] === '{') depth++
          else if (css[i] === '}') depth--
          i++
        } while (depth > 0 && i < css.length)
        return css.slice(match.index, i)
      })
      .join('\n')
    const compiler = await compile(
      `${utilities}
@custom-variant data-open (&[data-state="open"]);
@custom-variant data-closed (&[data-state="closed"]);
@tailwind utilities;`,
      {
        base: join(__dirname, '../../../../..'),
      },
    )
    const built = compiler.build([
      'data-open:motion-in-origin',
      'data-closed:motion-out-origin',
      'data-open:motion-in-fade',
      'data-closed:motion-out-fade',
    ])

    expect(built).toMatch(/@media \(prefers-reduced-motion: reduce\)/)
    expect(built).toMatch(/data-open\\:motion-in-origin[^}]*animation:\s*motion-in-fade 150ms/)
    expect(built).toMatch(/data-closed\\:motion-out-origin[^}]*animation:\s*motion-out-fade 150ms/)
    expect(built).toMatch(/data-open\\:motion-in-fade[^}]*animation-duration:\s*150ms/)
    expect(built).toMatch(/data-closed\\:motion-out-fade[^}]*animation-duration:\s*150ms/)
  })
})
