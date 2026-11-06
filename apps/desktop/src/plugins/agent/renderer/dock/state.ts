/**
 * The dock's own state: the small chat that is open (a session's, or a new
 * task's), the menu's panel, where the bubbles sit, and the verbs the dock
 * adds to the agent's: start a task from a description, and reply.
 */
import { atom } from 'jotai'
import { atomWithStorage } from 'jotai/utils'
import { toast } from 'sonner'
import { activeRemoteAtom } from '@/plugin-api'
import { agentCap } from '../agent-cap'
import { showHistoryAtom } from '../state/agents-view'
import { newSessionProviderAtom, providerLabel, providersAtom } from '../state/providers'
import { agentGeometryAtom } from '../state/sessions'
import type { DockGroup } from './layout'

/** Where a small chat opens from: the bubble's box in the layer, so the card
 *  sits beside it. */
export interface Anchor {
  left: number
  top: number
  width: number
  height: number
}

/** The small chat that is open: a session's, by job id, or a new task's. */
export type DockChat =
  | {
      kind: 'session'
      id: string
      anchor: Anchor
      /** A task just described, shown until its transcript has it. */
      prompt?: string
    }
  | { kind: 'new' }

export const dockChatAtom = atom<DockChat | null>(null)

/** The menu's panel: what needs you, every conversation, or the rest. */
export type DockPanelView = 'inbox' | 'history' | 'more'
export const dockPanelAtom = atom<DockPanelView | null>(null)

/** Whether a dock is drawn: the `dock` setting can turn it off. */
export const dockMountedAtom = atom(false)

/** Where the bubbles the person dragged out sit, on this machine. */
export const dockGroupsAtom = atomWithStorage<DockGroup[]>('holi.agent-dock.groups', [])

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
export const startTaskAtom = atom(
  null,
  async (get, set, args: { text: string; anchor: Anchor }): Promise<Sent> => {
    const remote = get(activeRemoteAtom)
    const text = args.text.trim()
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
    set(dockChatAtom, { kind: 'session', id: res.sessionId, anchor: args.anchor, prompt: text })
    return { ok: true }
  },
)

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
