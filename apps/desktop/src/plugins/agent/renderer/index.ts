import { atom } from 'jotai'
import { Astroid } from 'lucide-react'
import type { RendererPlugin, SurfaceTabLook } from '@/plugin-api'
import { AGENT_INFO } from '../info'
import { AgentSurface } from './agent-surface'
import { agentIndicator } from './lib/notices'
import { AGENT_SERVICE } from './service'
import { SessionActions } from './session-actions'
import { AgentsView } from './agents/agents-view'
import { agentsViewOf } from './state/agents-view'
import { AgentsNavigation, AgentsSidebar } from './agents/agents-sidebar'
import { agentsStatusAtom } from './state/agents-status'
import { showHistoryAtom } from './state/agents-view'
import { inboxEvents, inboxVault } from './state/inbox'
import { newSessionAtom, sessionListVault, sessionTabLookAtom } from './state/session-list'
import {
  AGENT_SURFACE,
  agentEvents,
  agentLeaveGuardAtom,
  agentSessionsAtom,
  agentTerminalsAtom,
  agentVault,
  terminalLabel,
  type AgentSession,
} from './state/sessions'
import { agentMenuEntriesAtom, runAgentMenuEntryAtom } from './state/command-menu'
import {
  loadProvidersAtom,
  pickedProviderAtom,
  providerEvents,
  providersAtom,
} from './state/providers'
import { startConversationViewAtom } from './state/session-view'
import {
  cleanupDocumentSessionAtom,
  documentSessionAvailableAtom,
  startDocumentSessionAtom,
} from './state/document-session'
import { TurnReview } from './turn-review'
import { AgentStatusItem } from './sessions/agent-status-item'
import { closeAgentWindowTabs } from './state/tab-close'

const tabLooksAtom = atom((get): readonly SurfaceTabLook[] => {
  const sessions = get(agentSessionsAtom)
  return get(agentTerminalsAtom).map((t) => {
    const label = terminalLabel(t, sessions)
    const session = sessions.find((s) => s.id === t.launchedFor)
    if (session === undefined) return { id: t.id, label }
    const indicator = agentIndicator(session)
    return { id: t.id, label, dot: indicator.dot, tooltip: indicator.title }
  })
})

let sessionInVault: ((id: string) => AgentSession | undefined) | undefined

export const agentRenderer: RendererPlugin = {
  info: AGENT_INFO,
  events: { ...agentEvents, ...inboxEvents, ...providerEvents },
  surfaces: [
    {
      kind: AGENT_SURFACE,
      label: 'Agents',
      icon: Astroid,
      render: AgentSurface,
      keepMounted: true,
      unlisted: true,
      headerActions: SessionActions,
      tabs: tabLooksAtom,
      keepsFocusedNote: true,
    },
  ],
  rail: [
    {
      surface: AGENT_SURFACE,
      order: 60,
      live: atom((get) => get(agentSessionsAtom).length > 0),
    },
  ],
  agentsMode: {
    navigation: AgentsNavigation,
    sidebar: AgentsSidebar,
    main: AgentsView,
    keepsSelectionMounted: (selection) => {
      const view = agentsViewOf(selection)
      return (
        view.kind === 'session' &&
        !(view.id.length === 8 && sessionInVault?.(view.id)?.provider === 'pi')
      )
    },
    status: agentsStatusAtom,
    tabLook: sessionTabLookAtom,
    newSession: newSessionAtom,
    overview: showHistoryAtom,
  },
  drawers: [TurnReview],
  statusItems: [{ id: 'sessions', side: 'right', order: 10, Component: AgentStatusItem }],
  leaveGuard: agentLeaveGuardAtom,
  windowClosing: closeAgentWindowTabs,
  vault: (remote, store) => {
    const lookup = (id: string) => store.get(agentSessionsAtom).find((session) => session.id === id)
    sessionInVault = lookup
    const offAgent = agentVault(remote, store)
    const offList = sessionListVault(store)
    const offInbox = inboxVault(remote, store)
    void store.set(loadProvidersAtom)
    return () => {
      if (sessionInVault === lookup) sessionInVault = undefined
      offInbox()
      offList()
      offAgent()
      store.set(providersAtom, { kind: 'loading' })
      store.set(pickedProviderAtom, null)
    }
  },
  agentsSlot: { start: startConversationViewAtom },
  documentSession: {
    available: documentSessionAvailableAtom,
    start: startDocumentSessionAtom,
    cleanup: cleanupDocumentSessionAtom,
  },
  agent: AGENT_SERVICE,
  commandMenu: { entries: agentMenuEntriesAtom, run: runAgentMenuEntryAtom },
}
