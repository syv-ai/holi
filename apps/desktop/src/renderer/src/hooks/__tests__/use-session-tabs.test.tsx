import { act, renderHook } from '@testing-library/react'
import { createStore, Provider, useAtomValue } from 'jotai'
import type { ReactNode } from 'react'
import { expect, test } from 'vitest'

import { agentsSelectionAtom } from '@/state/agents-slots'
import { shellWorkspaceAtom } from '@/state/shell-tabs'
import {
  allTabs,
  focusedTab,
  focusedView,
  openInSplit,
  openTab,
  stepMember,
} from '@/state/shell-workspace'
import { AGENTS_HOME_KEY, sessionKey } from '@/state/tab-descriptor'

import { useSessionTabs } from '../use-session-tabs'

function useShellSide() {
  const ws = useAtomValue(shellWorkspaceAtom)
  useSessionTabs(focusedView(ws))
  return ws
}

function setup() {
  const store = createStore()
  const wrapper = ({ children }: { children: ReactNode }) => (
    <Provider store={store}>{children}</Provider>
  )
  const hook = renderHook(useShellSide, { wrapper })
  return { store, hook }
}

const ONE = { owner: 'agent', id: 'one' }

test('selecting another plugin owner leaves its session out of agent tabs', () => {
  const { store } = setup()
  act(() => store.set(agentsSelectionAtom, { owner: 'automations', id: 'run-one' }))
  expect(allTabs(store.get(shellWorkspaceAtom))).toEqual([])
  act(() =>
    store.set(shellWorkspaceAtom, (ws) =>
      openTab(ws, sessionKey({ owner: 'automations', id: 'run-one' })),
    ),
  )
  expect(store.get(agentsSelectionAtom)).toEqual({ owner: 'automations', id: 'run-one' })
})

test('picking a session opens it as a tab', () => {
  const { store } = setup()
  act(() => store.set(agentsSelectionAtom, { ...ONE }))
  const ws = store.get(shellWorkspaceAtom)
  expect(focusedTab(ws)).toBe(sessionKey(ONE))
})

test('picking it again after looking elsewhere focuses its tab, not a copy', () => {
  const { store } = setup()
  act(() => store.set(agentsSelectionAtom, { ...ONE }))
  act(() => store.set(shellWorkspaceAtom, (ws) => openTab(ws, 'Notes/A.md')))
  expect(store.get(agentsSelectionAtom)).toBeNull()
  act(() => store.set(agentsSelectionAtom, { ...ONE }))
  const ws = store.get(shellWorkspaceAtom)
  expect(focusedTab(ws)).toBe(sessionKey(ONE))
  expect(allTabs(ws).filter((t) => t === sessionKey(ONE))).toHaveLength(1)
})

test('the focused session tab is the selection the sidebar marks', () => {
  const { store } = setup()
  act(() => store.set(shellWorkspaceAtom, (ws) => openTab(ws, sessionKey(ONE))))
  expect(store.get(agentsSelectionAtom)).toEqual(ONE)
})

test("a new chat from the Agents home takes the home tab's place", () => {
  const { store } = setup()
  act(() => store.set(agentsSelectionAtom, { owner: 'chat', id: 'new' }))
  expect(focusedTab(store.get(shellWorkspaceAtom))).toBe(AGENTS_HOME_KEY)
  act(() => store.set(agentsSelectionAtom, { ...ONE }))
  expect(allTabs(store.get(shellWorkspaceAtom))).toEqual([sessionKey(ONE)])
})

test('inside a split the selection follows the focused member', () => {
  const { store } = setup()
  act(() =>
    store.set(shellWorkspaceAtom, (ws) => openInSplit(openTab(ws, 'Notes/A.md'), sessionKey(ONE))),
  )
  expect(store.get(agentsSelectionAtom)).toEqual(ONE)
  act(() => store.set(shellWorkspaceAtom, (ws) => stepMember(ws, 1)))
  expect(store.get(agentsSelectionAtom)).toBeNull()
})

test('visiting a destination preserves the hidden session selection and workspace', () => {
  const { store } = setup()
  act(() => store.set(agentsSelectionAtom, { ...ONE }))
  const before = store.get(shellWorkspaceAtom)
  act(() => store.set(shellWorkspaceAtom, (ws) => openTab(ws, 'holi:app:mail')))
  expect(store.get(agentsSelectionAtom)).toEqual(ONE)
  expect(allTabs(store.get(shellWorkspaceAtom))).toEqual(allTabs(before))
  act(() => store.set(shellWorkspaceAtom, (ws) => openTab(ws, sessionKey(ONE))))
  expect(focusedView(store.get(shellWorkspaceAtom))).toBe(sessionKey(ONE))
})
