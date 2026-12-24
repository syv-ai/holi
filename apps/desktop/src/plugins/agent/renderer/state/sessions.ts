import { atom } from 'jotai'
import type { AgentProviderId } from '@holi/shared'
import { agentCap } from '../agent-cap'
import { sessionsWorthAsking } from '../lib/notices'
import { receivePtyData } from '../lib/session-terminals'
import {
  activeRemoteAtom,
  activeVaultSettingsAtom,
  activeSurfaceIdAtom,
  closeSurfaceTabsAtom,
  type PluginEventHandler,
  type PluginStore,
} from '@/plugin-api'
import { resetTurnReviewAtom, turnReviewOpenAtom } from './turns'
import { observeAgentTabCloses } from './tab-close'

export const AGENT_SURFACE = 'agent'

type SessionState = 'needs-you' | 'working' | 'idle'

export interface AgentSession {
  id: string
  provider: AgentProviderId
  name: string
  state: SessionState
  outcome?: 'completed' | 'failed' | 'aborted'
  error?: string
  waitingFor?: string
  contextPercent?: number
  model?: string
  usage?: { input?: number; output?: number; total?: number; cost?: number }
  startedAt?: number
  conversationId?: string
  message?: string
  copying?: boolean
  closed?: boolean
  signIn?: boolean
}

export interface AgentTerminal {
  id: string
  launchedFor: string | null
  title: string
}

export const agentSessionsAtom = atom<AgentSession[]>([])

export const agentHistoryAtom = atom<AgentSession[]>([])

interface AgentHistory {
  sessions: AgentSession[]
  gap: 'unreadable' | 'set-aside' | null
}

/** @public */
export const historyGapAtom = atom<AgentHistory['gap']>(null)

const setHistoryAtom = atom(null, (_get, set, { sessions, gap }: AgentHistory) => {
  set(agentHistoryAtom, sessions)
  set(historyGapAtom, gap)
})

export const reloadHistoryAtom = atom(null, async (get, set) => {
  const remote = get(activeRemoteAtom)
  if (remote === null) return
  const history = await agentCap.history(remote)
  if (get(activeRemoteAtom) === remote && get(activeVaultSettingsAtom)?.agentHistory === true)
    set(setHistoryAtom, history)
})

export const agentTerminalsAtom = atom<AgentTerminal[]>([])

const activeSessionAtom = atom<AgentSession | null>((get) => {
  const sessions = get(agentSessionsAtom)
  const terminals = get(agentTerminalsAtom)
  const byId = (id: string | null) =>
    id === null ? null : (sessions.find((s) => s.id === id) ?? null)
  const tabId = get(activeSurfaceIdAtom(AGENT_SURFACE))
  if (tabId !== null) {
    const selectedSessionId = tabId.startsWith('session:') ? tabId.slice(8) : tabId
    const selectedSession = byId(selectedSessionId)
    if (selectedSession !== null) return selectedSession
    const shown = byId(terminals.find((t) => t.id === tabId)?.launchedFor ?? null)
    if (shown !== null) return shown
  }
  for (const t of [...terminals].reverse()) {
    const s = byId(t.launchedFor)
    if (s !== null) return s
  }
  return null
})

export const NEW_SESSION = 'New session'

const titleText = (terminal: AgentTerminal): string =>
  terminal.title.replace(/^[^\p{L}\p{N}]+\s+/u, '').trim()

const titleIsList = (terminal: AgentTerminal): boolean =>
  /\bclaude agents$/.test(titleText(terminal))

export function sessionTitled(
  terminal: AgentTerminal,
  sessions: AgentSession[],
): AgentSession | null {
  const title = titleText(terminal)
  if (title === '' || title === NEW_SESSION) return null
  const named = sessions.filter((s) => s.name === title)
  return named.length === 1 ? named[0]! : null
}

export function terminalLabel(terminal: AgentTerminal | null, sessions: AgentSession[]): string {
  if (terminal === null) return 'Agents'
  if (titleText(terminal) === '') {
    if (terminal.launchedFor === null) return 'Agents'
    return sessions.find((s) => s.id === terminal.launchedFor)?.name ?? NEW_SESSION
  }
  if (titleIsList(terminal)) return 'Agents'
  return sessionTitled(terminal, sessions)?.name ?? NEW_SESSION
}

export type AgentTarget = string | 'new'

