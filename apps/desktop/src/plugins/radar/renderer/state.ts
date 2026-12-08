/**
 * Radar as the window knows it: main's last payload (the ranked view, each
 * source's health and triage's state), kept in step by the `radar` event,
 * and the few things the window itself decides (whether the quick add has
 * focus asked of it).
 */
import { atom, type SetStateAction } from 'jotai'
import { atomWithStorage } from 'jotai/utils'
import { Plus, Radar } from 'lucide-react'
import { toast } from 'sonner'
import {
  activeRemoteAtom,
  agentSessionRowsAtom,
  openPathAtom,
  openTabAtom,
  type CommandMenuEntry,
  type PluginEventHandler,
  type PluginStore,
} from '@/plugin-api'
import type { RadarPayload } from '../main/radar'
import {
  commandsFrom,
  threadsFrom,
  type Command,
  type SessionWatch,
  type Threads,
} from '../shared/threads'
import type { HeldOrder } from '../shared/project-rank'
import { isScopeId, type ScopeId } from '../shared/receipts'
import type { Item } from '../shared/rank'
import { radarCap } from './radar-cap'

export const RADAR_APP = 'radar'

/** Main's last word; null until it answers. */
export const radarAtom = atom<RadarPayload | null>(null)
export const radarErrorAtom = atom<string | null>(null)

export type RadarTab = 'overview' | 'focus' | 'time'

const TABS: readonly unknown[] = ['overview', 'focus', 'time']

/** As kept: read only through `radarTabAtom`, which checks it. */
const storedTabAtom = atomWithStorage<unknown>('holi:radar:tab', 'overview')

/** The window's tab: the board, Focus, or the week. Kept on this machine. */
export const radarTabAtom = atom(
  (get): RadarTab => {
    const tab = get(storedTabAtom)
    return TABS.includes(tab) ? (tab as RadarTab) : 'overview'
  },
  (_get, set, tab: RadarTab): void => set(storedTabAtom, tab),
)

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

/** The Radar chat docked on the right of the Overview and Time
 *  (`radar-chat.tsx`): folded to a rail, open, or wide. Kept on this
 *  machine; a size an older Holi kept that is none of these reads as open. */
export type ChatSize = 'folded' | 'open' | 'wide'
const storedChatSizeAtom = atomWithStorage<unknown>('holi:radar:chatSize', 'open')
export const chatSizeAtom = atom(
  (get): ChatSize => {
    const size = get(storedChatSizeAtom)
    return size === 'folded' || size === 'wide' ? size : 'open'
  },
  (_get, set, size: ChatSize): void => set(storedChatSizeAtom, size),
)

/** As kept: read only through `scopeAtom`, which checks it. */
const storedScopeAtom = atomWithStorage<unknown>('holi:radar:deskScope', {})

const asRecord = (v: unknown): Readonly<Record<string, unknown>> =>
  typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {}

/** The scope chosen in the open vault (Focus's rail, the chat's scope
 *  chip); everything until one is chosen. Kept on this machine per vault,
 *  by remote: it is how this person looks at Radar, nothing about the work.
 *  A scope that no longer exists is the reader's to fall back from
 *  (`knownScope`). */
export const scopeAtom = atom(
  (get): ScopeId => {
    const remote = get(activeRemoteAtom)
    const kept = remote === null ? undefined : asRecord(get(storedScopeAtom))[remote]
    return typeof kept === 'string' && isScopeId(kept) ? kept : 'all'
  },
  (get, set, scope: ScopeId): void => {
    const remote = get(activeRemoteAtom)
    if (remote === null) return
    set(storedScopeAtom, { ...asRecord(get(storedScopeAtom)), [remote]: scope })
  },
)

/** As kept: read only through `threadsAtom`, which checks it. */
const storedThreadsAtom = atomWithStorage<unknown>('holi:radar:threads', {})

/** The conversations, one per scope (`threads.ts`), per vault by remote,
 *  then by scope. Kept on this machine, since the sessions run here. */
export const threadsAtom = atom(
  (get) => threadsFrom(get(storedThreadsAtom)),
  (get, set, remote: string, update: (threads: Threads) => Threads): void => {
    const all = get(threadsAtom)
    set(storedThreadsAtom, { ...all, [remote]: update(all[remote] ?? {}) })
  },
)

/** What an older Holi kept, read once to fold into the threads and then
 *  cleared (`threads.ts`): the one Radar chat's session per vault, and one
 *  chat per item. */
export const legacyChatSessionsAtom = atomWithStorage<unknown>('holi:radar:chatSessions', {})
export const legacyItemChatsAtom = atomWithStorage<unknown>('holi:radar:itemChats', {})

/** The sessions this window began or saw run, per vault by remote, so one
 *  that ended is told from one the agent does not list yet. */
