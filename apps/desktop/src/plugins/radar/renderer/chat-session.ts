/**
 * The Radar chat's session (docs/features/radar.md, Ask Radar): the one
 * assistant session of this vault while it runs, and how to send to it: the
 * next turn of the session that is there, or the first of a new one,
 * briefed as Radar's assistant (`assistant.ts`).
 */
import { atom, useAtom, useAtomValue, useSetAtom } from 'jotai'
import { toast } from 'sonner'
import { activeRemoteAtom, useAgentService, type AgentSessionRow } from '@/plugin-api'
import { RADAR_CHAT } from '../shared/item-chats'
import { assistantPrompt, OVERVIEW } from './assistant'
import { chatSessionsAtom, chatSizeAtom, shownChatAtom } from './state'

/** The sessions while there is no agent. */
export const NO_ROWS = atom<readonly AgentSessionRow[]>([])

/** The chat's session in this vault while it runs, and how to send to it. */
export function useRadarChat(): {
  /** Null with no agent part: the chat and the field are not offered. */
  available: boolean
  session: AgentSessionRow | null
  /** Send an ask: the session's next turn, or a new session's first. */
  ask: (text: string) => Promise<boolean>
  /** Forget this session and start a new one with an overview. */
  fresh: () => Promise<boolean>
} {
  const agent = useAgentService()
  const remote = useAtomValue(activeRemoteAtom)
  const [sessions, setSessions] = useAtom(chatSessionsAtom)
  const setSize = useSetAtom(chatSizeAtom)
  const setShown = useSetAtom(shownChatAtom)
  const rows = useAtomValue(agent?.sessions ?? NO_ROWS)
  const id = remote === null ? undefined : sessions[remote]
  const session = rows.find((r) => r.id === id) ?? null

  const begin = async (ask: string): Promise<boolean> => {
    if (agent === null || remote === null) return false
    const res = await agent.begin({ name: 'Radar chat', prompt: assistantPrompt(ask) })
    if (!res.ok) {
      toast(`Could not start the chat: ${res.message}`)
      return false
    }
    setSessions((s) => ({ ...s, [remote]: res.session }))
    setShown(RADAR_CHAT)
    setSize((s) => (s === 'folded' ? 'open' : s))
    return true
  }

  const ask = async (text: string): Promise<boolean> => {
    const said = text.trim() === '' ? OVERVIEW : text.trim()
    if (agent === null) return false
    if (session === null) return begin(said)
    const res = await agent.message({ session: session.id, text: said })
    if (!res.ok) {
      toast(`Could not send it: ${res.message}`)
      return false
    }
    setSize((s) => (s === 'folded' ? 'open' : s))
    return true
  }

  return { available: agent !== null, session, ask, fresh: () => begin(OVERVIEW) }
}
