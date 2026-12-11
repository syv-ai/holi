import { expect, test } from 'vitest'
import { CompletionContext, acceptCompletion } from '@codemirror/autocomplete'
import { EditorState } from '@codemirror/state'
import { keymap } from '@codemirror/view'
import { SETTINGS_FILE, SETTINGS_LOCAL_FILE } from '@holi/shared'
import { settingsCompletion, settingsCompletionSource } from '../settings-completion'
import { plainTextExtensions } from '../extensions'

function suggest(doc: string, explicit = false) {
  const state = EditorState.create({ doc })
  const context = new CompletionContext(state, doc.length, explicit)
  return settingsCompletionSource()(context)
}

const labels = (doc: string, explicit?: boolean): string[] =>
  (suggest(doc, explicit)?.options ?? []).map((o) => o.label)

test('a boolean setting offers true and false', () => {
  expect(labels('dailyNotes: ')).toEqual(['true', 'false'])
})

test('an enum offers its values, with the pane’s own wording beside them', () => {
  const result = suggest('colorScheme: ')
  expect(result?.options.map((o) => o.label)).toEqual(['system', 'light', 'dark'])
  expect(result?.options.map((o) => o.detail)).toEqual(['Match my system', 'Light', 'Dark'])
})

test('a number offers the sizes the pane offers — a suggestion is not a closed set', () => {
  const result = suggest('maxCommittedFileBytes: ')
  expect(result?.options.map((o) => o.label)).toContain('10485760')
  expect(result?.options.map((o) => o.detail)).toContain('10 MB')
})

test('a hooks flag offers true and false, though it is not a setting by name', () => {
  expect(labels('  relink: ')).toEqual(['true', 'false'])
})

test('completes a partly typed value, replacing only what was typed', () => {
  const result = suggest('editorFont: ser')
  expect(result?.from).toBe('editorFont: '.length)
  expect(result?.options.map((o) => o.label)).toContain('serif')
})

test('completes a key, and types the colon for you', () => {
  const result = suggest('edi')
  expect(result?.from).toBe(0)
  const option = result?.options.find((o) => o.label === 'editorFont')
  expect(option?.apply).toBe('editorFont: ')
})

test('offers every setting, in either file', () => {
  expect(labels('', true)).toContain('colorScheme')
  expect(labels('', true)).toContain('dailyNotes')
})

test('an empty line stays quiet unless you ask', () => {
  expect(suggest('', false)).toBeNull()
  expect(suggest('', true)).not.toBeNull()
})

test('a commented-out line still completes', () => {
  expect(labels('# editorFont: ')).toContain('serif')
})

test('nothing at all outside the settings files', () => {
  expect(settingsCompletion('notes/whatever.md')).toEqual([])
  expect(settingsCompletion(SETTINGS_FILE).length).toBeGreaterThan(0)
  expect(settingsCompletion(SETTINGS_LOCAL_FILE).length).toBeGreaterThan(0)
})

test('the completion keys outrank the indent keys', () => {
  const state = EditorState.create({ extensions: plainTextExtensions(SETTINGS_FILE) })
  const bindings = state.facet(keymap).flat()
  const first = (key: string): number => bindings.findIndex((b) => b.key === key)
  const completionEnter = bindings.findIndex((b) => b.key === 'Enter' && b.run === acceptCompletion)
  expect(completionEnter).toBeGreaterThanOrEqual(0)
  expect(first('Enter')).toBe(completionEnter)
  expect(bindings.findIndex((b) => b.key === 'Tab' && b.run === acceptCompletion)).toBeLessThan(
    bindings.findIndex((b) => b.key === 'Tab' && b.run !== acceptCompletion),
  )
})
