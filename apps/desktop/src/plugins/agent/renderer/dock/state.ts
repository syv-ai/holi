/**
 * The state of what the agents open over the page: the small chat that is
 * open (a session's, or a new task's), the Inbox panel, the orb being
 * dragged to another space, and the verbs the dock adds to the agent's:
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

/** The orb being dragged: its row, where the pointer is in the window, and
 *  the space under it, if any. */
export interface OrbDrag {
  key: string
  x: number
  y: number
  over: string | null
}
export const orbDragAtom = atom<OrbDrag | null>(null)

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
