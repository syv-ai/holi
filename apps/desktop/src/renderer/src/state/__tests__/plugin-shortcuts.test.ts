import { describe, expect, it } from 'vitest'
import { pluginSidebarShortcuts, resolveShortcut, liveShortcuts, SHORTCUTS } from '@/lib/shortcuts'

const contributions = (items: readonly { id: string; label: string; shortcut?: string }[]) => items

describe('plugin sidebar shortcuts', () => {
  it('accepts a free declaration and dispatches it to its destination id', () => {
    const table = [
      ...SHORTCUTS,
      ...pluginSidebarShortcuts(
        contributions([{ id: 'reports', label: 'Reports', shortcut: '⌘⇧R' }]),
      ),
    ]
    const event = new KeyboardEvent('keydown', { key: 'r', metaKey: true, shiftKey: true })
    const match = resolveShortcut(
      event,
      {
        mac: true,
        target: 'page',
        dialogOpen: false,
        live: new Set(['sidebar.reports']),
      },
      table,
    )
    expect(match?.shortcut.id).toBe('sidebar.reports')
    expect(
      liveShortcuts(new Set(['sidebar.reports']), table).some((line) => line.specs.includes('⌘⇧R')),
    ).toBe(true)
  })

  it('rejects built-in, earlier plugin, and malformed declarations without replacing them', () => {
    const shortcuts = pluginSidebarShortcuts(
      contributions([
        { id: 'reserved', label: 'Reserved', shortcut: '⌘K' },
        { id: 'platform', label: 'Platform alias', shortcut: '⌘Tab' },
        { id: 'first', label: 'First', shortcut: '⌘⇧R' },
        { id: 'second', label: 'Second', shortcut: '⇧⌘R' },
        { id: 'invalid', label: 'Invalid', shortcut: 'R' },
      ]),
    )
    expect(shortcuts.map((shortcut) => shortcut.id)).toEqual(['sidebar.first'])
    expect(liveShortcuts(new Set(['sidebar.second']), [...SHORTCUTS, ...shortcuts])).toEqual([])
  })
})
