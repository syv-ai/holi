/**
 * What Focus itself keeps (docs/features/radar.md, Focus): the tasks the
 * person sent this run, which stay out of the open slots until they come
 * back; the returns they dismissed, kept on this machine per vault so the
 * same return does not stand again; the workflow step each item was last
 * seen at, so a step that moves comes back once; and which open task is
 * expanded.
 */
import { atom, useAtom, useAtomValue } from 'jotai'
import { atomWithStorage } from 'jotai/utils'
import { useCallback } from 'react'
import { activeRemoteAtom } from '@/plugin-api'
import { flowKey, sameSeen, type SeenSteps, type Sent } from '../../shared/focus'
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

/** As kept: read only through `useSeenSteps`, which checks it. */
const storedStepsAtom = atomWithStorage<unknown>('holi:radar:focusSteps', {})

const NO_STEPS: SeenSteps = {}

/** The open vault's seen steps, as kept: whatever is not a map of keys
 *  reads as none. */
function stepsOf(stored: unknown, remote: string | null): SeenSteps {
  if (remote === null || typeof stored !== 'object' || stored === null) return NO_STEPS
  const map = (stored as Record<string, unknown>)[remote]
  if (typeof map !== 'object' || map === null) return NO_STEPS
  return Object.fromEntries(
    Object.entries(map).filter((e): e is [string, string] => typeof e[1] === 'string'),
  )
}

/** The workflow steps last seen in the open vault (`shared/focus.ts`,
 *  `seenStepsOf`); keeping a new set, and marking items seen at the step
 *  they are at, as after the person's own steering. */
export function useSeenSteps(): {
  seen: SeenSteps
  keep: (next: SeenSteps) => void
  see: (items: readonly Item[]) => void
} {
  const remote = useAtomValue(activeRemoteAtom)
  const [stored, setStored] = useAtom(storedStepsAtom)
  // Stable, so an effect can keep what it saw without running again.
  const update = useCallback(
    (f: (had: SeenSteps) => SeenSteps): void => {
      if (remote === null) return
      setStored((s: unknown) => {
        const had = stepsOf(s, remote)
        const next = f(had)
        if (sameSeen(had, next)) return s
        return { ...(typeof s === 'object' && s !== null ? s : {}), [remote]: next }
      })
    },
    [remote, setStored],
  )
  const keep = useCallback((next: SeenSteps) => update(() => next), [update])
  return {
    seen: stepsOf(stored, remote),
    keep,
    see: (items) =>
      update((had) => {
        const next = { ...had }
        for (const i of items) {
          const key = flowKey(i)
          if (key !== null) next[i.id] = key
        }
        return next
      }),
  }
}

/** The open task expanded, by item id; null for the first. */
export const expandedTaskAtom = atom<string | null>(null)

/** Whether Focus's conversation stands open: null until the person folds or
 *  opens it, which follows whether the scope has a conversation. */
export const focusChatOpenAtom = atom<boolean | null>(null)
