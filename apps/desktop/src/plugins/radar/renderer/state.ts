/**
 * Radar as the window knows it: main's last payload (the ranked view, each
 * source's health and triage's state), kept in step by the `radar` event,
 * and the few things the window itself decides (whether the quick add has
 * focus asked of it).
 */
import { atom } from 'jotai'
import { atomWithStorage } from 'jotai/utils'
import { Plus, Radar } from 'lucide-react'
import { toast } from 'sonner'
import {
  activeRemoteAtom,
  openPathAtom,
  openTabAtom,
  type CommandMenuEntry,
  type PluginEventHandler,
  type PluginStore,
} from '@/plugin-api'
import type { RadarPayload } from '../main/radar'
import { RADAR_CHAT, itemChatsFrom, type ChatWatch, type ItemChats } from '../shared/item-chats'
import type { HeldOrder } from '../shared/project-rank'
import type { Item } from '../shared/rank'
import { radarCap } from './radar-cap'

export const RADAR_APP = 'radar'

/** Main's last word; null until it answers. */
export const radarAtom = atom<RadarPayload | null>(null)
export const radarErrorAtom = atom<string | null>(null)

export type RadarTab = 'overview' | 'time'

/** The window's tab. */
export const radarTabAtom = atom<RadarTab>('overview')

export type OverviewGroup = 'priority' | 'project'

/** How the Overview lists the items. */
export const overviewGroupAtom = atom<OverviewGroup>('project')

/** New task's dialog, open on the project it was asked from; null closed. */
export const newTaskAtom = atom<{ project?: string } | null>(null)

/** The board's column order for this app session, per vault
 *  (`nextOrder`): gone on a restart, so the board ranks afresh. */
export const projectOrderAtom = atom<({ remote: string } & HeldOrder) | null>(null)

/** An item whose start the person enlarged to edit the whole prompt, with
 *  what they had written so far (`start-dialog.tsx`). */
export const clarifyAtom = atom<{
  item: Item
  on: SendTo
  note: string
  project: string
  /** Close the item's Dash task once this starts elsewhere. */
  closeOld: boolean
} | null>(null)

/** Where work on an item goes: a Holi agent session, a Dash task, or a new
 *  chat in the Claude app. */
export type SendTo = 'agent' | 'dash' | 'claude'

/** Where Send to an agent last sent work, chosen first next time: kept on
 *  this machine. */
export const sendToAtom = atomWithStorage<SendTo>('holi:radar:sendTo', 'agent')

/** The projects an item can be in: every one named or with work, by name. */
export const projectChoices = (radar: RadarPayload): string[] =>
  [...new Set([...radar.projectNames, ...radar.view.projects])].sort((a, b) => a.localeCompare(b))

/** The item whose whole text is open in the side sheet, by id. */
export const shownItemAtom = atom<string | null>(null)

/** The case open in its side sheet, by its file's path. */
export const shownCaseAtom = atom<string | null>(null)

/** The cases opened out of their one line, by path, per vault
 *  (`case-card.tsx`): every case starts minimized. Kept on this machine,
 *  since it is how this person looks at the board, not anything about the
 *  case. */
export const expandedCasesAtom = atomWithStorage<Readonly<Record<string, readonly string[]>>>(
  'holi:radar:expandedCases',
  {},
)

/** How far the board is zoomed (`projects-board.tsx`), 1 for full size:
 *  kept on this machine, like the expanded cases. */
export const boardZoomAtom = atomWithStorage('holi:radar:boardZoom', 1)

/** The item Close with a note is open on (`done-note-dialog.tsx`); null
 *  closed. */
export const doneNoteAtom = atom<Item | null>(null)

/** The Radar chat on Radar's right (`radar-chat.tsx`): folded to a rail,
 *  open, or wide. Kept on this machine. */
export type ChatSize = 'folded' | 'open' | 'wide'
export const chatSizeAtom = atomWithStorage<ChatSize>('holi:radar:chatSize', 'open')

/** The Radar assistant's session in each vault, by remote: one chat that
 *  stays, whatever is asked of it, until the person starts a new one. Kept
 *  on this machine, since the session runs here. */