export const askTargetsAtom = atom((get) =>
  get(agentSessionsAtom)
    .filter((s) => s.state !== 'needs-you')
    .map((s) => ({ id: s.id, name: s.name })),
)

export const defaultAgentTargetAtom = atom<AgentTarget>((get) => {
  const active = get(activeSessionAtom)
  if (active === null || active.state === 'needs-you') return 'new'
  return active.id
})

const FALLBACK_GEOMETRY = { cols: 80, rows: 24 }

export const agentGeometryAtom = atom(FALLBACK_GEOMETRY)

export const agentLeaveGuardAtom = atom((get): string | null => {
  const busy = sessionsWorthAsking(get(agentSessionsAtom))
  const one = busy[0]
  if (one === undefined) return null
  const why =
    busy.length > 1
      ? `${busy.length} sessions are still running.`
      : one.state === 'needs-you'
        ? `${one.name} is waiting for you to answer something.`
        : `${one.name} is part way through a turn.`
  return (
    `${why} Leaving this vault stops every session in it. ` +
    'What they have already ' +
    'written stays in it, and each conversation stays in the agents list, where it ' +
    'picks up where it left off.'
  )
})

export const agentEvents: Readonly<Record<string, PluginEventHandler>> = {
  'pty-data': ({ payload }) => receivePtyData(payload),
  sessions: ({ remote, payload }, store) => {
    if (remote === store.get(activeRemoteAtom))
      store.set(agentSessionsAtom, payload as AgentSession[])
  },
  history: ({ remote, payload }, store) => {
    if (remote === store.get(activeRemoteAtom) && store.get(activeVaultSettingsAtom)?.agentHistory)
      store.set(setHistoryAtom, payload as AgentHistory)
  },
  terminals: ({ remote, payload }, store) => {
    if (remote === store.get(activeRemoteAtom)) {
      store.set(agentTerminalsAtom, payload as AgentTerminal[])
    }
  },
}

export function agentVault(remote: string, store: PluginStore): () => void {
  let disposed = false
  let sessionsReady = false
  let terminalsReady = false
  const current = () => !disposed && store.get(activeRemoteAtom) === remote
  const prune = () => {
    if (!current() || !sessionsReady || !terminalsReady) return
    store.set(
      closeSurfaceTabsAtom,
      AGENT_SURFACE,
      store.get(agentTerminalsAtom).map((t) => t.id),
      remote,
    )
  }
  const sessionsAsked = store.get(agentSessionsAtom)
  const terminalsAsked = store.get(agentTerminalsAtom)
  let historyGeneration = 0
  let historyEnabled: boolean | undefined
  const refreshHistory = (): void => {
    const next = store.get(activeVaultSettingsAtom)?.agentHistory === true
    if (next === historyEnabled) return
    historyEnabled = next
    const request = ++historyGeneration
    if (!next) {
      store.set(setHistoryAtom, { sessions: [], gap: null })
      return
    }
    const asked = store.get(agentHistoryAtom)
    void agentCap
      .history(remote)
      .then((history) => {
        if (current() && request === historyGeneration && store.get(agentHistoryAtom) === asked)
          store.set(setHistoryAtom, history)
      })
      .catch((error: unknown) => console.error('[agent] history:', error))
  }
  const offHistory = store.sub(activeVaultSettingsAtom, refreshHistory)
  refreshHistory()
  void agentCap.sessions(remote).then((list) => {
    if (current() && store.get(agentSessionsAtom) === sessionsAsked)
      store.set(agentSessionsAtom, list)
    sessionsReady = true
    prune()
  })
  void agentCap.terminals(remote).then((list) => {
    if (current() && store.get(agentTerminalsAtom) === terminalsAsked)
      store.set(agentTerminalsAtom, list)
    terminalsReady = true
    prune()
  })

  const offSessions = store.sub(agentSessionsAtom, () => {
    sessionsReady = true
    prune()
  })
  const offGone = store.sub(agentTerminalsAtom, () => {
    terminalsReady = true
    prune()
  })

  const offTabs = observeAgentTabCloses(remote, store)

  return () => {
    disposed = true
    offGone()
    offHistory()
    offSessions()
    offTabs()
    store.set(agentSessionsAtom, [])
    store.set(setHistoryAtom, { sessions: [], gap: null })
    store.set(agentTerminalsAtom, [])
    store.set(resetTurnReviewAtom)
    store.set(turnReviewOpenAtom, false)
  }
}
