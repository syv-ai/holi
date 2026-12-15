import { describe, expect, it } from 'vitest'
import { pluginSidebarShortcuts, resolveShortcut, liveShortcuts, SHORTCUTS } from '@/lib/shortcuts'

const contributions = (items: readonly { id: string; label: string; shortcut?: string }[]) => items

describe('plugin sidebar shortcuts', () => {
  it('accepts a free declaration and dispatches it to its destination id', () => {
    const table = [
      ...SHORTCUTS,
      ...pluginSidebarShortcuts(
        contributions([{ id: 'reports', label: 'Reports', shortcut: '⌘⌥R' }]),
      ),
    ]
    const event = new KeyboardEvent('keydown', { key: 'r', metaKey: true, altKey: true })
    const match = resolveShortcut(
      event,
      {
        mac: true,
        target: 'page',
        dialogOpen: false,
        live: new Set(['plugin.sidebar.reports']),
      },
      table,
    )
    expect(match?.shortcut.id).toBe('plugin.sidebar.reports')
    expect(
      liveShortcuts(new Set(['plugin.sidebar.reports']), table).some((line) =>
        line.specs.includes('⌘⌥R'),
      ),
    ).toBe(true)
  })

  it('reserves native menu chords, preserves core ids, and rejects duplicate destinations', () => {
    const shortcuts = pluginSidebarShortcuts(
      contributions([
        { id: 'documents', label: 'Documents', shortcut: '⌘⌥E' },
        { id: 'one', label: 'One', shortcut: '⌘⇧Q' },
        { id: 'two', label: 'Two', shortcut: '⌘⇧Q' },
        { id: 'duplicate', label: 'First', shortcut: '⌘⇧X' },
        { id: 'duplicate', label: 'Second', shortcut: '⌘⇧Y' },
        { id: 'native', label: 'Native', shortcut: '⌘⇧W' },
      ]),
    )
    expect(shortcuts.map((shortcut) => shortcut.id)).toEqual([
      'plugin.sidebar.documents',
      'plugin.sidebar.one',
      'plugin.sidebar.duplicate',
    ])
  })

  it('uses matcher aliases and allows shifted arrows when the chord is free', () => {
    const shortcuts = pluginSidebarShortcuts(
      contributions([
        { id: 'symbol', label: 'Symbol', shortcut: '⌥⌘$' },
        { id: 'alias', label: 'Alias', shortcut: '⇧⌥⌘Q' },
        { id: 'arrow', label: 'Arrow', shortcut: '⇧⌃⌥ArrowRight' },
      ]),
    )
    expect(shortcuts.map((shortcut) => shortcut.id)).toEqual([
      'plugin.sidebar.alias',
      'plugin.sidebar.arrow',
    ])
  })

  it('rejects built-in, earlier plugin, and malformed declarations without replacing them', () => {
    const shortcuts = pluginSidebarShortcuts(
      contributions([
        { id: 'reserved', label: 'Reserved', shortcut: '⌘K' },
        { id: 'platform', label: 'Platform alias', shortcut: '⌘Tab' },
        { id: 'first', label: 'First', shortcut: '⌘⌥R' },
        { id: 'second', label: 'Second', shortcut: '⌥⌘R' },
        { id: 'invalid', label: 'Invalid', shortcut: 'R' },
      ]),
    )
    expect(shortcuts.map((shortcut) => shortcut.id)).toEqual(['plugin.sidebar.first'])
    expect(liveShortcuts(new Set(['plugin.sidebar.second']), [...SHORTCUTS, ...shortcuts])).toEqual(
      [],
    )
  })
})
