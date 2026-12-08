/**
 * Radar's conversations, one per scope (docs/features/radar.md, Ask
 * Radar): the session of the chosen scope's thread while it runs, and how to
 * send to it: its next turn, or the first of a new one, briefed on that scope
 * (`assistant.ts`). And their upkeep: the older chats folded in once the
 * agent has listed the vault's sessions, and a thread forgotten when its
 * session ended or its scope went away (`shared/threads.ts`).
 */
import { atom, useAtom, useAtomValue, useSetAtom } from 'jotai'
import { useEffect, useRef } from 'react'
import { toast } from 'sonner'
import { activeRemoteAtom, useAgentService, type AgentSessionRow } from '@/plugin-api'
import { viewItems } from '../shared/rank'
import {
  foldLegacyChats,
  idleSessions,
  legacyChatsFrom,
  threadSession,
  threadsToForget,
  type SessionWatch,
  type Threads,
} from '../shared/threads'
import { inScope, scopeOfItem, scopesOf } from '../shared/scopes'
import type { ScopeId } from '../shared/receipts'
import { OVERVIEW, threadPrompt } from './assistant'
import {
  legacyChatSessionsAtom,
  legacyItemChatsAtom,
  radarAtom,
  sessionsLoadedAtom,
  sessionWatchAtom,
  shownSessionAtom,
  threadsAtom,
} from './state'
import { useScope } from './use-scope'

/** The sessions while there is no agent. */
const NO_ROWS = atom<readonly AgentSessionRow[]>([])
const NO_THREADS: Threads = {}
const NO_WATCH: SessionWatch = {}

/** The agent's sessions, empty without the agent. */
export function useSessionRows(): readonly AgentSessionRow[] {
  return useAtomValue(useAgentService()?.sessions ?? NO_ROWS)
}

/** Whether the agent has listed the open vault's sessions: until then a
 *  session missing from the list says nothing about it. */
export function useSessionsLoaded(): boolean {
  const remote = useAtomValue(activeRemoteAtom)
  const loaded = useAtomValue(sessionsLoadedAtom)
  return remote !== null && loaded === remote
}

/** The chosen scope's conversation while it runs, and how to send to it;
 *  with `about`, that scope's instead, while it exists (a question Radar
 *  asked in it is answered there). */
export function useScopeThread(about?: ScopeId): {
  /** False with no agent part: no conversation is offered. */
  available: boolean
  session: AgentSessionRow | null
  /** Its next turn, or a new conversation's first; an empty word asks for
   *  an overview. */
  say: (text: string) => Promise<boolean>
  /** Forget this conversation and start a new one with an overview. */
  fresh: () => Promise<boolean>
} {
  const agent = useAgentService()
  const remote = useAtomValue(activeRemoteAtom)
  const radar = useAtomValue(radarAtom)
  const [all, setThreads] = useAtom(threadsAtom)
  const [watches, setWatch] = useAtom(sessionWatchAtom)
  const setShown = useSetAtom(shownSessionAtom)
  const rows = useSessionRows()
  const chosen = useScope()
  const { scopes, placeOf } = chosen
  const scope =
    (about === undefined ? undefined : scopes.find((s) => s.id === about)) ?? chosen.scope
  const shows = (place: ScopeId | undefined): boolean =>
    scope.id === 'all' || (place !== undefined && inScope(scopes, place, scope.id))
  const threads = remote === null ? NO_THREADS : (all[remote] ?? NO_THREADS)
  const watch = remote === null ? NO_WATCH : (watches[remote] ?? NO_WATCH)
  const live = new Set(rows.map((r) => r.id))
  const id = threadSession(threads, scope.id, live, watch)
  const session = rows.find((r) => r.id === id) ?? null

  const begin = async (ask: string): Promise<boolean> => {
    if (agent === null || remote === null) return false
    const items = radar === null ? [] : viewItems(radar.view).filter((i) => shows(placeOf(i.id)))
    const res = await agent.begin({
      name: scope.kind === 'all' ? 'Radar' : `Radar: ${scope.title}`,
      prompt: threadPrompt(scope, items, ask),
    })
    if (!res.ok) {
      toast(`Could not start the conversation: ${res.message}`)
      return false
    }
    setWatch(remote, (w) => ({ ...w, [res.session]: 'begun' }))
    setThreads(remote, (t) => ({ ...t, [scope.id]: { session: res.session } }))
    setShown(null)
    return true
  }

  const say = async (text: string): Promise<boolean> => {
    const said = text.trim() === '' ? OVERVIEW : text.trim()
    if (agent === null) return false
    if (session === null) return begin(said)
    const res = await agent.message({ session: session.id, text: said })
    if (!res.ok) {
      toast(`Could not send it: ${res.message}`)
      return false
    }
    setShown(null)
    return true
  }

  return { available: agent !== null, session, say, fresh: () => begin(OVERVIEW) }
}

