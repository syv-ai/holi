import { atom } from 'jotai'
import { activeVaultSettingsAtom, agentsSelectionAtom, appModeAtom } from '@/plugin-api'

const AGENT_OWNER = 'agent'

export type AgentsView =
  | { kind: 'home' }
  | { kind: 'inbox' }
  | { kind: 'history' }
  | { kind: 'memory' }
  | { kind: 'session'; id: string }
  | { kind: 'slot'; owner: string; id: string }

export function agentsViewOf(sel: { owner: string; id: string } | null): AgentsView {
  if (sel === null) return { kind: 'home' }
  if (sel.owner !== AGENT_OWNER) return { kind: 'slot', owner: sel.owner, id: sel.id }
  if (sel.id === 'new') return { kind: 'home' }
  if (sel.id === 'inbox') return { kind: 'inbox' }
  if (sel.id === 'history') return { kind: 'history' }
  if (sel.id === 'memory') return { kind: 'memory' }
  const [kind, ...rest] = sel.id.split(':')
  if (kind === 'session') return { kind: 'session', id: rest.join(':') }
  return { kind: 'home' }
}

export const agentsViewAtom = atom(
  (get): AgentsView => agentsViewOf(get(agentsSelectionAtom)),
  (_get, set, view: AgentsView) => {
    if (view.kind === 'home') set(agentsSelectionAtom, { owner: AGENT_OWNER, id: 'new' })
    else if (view.kind === 'inbox') set(agentsSelectionAtom, { owner: AGENT_OWNER, id: 'inbox' })
    else if (view.kind === 'history')
      set(agentsSelectionAtom, { owner: AGENT_OWNER, id: 'history' })
    else if (view.kind === 'memory') set(agentsSelectionAtom, { owner: AGENT_OWNER, id: 'memory' })
    else if (view.kind === 'slot') set(agentsSelectionAtom, { owner: view.owner, id: view.id })
    else set(agentsSelectionAtom, { owner: AGENT_OWNER, id: `session:${view.id}` })
  },
)

export const viewTerminalsAtom = atom<Record<string, string>>({})

export const historyFocusAtom = atom(0)

export const showHistoryAtom = atom(null, (get, set) => {
  set(appModeAtom, 'agents')
  if (!get(activeVaultSettingsAtom)?.agentHistory) {
    set(agentsViewAtom, { kind: 'home' })
    return
  }
  set(agentsViewAtom, { kind: 'history' })
  set(historyFocusAtom, (n) => n + 1)
})