export const chatSessionsAtom = atomWithStorage<Readonly<Record<string, string>>>(
  'holi:radar:chatSessions',
  {},
)

/** As kept: read only through `itemChatsAtom`, which checks it. */
const storedItemChatsAtom = atomWithStorage<unknown>('holi:radar:itemChats', {})

/** The chats about one item each (`item-chats.ts`), per vault by remote,
 *  then by item id. Kept on this machine, like the Radar chat's session. */
export const itemChatsAtom = atom(
  (get) => itemChatsFrom(get(storedItemChatsAtom)),
  (get, set, remote: string, update: (chats: ItemChats) => ItemChats): void => {
    const all = get(itemChatsAtom)
    set(storedItemChatsAtom, { ...all, [remote]: update(all[remote] ?? {}) })
  },
)

/** Which chat the panel shows: `RADAR_CHAT` or an item's id. */
export const shownChatAtom = atom<string>(RADAR_CHAT)

/** The item chats' sessions this window began or saw run, so one that ended
 *  is told from one the agent does not list yet. */
export const chatWatchAtom = atom<ChatWatch>({})

/** Whether New project's dialog is open. */
export const newProjectAtom = atom(false)

/** A failure in words to show. */
export function message(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

/** Bring the Radar app forward, or open it. */
export const openRadarAtom = atom(null, (_get, set): void => {
  set(openTabAtom, { kind: 'app', id: RADAR_APP })
})

export const loadRadarAtom = atom(null, async (get, set): Promise<void> => {
  const remote = get(activeRemoteAtom)
  if (remote === null) return
  set(radarErrorAtom, null)
  try {
    set(radarAtom, await radarCap.state(remote))
  } catch (e) {
    set(radarErrorAtom, message(e))
  }
})

/** Open `Radar/radar.yaml`, made from its template when missing. */
export const editProjectsAtom = atom(null, async (get, set): Promise<void> => {
  const remote = get(activeRemoteAtom)
  if (remote === null) return
  const { path } = await radarCap.projects(remote)
  set(openPathAtom, path)
})

export const radarEvents: Readonly<Record<string, PluginEventHandler>> = {
  radar: ({ remote, payload }, store) => {
    if (remote !== store.get(activeRemoteAtom)) return
    const p = payload as RadarPayload | null
    if (p?.view === undefined) return
    store.set(radarAtom, p)
    store.set(radarErrorAtom, null)
  },
  // A notice while Holi is in front, where no banner shows: a toast.
  notice: ({ remote, payload }, store) => {
    if (remote !== store.get(activeRemoteAtom)) return
    const n = payload as { title?: unknown; body?: unknown } | null
    if (typeof n?.title !== 'string') return
    toast(n.title, {
      ...(typeof n.body === 'string' ? { description: n.body } : {}),
      action: { label: 'Open', onClick: () => store.set(openRadarAtom) },
    })
  },
  // A notice was clicked.
  open: ({ remote }, store) => {
    if (remote !== store.get(activeRemoteAtom)) return
    store.set(openRadarAtom)
    // A block's end asks how it went, at the top of the Overview.
    if (store.get(radarAtom)?.focus != null) store.set(radarTabAtom, 'overview')
  },
}

/** While `remote` is open: its Radar, forgotten when it closes. */
export function radarVault(_remote: string, store: PluginStore): () => void {
  void store.set(loadRadarAtom)
  return () => {
    store.set(radarAtom, null)
    store.set(radarErrorAtom, null)
  }
}

export const radarMenuEntriesAtom = atom<readonly CommandMenuEntry[]>([
  { id: 'open', label: 'Radar', group: 'go', icon: Radar, keywords: ['next', 'work', 'todo'] },
  {
    id: 'add',
    label: 'New Radar task',
    group: 'action',
    icon: Plus,
    keywords: ['task', 'todo', 'add', 'new'],
  },
])

export const runRadarMenuEntryAtom = atom(null, (_get, set, id: string): void => {
  set(openRadarAtom)
  if (id === 'add') {
    set(radarTabAtom, 'overview')
    set(newTaskAtom, {})
  }
})
