import { useAtom, useSetAtom } from 'jotai'
import { useEffect, useRef } from 'react'

import { agentsSelectionAtom, type AgentsSelection } from '@/state/agents-slots'
import { shellWorkspaceAtom } from '@/state/shell-tabs'
import { openingBeside } from '@/state/alt-open'
import { openInSplit, openTab } from '@/state/shell-workspace'
import { AGENTS_HOME_KEY, isDestinationKey, parseTabKey, sessionKey } from '@/state/tab-descriptor'

function keyForSelection(selection: AgentsSelection | null): string {
  return selection === null || selection.id === 'new' ? AGENTS_HOME_KEY : sessionKey(selection)
}

function selectionForKey(key: string | null): AgentsSelection | null {
  const tab = key === null ? null : parseTabKey(key)
  return tab?.kind === 'session' && tab.owner === 'agent' ? { owner: tab.owner, id: tab.id } : null
}

function replaceable(key: string): boolean {
  const kind = parseTabKey(key)?.kind
  return kind === 'new' || kind === 'agents-home'
}

export function useSessionTabs(focusedKey: string | null): void {
  const [selection, setSelection] = useAtom(agentsSelectionAtom)
  const setWorkspace = useSetAtom(shellWorkspaceAtom)
  const wrote = useRef<AgentsSelection | null>(selection)

  useEffect(() => {
    if (selection === wrote.current) return
    wrote.current = selection
    if (selection !== null && selection.owner !== 'agent') return
    const key = keyForSelection(selection)
    const beside = openingBeside()
    setWorkspace((ws) => (beside ? openInSplit(ws, key) : openTab(ws, key, replaceable)))
  }, [selection, setWorkspace])

  useEffect(() => {
    if (focusedKey !== null && isDestinationKey(focusedKey)) return
    const focusedTab = focusedKey === null ? null : parseTabKey(focusedKey)
    if (focusedTab?.kind === 'session' && focusedTab.owner !== 'agent') return
    const next = selectionForKey(focusedKey)
    const current = wrote.current
    const same =
      next === null
        ? current === null
        : current !== null && current.owner === next.owner && current.id === next.id
    if (same) return
    wrote.current = next
    setSelection(next)
  }, [focusedKey, setSelection])
}
