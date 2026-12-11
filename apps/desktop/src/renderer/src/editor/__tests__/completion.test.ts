import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, test } from 'vitest'
import { COMPLETION_CLASS, OPTION_CLASS, holiOptionClass } from '@/editor/completion'
import { completionChrome, editorThemeSpec } from '@/editor/theme'

describe('a row we author is marked, and nothing else is', () => {
  test('our own sources name a `holi-` type, and get the class the chrome needs', () => {
    expect(holiOptionClass({ label: '/todo', type: 'holi-list-todo' })).toBe(OPTION_CLASS)
  })

  test('a library’s row is left entirely alone', () => {
    expect(holiOptionClass({ label: '2x2', type: 'table' })).toBe('')
    expect(holiOptionClass({ label: 'plain' })).toBe('')
  })
})

describe('every completion popup goes through holiCompletion', () => {
  const read = (rel: string): string =>
    readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8')

  test.each(['../extensions.ts', '../settings-completion.ts'])(
    '%s does not call autocompletion() directly',
    (file) => {
      expect(read(file)).not.toMatch(/\bautocompletion\(/)
    },
  )
})

test('the popup class is the one the chrome will look for', () => {
  expect(COMPLETION_CLASS).toBe('cm-holi-completion')
})

describe('the chrome cannot go quietly dead again', () => {
  test('every selector carries the class that wins the cascade', () => {
    for (const selector of Object.keys(completionChrome)) {
      if (selector.startsWith('@')) continue
      expect(selector).toContain(COMPLETION_CLASS)
    }
  })

  test('nothing here is a colour literal', () => {
    expect(JSON.stringify(completionChrome)).not.toMatch(/#[0-9a-fA-F]{3}/)
  })

  test('nothing in the editor theme is a hex or rgba literal', () => {
    const theme = JSON.stringify(editorThemeSpec)
    expect(theme).not.toMatch(/#[0-9a-fA-F]{3}/)
    expect(theme).not.toMatch(/rgba?\(/)
  })

  test('the markdown-table menu is left to its library', () => {
    expect(JSON.stringify(completionChrome)).not.toContain('cm-completionIcon-table')
  })
})

describe('the popup moves in the app’s vocabulary and no other', () => {
  const chrome = JSON.stringify(completionChrome)

  test('every duration comes from the motion tier', () => {
    expect(chrome).toContain('var(--motion-arrive')
    expect(chrome).toContain('var(--motion-respond')
    expect(chrome).not.toContain('var(--motion-inflight')
  })

  test('no duration is stated at the call site', () => {
    expect(chrome.replace(/var\(--[a-z-]+, ?\d+m?s\)/g, '')).not.toMatch(/\d+ms/)
  })
})
