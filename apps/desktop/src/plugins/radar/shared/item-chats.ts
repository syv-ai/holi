/**
 * The chats about one item each (docs/features/radar.md, Next up): beside
 * the Radar chat, one session per item the person said something about, so
 * each starts on a clean context and runs beside the others. What is kept of
 * them, which show, which are forgotten, and which the folded rail points
 * at.
 */

/** The Radar chat, among the chats the panel can show; any other is an
 *  item's id. */
export const RADAR_CHAT = 'radar'

/** An item's chat: its session, and the item's title for its chip. */
interface ItemChat {
  session: string
  title: string
}

/** A vault's item chats, by item id. */
export type ItemChats = Readonly<Record<string, ItemChat>>

/** What this window knows of a session: it began it, or saw it run. */
export type ChatWatch = Readonly<Record<string, 'begun' | 'live'>>

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

const isItemChat = (v: unknown): v is ItemChat =>
  isRecord(v) && typeof v.session === 'string' && typeof v.title === 'string'

/** The item chats kept on this machine, by vault, as read back from
 *  storage: whatever is not one is dropped. */
export function itemChatsFrom(stored: unknown): Readonly<Record<string, ItemChats>> {
  if (!isRecord(stored)) return {}
  const out: Record<string, ItemChats> = {}
  for (const [remote, chats] of Object.entries(stored)) {
    if (!isRecord(chats)) continue
    out[remote] = Object.fromEntries(
      Object.entries(chats).filter((e): e is [string, ItemChat] => isItemChat(e[1])),
    )
  }
  return out
}

/** The items whose chat has a chip: its session runs, or this window began
 *  it and the agent does not list it yet. One kept from an earlier run whose
 *  session is not there has none; the next word about it starts anew. */
export function shownItemChats(
  chats: ItemChats,
  live: ReadonlySet<string>,
  watch: ChatWatch,
): string[] {
  return Object.entries(chats)
    .filter(([, c]) => live.has(c.session) || watch[c.session] === 'begun')
    .map(([id]) => id)
}

/** The item chats to stop and forget: the item is no longer open in Radar
 *  (`open`, its open ids; null before Radar is loaded), or the session ran
 *  here and has ended. */
export function itemChatsToForget(
  chats: ItemChats,
  at: { open: ReadonlySet<string> | null; live: ReadonlySet<string>; watch: ChatWatch },
): string[] {
  return Object.entries(chats)
    .filter(
      ([id, c]) =>
        (at.open !== null && !at.open.has(id)) ||
        (at.watch[c.session] === 'live' && !at.live.has(c.session)),
    )
    .map(([id]) => id)
}

/** The chat the folded rail opens on: the first that needs the person, the
 *  Radar chat before the items' in their order; null while none does. */
export function chatThatNeedsYou(
  radar: { state?: string } | null,
  items: readonly { id: string; state?: string }[],
): string | null {
  if (radar?.state === 'needs-you') return RADAR_CHAT
  return items.find((i) => i.state === 'needs-you')?.id ?? null
}
