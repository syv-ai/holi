/**
 * Next up's queue in the chosen scope (docs/features/radar.md, Next up), and
 * which item of it is shown: the card and the chat's input read the same.
 * An item of the queue picked elsewhere is the one shown. The item the
 * person stepped to stays shown while an earlier one closes; once it is gone
 * itself, the card stays at the place it had.
 */
import { useAtom, useAtomValue } from 'jotai'
import { useEffect, useRef } from 'react'
import { nextQueue } from '../shared/next-up'
import type { Item } from '../shared/rank'
import { chatTargetAtom, nextUpShownAtom, radarAtom } from './state'
import { useScope } from './use-scope'

export function useNextUp(): {
  queue: readonly Item[]
  at: number
  item: Item | undefined
  /** Show the item `id` (null: the first), and point the input at it. */
  step: (id: string | null) => void
} {
  const radar = useAtomValue(radarAtom)
  const { shows, placeOf } = useScope()
  const [shownId, setShownId] = useAtom(nextUpShownAtom)
  const [target, setTarget] = useAtom(chatTargetAtom)
  const lastAt = useRef(0)
  const queue =
    radar === null ? [] : nextQueue(radar.today, radar.view).filter((i) => shows(placeOf(i.id)))
  const picked = target.to === 'item' ? queue.findIndex((i) => i.id === target.itemId) : -1
  const found =
    picked >= 0 ? picked : shownId === null ? 0 : queue.findIndex((i) => i.id === shownId)
  const at = found >= 0 ? found : Math.min(lastAt.current, Math.max(queue.length - 1, 0))
  useEffect(() => {
    lastAt.current = at
  })
  return {
    queue,
    at,
    item: queue[at],
    step: (id) => {
      setShownId(id)
      setTarget({ to: 'next' })
    },
  }
}
