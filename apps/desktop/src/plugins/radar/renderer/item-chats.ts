/**
 * The chats about one item each (docs/features/radar.md, Next up): a word
 * about an item starts a session of its own, briefed on that item only
 * (`assistant.ts`), whose first turn the agent takes as the person's own;
 * a second word while it runs is its next turn. Each is forgotten, and
 * stopped, when its item leaves Radar or its chip is closed, and forgotten
 * when its session ends (`shared/item-chats.ts`).
 */
import { useAtom, useAtomValue, useSetAtom } from 'jotai'
import { useEffect, useRef } from 'react'
import { toast } from 'sonner'
import { activeRemoteAtom, useAgentService, type AgentSessionRow } from '@/plugin-api'
import { RADAR_CHAT, itemChatsToForget, shownItemChats, type ItemChats } from '../shared/item-chats'
import { viewItems, type Item } from '../shared/rank'
import { itemPrompt } from './assistant'
import { chatWatchAtom, chatSizeAtom, itemChatsAtom, radarAtom, shownChatAtom } from './state'
import { NO_ROWS } from './chat-session'

/** An item's chat with a chip, and its session while the agent lists it. */
export interface ShownItemChat {
  id: string
  title: string
  session: string
  row: AgentSessionRow | null
}

const NO_CHATS: ItemChats = {}

/** This vault's item chats that have a chip, and how to talk to them. */
export function useItemChats(): {
  chats: readonly ShownItemChat[]
  /** A word about `item`: its chat's next turn, or a new chat's first. */
  say: (item: Item, text: string) => Promise<boolean>
  /** Stop an item's chat and forget it. */
  close: (id: string) => Promise<void>
} {
  const agent = useAgentService()
  const remote = useAtomValue(activeRemoteAtom)
  const radar = useAtomValue(radarAtom)
  const [all, setChats] = useAtom(itemChatsAtom)
  const [watch, setWatch] = useAtom(chatWatchAtom)
  const [shown, setShown] = useAtom(shownChatAtom)
  const setSize = useSetAtom(chatSizeAtom)
  const rows = useAtomValue(agent?.sessions ?? NO_ROWS)
  const stored = remote === null ? NO_CHATS : (all[remote] ?? NO_CHATS)
  const live = new Set(rows.map((r) => r.id))
  const chats = shownItemChats(stored, live, watch).map((id) => ({
    id,
    title: stored[id]!.title,
    session: stored[id]!.session,
    row: rows.find((r) => r.id === stored[id]!.session) ?? null,
  }))

  const show = (id: string) => {
    setShown(id)
    setSize((s) => (s === 'folded' ? 'open' : s))
  }

  const say = async (item: Item, text: string): Promise<boolean> => {
    if (agent === null || remote === null) return false
    const chat = chats.find((c) => c.id === item.id)
    if (chat !== undefined) {
      const res = await agent.message({ session: chat.session, text })
      if (!res.ok) {
        toast(`Could not send it: ${res.message}`)
        return false
      }
      show(item.id)
      return true
    }
    const kase = radar?.cases.find((c) => !c.done && c.open.some((i) => i.id === item.id)) ?? null
    const res = await agent.begin({
      name: `Radar: ${item.title}`,
      prompt: itemPrompt(item, text, kase),
    })
    if (!res.ok) {
      toast(`Could not start the chat: ${res.message}`)
      return false
    }
    setWatch((w) => ({ ...w, [res.session]: 'begun' }))
    setChats(remote, (c) => ({ ...c, [item.id]: { session: res.session, title: item.title } }))
    show(item.id)
    return true
  }

  const close = async (id: string): Promise<void> => {
    const chat = remote === null ? undefined : stored[id]
    if (agent === null || remote === null || chat === undefined) return
    setChats(remote, ({ [id]: _gone, ...rest }) => rest)
    if (shown === id) setShown(RADAR_CHAT)
    const res = await agent.stop({ session: chat.session })
    if (!res.ok) toast(`Could not stop the chat: ${res.message}`)
  }

  return { chats, say, close }
}

/** Keep this vault's item chats in step: note the sessions seen running,
 *  and stop and forget a chat whose item left Radar or whose session ended.
 *  Mounted once, with the panel, folded or open. */
export function useItemChatUpkeep(): void {
  const agent = useAgentService()
  const remote = useAtomValue(activeRemoteAtom)
  const radar = useAtomValue(radarAtom)
  const [all, setChats] = useAtom(itemChatsAtom)
  const [watch, setWatch] = useAtom(chatWatchAtom)
  const [shown, setShown] = useAtom(shownChatAtom)
  const rows = useAtomValue(agent?.sessions ?? NO_ROWS)
  // A stop in flight is not asked twice: StrictMode runs a mount's effect
  // twice with the same chats.
  const stopping = useRef(new Set<string>())

  useEffect(() => {
    if (agent === null || remote === null) return
    const stored = all[remote] ?? NO_CHATS
    const live = new Set(rows.map((r) => r.id))
    const seen = Object.values(stored)
      .map((c) => c.session)
      .filter((s) => live.has(s) && watch[s] !== 'live')
    if (seen.length > 0)
      setWatch((w) => ({ ...w, ...Object.fromEntries(seen.map((s) => [s, 'live' as const])) }))
    const open = radar === null ? null : new Set(viewItems(radar.view).map((i) => i.id))
    const gone = itemChatsToForget(stored, { open, live, watch })
    if (gone.length === 0) return
    for (const id of gone) {
      const session = stored[id]!.session
      if (!live.has(session) || stopping.current.has(session)) continue
      stopping.current.add(session)
      void agent
        .stop({ session })
        .then((res) => {
          if (!res.ok) toast(`Could not stop a chat: ${res.message}`)
        })
        .finally(() => stopping.current.delete(session))
    }
    setChats(remote, (c) =>
      Object.fromEntries(Object.entries(c).filter(([id]) => !gone.includes(id))),
    )
    if (gone.includes(shown)) setShown(RADAR_CHAT)
  }, [agent, remote, radar, all, rows, watch, shown, setChats, setWatch, setShown])
}
