import { createStore } from 'jotai'
import { describe, expect, test } from 'vitest'

import { openTabAtom, shellWorkspaceAtom } from '@/state/shell-tabs'
import { openInSplit, setSticky } from '@/state/shell-workspace'
import { parseTabKey, tabKey } from '@/state/tab-descriptor'

const CALENDAR = { kind: 'app', id: 'calendar' } as const

describe('the Calendar destination', () => {
  test('uses its registered app identity, deduplicates, and preserves the saved workspace even with beside', () => {
    const store = createStore()
    const calendarTab = tabKey(CALENDAR)

    store.set(openTabAtom, { kind: 'doc', path: 'Today.md' })
    store.set(shellWorkspaceAtom, (ws) => setSticky(openInSplit(ws, 'Plan.md'), 'Today.md', true))
    const saved = store.get(shellWorkspaceAtom)
    store.set(openTabAtom, CALENDAR)
    const visited = store.get(shellWorkspaceAtom)
    expect(visited).toEqual({
      ...saved,
      destination: calendarTab,
      recent: [calendarTab, ...saved.recent],
    })
    expect(parseTabKey(visited.destination!)).toEqual(CALENDAR)

    store.set(openTabAtom, CALENDAR)
    expect(store.get(shellWorkspaceAtom)).toBe(visited)
    store.set(openTabAtom, CALENDAR, { beside: true })
    expect(store.get(shellWorkspaceAtom)).toBe(visited)

    store.set(openTabAtom, { kind: 'doc', path: 'Plan.md' })
    expect(store.get(shellWorkspaceAtom)).toEqual({
      ...saved,
      recent: [...saved.recent, calendarTab],
    })
  })
})