/** Keep this vault's threads in step: fold the older chats in once Radar is
 *  read and the agent has listed the vault's sessions, note the sessions seen
 *  running, and forget a thread whose scope went away or whose session ended.
 *  A session is stopped only while idle: one mid-turn is left to finish.
 *  Mounted once, in Radar's view, whichever tab is in front. */
export function useThreadUpkeep(): void {
  const agent = useAgentService()
  const remote = useAtomValue(activeRemoteAtom)
  const radar = useAtomValue(radarAtom)
  const [all, setThreads] = useAtom(threadsAtom)
  const [watches, setWatch] = useAtom(sessionWatchAtom)
  const [legacyRadar, setLegacyRadar] = useAtom(legacyChatSessionsAtom)
  const [legacyItems, setLegacyItems] = useAtom(legacyItemChatsAtom)
  const rows = useSessionRows()
  const loaded = useSessionsLoaded()
  // A stop in flight is not asked twice: StrictMode runs a mount's effect
  // twice with the same threads.
  const stopping = useRef(new Set<string>())

  useEffect(() => {
    if (agent === null || remote === null) return
    const live = new Set(rows.map((r) => r.id))
    const stop = (sessions: readonly string[]) => {
      for (const session of sessions) {
        if (stopping.current.has(session)) continue
        stopping.current.add(session)
        void agent
          .stop({ session })
          .then((res) => {
            if (!res.ok) toast(`Could not stop a conversation: ${res.message}`)
          })
          .finally(() => stopping.current.delete(session))
      }
    }
    const threads = all[remote] ?? NO_THREADS
    const watch = watches[remote] ?? NO_WATCH

    // The older chats, once Radar can say where their items belong and the
    // agent can say which of their sessions run.
    const legacy = legacyChatsFrom(legacyRadar, legacyItems, remote)
    if (
      radar !== null &&
      loaded &&
      (legacy.radar !== undefined || Object.keys(legacy.items).length > 0)
    ) {
      const open = new Set(viewItems(radar.view).map((i) => i.id))
      const folded = foldLegacyChats(
        threads,
        legacy,
        (id) => (open.has(id) ? scopeOfItem(radar, id) : null),
        rows,
      )
      let wrote = JSON.stringify(folded.threads) !== JSON.stringify(threads)
      if (wrote) setThreads(remote, () => folded.threads)
      // What is left running stays kept, to fold again once it is idle.
      const kept = (stored: unknown, value: unknown): Record<string, unknown> => {
        const { [remote]: _gone, ...rest } =
          typeof stored === 'object' && stored !== null ? (stored as Record<string, unknown>) : {}
        return value === undefined ? rest : { ...rest, [remote]: value }
      }
      const items = Object.entries(folded.keep.items)
      if (folded.keep.radar !== legacy.radar) {
        wrote = true
        setLegacyRadar(kept(legacyRadar, folded.keep.radar))
      }
      if (items.length !== Object.keys(legacy.items).length) {
        wrote = true
        setLegacyItems(
          kept(
            legacyItems,
            items.length === 0
              ? undefined
              : Object.fromEntries(items.map(([id, session]) => [id, { session }])),
          ),
        )
      }
      stop(folded.stop)
      // Only a session mid-turn is left of them: the upkeep goes on.
      if (wrote) return
    }

    const seen = Object.values(threads)
      .map((t) => t!.session)
      .filter((s) => live.has(s) && watch[s] !== 'live')
    if (seen.length > 0) {
      setWatch(remote, (w) => ({
        ...w,
        ...Object.fromEntries(seen.map((s) => [s, 'live' as const])),
      }))
    }
    const scopes = radar === null ? null : new Set(scopesOf(radar).map((s) => s.id))
    const gone = threadsToForget(threads, { scopes, live, watch, loaded })
    if (gone.length === 0) return
    stop(
      idleSessions(
        gone.map((scope) => threads[scope]!.session),
        rows,
      ),
    )
    setThreads(remote, (t) =>
      Object.fromEntries(
        Object.entries(t).filter(([scope]) => !(gone as string[]).includes(scope)),
      ),
    )
  }, [
    agent,
    remote,
    radar,
    all,
    rows,
    watches,
    loaded,
    legacyRadar,
    legacyItems,
    setThreads,
    setWatch,
    setLegacyRadar,
    setLegacyItems,
  ])
}