export const sessionWatchAtom = atom(
  (get): Readonly<Record<string, SessionWatch>> => get(watchesAtom),
  (get, set, remote: string, update: (watch: SessionWatch) => SessionWatch): void => {
    const all = get(watchesAtom)
    set(watchesAtom, { ...all, [remote]: update(all[remote] ?? {}) })
  },
)
const watchesAtom = atom<Readonly<Record<string, SessionWatch>>>({})

/** The vault whose sessions the agent has listed since it opened; null
 *  until it has (`radarVault`). Until then its list is empty or another
 *  vault's, and a session missing from it says nothing. */
export const sessionsLoadedAtom = atom<string | null>(null)

/** As kept: read only through `commandsAtom`, which checks it. */
const storedCommandsAtom = atomWithStorage<unknown>('holi:radar:commands', {})

const NO_COMMANDS: readonly Command[] = []

/** The commands in flight in the open vault (`commands.ts`): one-line words
 *  about an item, each run in a background session until its turn is over.
 *  Kept on this machine per vault by remote, so one still running after a
 *  reload, a vault switch or Radar closed is stopped once its turn is over;
 *  what one did is in the receipts. Set for `remote`, else the open vault. */
export const commandsAtom = atom(
  (get): readonly Command[] => {
    const remote = get(activeRemoteAtom)
    return remote === null
      ? NO_COMMANDS
      : (commandsFrom(get(storedCommandsAtom))[remote] ?? NO_COMMANDS)
  },
  (get, set, update: SetStateAction<readonly Command[]>, remote?: string): void => {
    const vault = remote ?? get(activeRemoteAtom)
    if (vault === null) return
    const all = commandsFrom(get(storedCommandsAtom))
    const old = all[vault] ?? NO_COMMANDS
    const next = typeof update === 'function' ? update(old) : update
    const { [vault]: _old, ...rest } = all
    set(storedCommandsAtom, next.length === 0 ? rest : { ...rest, [vault]: next })
  },
)

/** The commands that came back this run, per vault by remote, newest
 *  last: each finished its turn and was stopped (`commands.ts`), for Focus
 *  to say so until dismissed. Not kept: a reload forgets them, as what each
 *  did is in the receipts. */
export const commandsDoneAtom = atom<Readonly<Record<string, readonly CommandDone[]>>>({})

export interface CommandDone {
  /** Its session. */
  session: string
  itemId?: string
  /** The word it was sent. */
  text: string
  /** When its turn was over, ISO. */
  at: string
}

/** What the chat's input is about: by default the item Next up shows
 *  beside the board, and in Focus the scope's conversation (`next`); an
 *  item picked, by "This is wrong" say (`item`); a question Radar asked,
 *  which the word answers (`ask`); or no item, so a word goes to the
 *  scope's conversation (`thread`). */
export type ChatTarget =
  { to: 'next' } | { to: 'item'; itemId: string } | { to: 'ask'; askId: string } | { to: 'thread' }
export const chatTargetAtom = atom<ChatTarget>({ to: 'next' })

/** The item Next up was stepped to, by id; null for the first. */
export const nextUpShownAtom = atom<string | null>(null)

/** A command's session the person opened to see (it asked for a
 *  permission), shown in place of the conversation; null for the
 *  conversation. */
export const shownSessionAtom = atom<string | null>(null)

/** Text to put in the chat's input, which takes it, focuses and clears it
 *  here: "This is wrong" on an item writes `/correct ` there. */
export const chatPrefillAtom = atom<string | null>(null)

/** Whether the input's scope picker is open (its chip, or the shortcut). */
export const scopePickerAtom = atom(false)

/** Whether the scope's conversation stands open in the docked chat. Kept
 *  on this machine. */
export const conversationOpenAtom = atomWithStorage('holi:radar:conversationOpen', true)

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
export function radarVault(remote: string, store: PluginStore): () => void {
  void store.set(loadRadarAtom)
  // The agent clears its session list as a vault closes and asks for the
  // next one's; the first new list after this turn is this vault's, and so
  // is one already there by then (the cleared list is empty). What changes
  // while the vaults switch, in this same turn, is not.
  let off: (() => void) | null = null
  let gone = false
  void Promise.resolve().then(() => {
    if (gone) return
    if (store.get(agentSessionRowsAtom).length > 0) {
      store.set(sessionsLoadedAtom, remote)
      return
    }
    off = store.sub(agentSessionRowsAtom, () => {
      store.set(sessionsLoadedAtom, remote)
      off?.()
      off = null
    })
  })
  return () => {
    gone = true
    off?.()
    if (store.get(sessionsLoadedAtom) === remote) store.set(sessionsLoadedAtom, null)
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
