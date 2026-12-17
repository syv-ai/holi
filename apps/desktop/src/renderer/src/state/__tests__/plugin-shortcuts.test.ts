import { describe, expect, it } from 'vitest'
import { pluginSidebarShortcuts, resolveShortcut, liveShortcuts, SHORTCUTS } from '@/lib/shortcuts'

describe('plugin sidebar shortcuts', () => {
  it.each([true, false])('opens an accepted destination on platform mac=%s', (mac) => {
    const table = [
      ...SHORTCUTS,
      ...pluginSidebarShortcuts([{ id: 'reports', label: 'Reports', shortcut: '⇧⌘L' }]),
    ]
    const event = new KeyboardEvent('keydown', {
      key: 'l',
      code: 'KeyL',
      metaKey: mac,
      ctrlKey: !mac,
      shiftKey: true,
    })
    const context = {
      mac,
      target: 'page' as const,
      dialogOpen: false,
      live: new Set(['plugin.sidebar.reports']),
    }
    expect(resolveShortcut(event, context, table)?.shortcut.id).toBe('plugin.sidebar.reports')
    expect(liveShortcuts(context.live, table).some((line) => line.specs.includes('⇧⌘L'))).toBe(true)
    expect(resolveShortcut(event, { ...context, live: new Set<string>() }, table)).toBeNull()
  })

  it.each([true, false])('allows News to use ⇧⌘N on platform mac=%s', (mac) => {
    const accepted = pluginSidebarShortcuts([{ id: 'news', label: 'News', shortcut: '⇧⌘N' }])
    const table = [...SHORTCUTS, ...accepted]
    const context = {
      mac,
      target: 'page' as const,
      dialogOpen: false,
      live: new Set(['plugin.sidebar.news']),
    }
    expect(accepted).toHaveLength(1)
    expect(
      resolveShortcut(
        new KeyboardEvent('keydown', {
          key: 'n',
          metaKey: mac,
          ctrlKey: !mac,
          shiftKey: true,
        }),
        context,
        table,
      )?.shortcut.id,
    ).toBe('plugin.sidebar.news')
  })

  it('keeps built-in and earlier plugin bindings when later declarations conflict', () => {
    const accepted = pluginSidebarShortcuts([
      { id: 'documents', label: 'Documents', shortcut: '⇧⌘L' },
      { id: 'second', label: 'Second', shortcut: '⌘⇧L' },
      { id: 'search', label: 'Search', shortcut: '⌘K' },
      { id: 'alias', label: 'Alias', shortcut: '⌃K' },
      { id: 'window', label: 'Window', shortcut: '⇧⌘W' },
      { id: 'tools', label: 'Tools', shortcut: '⇧⌃I' },
      { id: 'paste', label: 'Paste', shortcut: '⇧⌘V' },
      { id: 'zoom', label: 'Zoom', shortcut: '⌘=' },
      { id: 'invalid', label: 'Invalid', shortcut: 'R' },
    ])
    const table = [...SHORTCUTS, ...accepted]
    const context = {
      mac: true,
      target: 'page' as const,
      dialogOpen: false,
      live: new Set([...SHORTCUTS, ...accepted].map((row) => row.id)),
    }
    expect(
      resolveShortcut(
        new KeyboardEvent('keydown', { key: 'l', shiftKey: true, metaKey: true }),
        context,
        table,
      )?.shortcut.id,
    ).toBe('plugin.sidebar.documents')
    expect(
      resolveShortcut(new KeyboardEvent('keydown', { key: 'k', metaKey: true }), context, table)
        ?.shortcut.id,
    ).toBe('search.open')
    expect(
      liveShortcuts(
        new Set([
          'plugin.sidebar.second',
          'plugin.sidebar.search',
          'plugin.sidebar.alias',
          'plugin.sidebar.window',
          'plugin.sidebar.tools',
          'plugin.sidebar.paste',
          'plugin.sidebar.zoom',
          'plugin.sidebar.invalid',
        ]),
        table,
      ),
    ).toEqual([])
  })

  it('allows a free shifted arrow without taking the unshifted split action', () => {
    const accepted = pluginSidebarShortcuts([
      { id: 'next', label: 'Next', shortcut: '⇧⌥ArrowRight' },
      { id: 'split', label: 'Split override', shortcut: '⌥ArrowRight' },
      { id: 'vim', label: 'Vim override', shortcut: '⌥L' },
    ])
    expect(accepted).toHaveLength(1)
    const table = [...SHORTCUTS, ...accepted]
    const context = {
      mac: true,
      target: 'page' as const,
      dialogOpen: false,
      live: new Set(['split.next', 'plugin.sidebar.next']),
    }
    const key = { key: 'ArrowRight', code: 'ArrowRight', altKey: true }
    expect(
      resolveShortcut(new KeyboardEvent('keydown', { ...key, shiftKey: true }), context, table)
        ?.shortcut.id,
    ).toBe('plugin.sidebar.next')
    expect(
      resolveShortcut(new KeyboardEvent('keydown', key), { ...context, capture: true }, table)
        ?.shortcut.id,
    ).toBe('split.next')
  })
})
