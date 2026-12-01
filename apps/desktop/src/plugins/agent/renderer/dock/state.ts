/**
 * The state of what the agents open over the page: the small chat that is
 * open (a session's, or a new task's), the Inbox panel, the order of the
 * chat heads, the head being dragged to Archive, the bubble over a head that
 * finished or waits on you, and the verbs the dock adds to the agent's:
 * start a task from a description, and reply.
 */
import { atom } from 'jotai'
import { toast } from 'sonner'
import { activeRemoteAtom } from '@/plugin-api'
import { agentCap } from '../agent-cap'
import { showHistoryAtom } from '../state/agents-view'
import { newSessionProviderAtom, providerLabel, providersAtom } from '../state/providers'
import type { SessionRow } from '../state/session-list'
import { agentGeometryAtom } from '../state/sessions'

/** The small chat that is open: a session's, by job id, or a new task's. */
export type DockChat =
  | {
      kind: 'session'
      id: string
      /** The middle of the orb it opened from, across the window, so the
       *  card sits over it. Without one (a task just started, whose orb is
       *  not drawn yet) it sits where the new task's card was. */
      x?: number
      /** A task just described, shown until its transcript has it. */
      prompt?: string
    }
  | { kind: 'new' }

export const dockChatAtom = atom<DockChat | null>(null)

/** The tray's panel: what needs you, every conversation, or the rest. */
export type DockPanelView = 'inbox' | 'history' | 'more'
export const dockPanelAtom = atom<DockPanelView | null>(null)

/** Whether the agents are in the dock: the `dock` setting can turn it off. */
export const dockMountedAtom = atom(false)

/** The head being dragged: its row, where the press began and where the
 *  pointer is now, in the window, and whether it is over Archive. */
interface HeadDrag {
  key: string
  startX: number
  x: number
  y: number
  overArchive: boolean
}
export const headDragAtom = atom<HeadDrag | null>(null)

/** The open rows' keys in the order their heads stand (`keepOrder`). Kept
 *  for the run of Holi only: after a restart the heads start in the
 *  Sessions list's order. */
export const headOrderAtom = atom<readonly string[]>([])

/** The bubble over a head: what it says, for which session, and when it went
 *  up (a new one for the same session is a new bubble). */
export interface DockNotice {
  key: string
  id: string
  kind: 'done' | 'needs-you'
  at: number
}
export const dockNoticeAtom = atom<DockNotice | null>(null)

/** The middle of a session's head across the window, when it is drawn: where
 *  its chat or its bubble sits. */
export function headCenter(id: string): number | undefined {
  if (typeof document === 'undefined') return undefined
  const el = document.querySelector(
    `[data-slot="dock-head"][data-job="${id.replace(/["\\]/g, '\\$&')}"]`,
  )
  if (el === null) return undefined
  const box = el.getBoundingClientRect()
  return box.left + box.width / 2
}

/** The session an orb's menu asked to delete, while its dialog asks. */
export const dockDeletingAtom = atom<SessionRow | null>(null)

/**
 * ⌘J and ⇧⌘A: describe a new task. Where this machine has turned the dock
 * off, History in a tab instead.
 */
export const showDockAtom = atom(null, (get, set): void => {
  if (!get(dockMountedAtom)) {
    set(showHistoryAtom)
    return
  }
  set(dockPanelAtom, null)
  set(dockChatAtom, { kind: 'new' })
})

type Sent = { ok: true } | { ok: false; message: string }

/**
 * A new task: a session in the default agent whose first turn is the
 * description, named from it. The small chat stays open on it. No terminal is
 * kept for it: the chat reads its transcript, and its terminal opens only
 * when asked for.
 */
export const startTaskAtom = atom(null, async (get, set, described: string): Promise<Sent> => {
  const remote = get(activeRemoteAtom)
  const text = described.trim()
  if (remote === null) return { ok: false, message: 'No vault is open.' }
  if (text === '') return { ok: false, message: 'Describe the task first.' }
  const provider = get(newSessionProviderAtom)
  const res = await agentCap.start(remote, {
    provider,
    prompt: text,
    name: text.split('\n')[0]!.slice(0, 80),
    ...get(agentGeometryAtom),
  })
  if (!res.ok) {
    const message = `Couldn't start ${providerLabel(get(providersAtom), provider)}. ${res.message}`
    toast.error(message)
    return { ok: false, message }
  }
  void agentCap.detach(remote, { id: res.terminalId })
  set(dockChatAtom, { kind: 'session', id: res.sessionId, prompt: text })
  return { ok: true }
})

/** A reply to a running session: its next turn, or read after the step in
 *  flight when it is working. */
export const replyAtom = atom(
  null,
  async (get, _set, args: { id: string; text: string }): Promise<Sent> => {
    const remote = get(activeRemoteAtom)
    if (remote === null) return { ok: false, message: 'No vault is open.' }
    try {
      await agentCap.message(remote, { session: args.id, text: args.text })
      return { ok: true }
    } catch (err) {
      return { ok: false, message: err instanceof Error ? err.message : String(err) }
    }
  },
)
