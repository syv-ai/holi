/**
 * What Focus itself keeps (docs/features/radar.md, Focus): the tasks the
 * person sent this run, which stay out of the open slots until they come
 * back; the returns they dismissed, kept on this machine per vault so the
 * same return does not stand again; and which open task is expanded.
 */
import { atom, useAtom, useAtomValue } from 'jotai'
import { atomWithStorage } from 'jotai/utils'
import { activeRemoteAtom } from '@/plugin-api'
import type { Sent } from '../../shared/focus'
import type { Item } from '../../shared/rank'

/** The tasks sent from Focus, per vault by remote, then by item id. Not
 *  kept: a reload shows them again, as what an agent is at stays hidden by
 *  its own state. */
const sentAtom = atom<Readonly<Record<string, Readonly<Record<string, Sent>>>>>({})

const NO_SENT: Readonly<Record<string, Sent>> = {}

/** The tasks sent in the open vault, and marking one sent or not. */
export function useSent(): {
  sent: Readonly<Record<string, Sent>>
  mark: (item: Item) => void
  unmark: (itemId: string) => void
} {
  const remote = useAtomValue(activeRemoteAtom)
  const [all, setAll] = useAtom(sentAtom)
  const sent = remote === null ? NO_SENT : (all[remote] ?? NO_SENT)
  const update = (f: (s: Readonly<Record<string, Sent>>) => Record<string, Sent>): void => {
    if (remote === null) return
    setAll((a) => ({ ...a, [remote]: f(a[remote] ?? NO_SENT) }))
  }
  return {
    sent,
    mark: (item) =>
      update((s) => ({
        ...s,
        [item.id]: { version: item.version, at: new Date().toISOString() },
      })),
    unmark: (itemId) =>
      update((s) => {
        const { [itemId]: _gone, ...rest } = s
        return rest
      }),
  }
}

/** The dismissed returns kept at most per vault, the newest. */
const DISMISSED_KEPT = 300

/** As kept: read only through `useDismissed`, which checks it. */
const storedDismissedAtom = atomWithStorage<unknown>('holi:radar:focusDismissed', {})

const NO_KEYS: readonly string[] = []

/** The open vault's dismissed returns, by their keys, as kept: whatever is
 *  not a list of keys reads as none. */
function keysOf(stored: unknown, remote: string | null): readonly string[] {
  if (remote === null || typeof stored !== 'object' || stored === null) return NO_KEYS
  const list = (stored as Record<string, unknown>)[remote]
  return Array.isArray(list) ? list.filter((k): k is string => typeof k === 'string') : NO_KEYS
}

/** The returns dismissed in the open vault, and dismissing more. */
export function useDismissed(): {
  dismissed: ReadonlySet<string>
  dismiss: (keys: readonly string[]) => void
} {
  const remote = useAtomValue(activeRemoteAtom)
  const [stored, setStored] = useAtom(storedDismissedAtom)
  const keys = keysOf(stored, remote)
  return {
    dismissed: new Set(keys),
    dismiss: (more) => {
      if (remote === null || more.length === 0) return
      setStored((s: unknown) => {
        const had = keysOf(s, remote)
        const next = [...had.filter((k) => !more.includes(k)), ...more].slice(-DISMISSED_KEPT)
        return { ...(typeof s === 'object' && s !== null ? s : {}), [remote]: next }
      })
    },
  }
}

/** The open task expanded, by item id; null for the first. */
export const expandedTaskAtom = atom<string | null>(null)

/** Whether Focus's conversation stands open: null until the person folds or
 *  opens it, which follows whether the scope has a conversation. */
export const focusChatOpenAtom = atom<boolean | null>(null)
