/**
 * The places a person has given their new events, offered back when they make
 * the next one.
 *
 * Kept per Google account, since the places belong to that person's calendar,
 * and on this machine in `localStorage`: a list that grows with every event is
 * UI state, not vault content or a setting (`state/recents.ts` says why).
 */
import { useCallback, useMemo } from 'react'
import { useAtom } from 'jotai'
import { atomWithStorage } from 'jotai/utils'

/** Enough for the places someone goes, few enough to scan. */
const CAP = 20

const rememberedByAccountAtom = atomWithStorage<Record<string, readonly string[]>>(
  'holi:calendar-locations',
  {},
)

const NONE: readonly string[] = []

/** `places` without a blank or a repeat, ignoring case: the first spelling wins. */
function distinct(places: readonly string[]): string[] {
  const keys = new Set<string>()
  const out: string[] = []
  for (const place of places) {
    const trimmed = place.trim()
    const key = trimmed.toLocaleLowerCase()
    if (trimmed === '' || keys.has(key)) continue
    keys.add(key)
    out.push(trimmed)
  }
  return out
}

/**
 * The account's remembered places, most recent first, then `seen` (places on
 * events already loaded) after them; and `remember`, which puts a place first.
 */
export function useRememberedLocations(sub: string | null, seen: readonly string[]) {
  const [all, setAll] = useAtom(rememberedByAccountAtom)
  const remembered = sub === null ? NONE : (all[sub] ?? NONE)
  const remember = useCallback(
    (place: string) => {
      if (sub === null || place.trim() === '') return
      try {
        setAll((current) => ({
          ...current,
          [sub]: distinct([place, ...(current[sub] ?? NONE)]).slice(0, CAP),
        }))
      } catch {
        // Location history is optional; a storage failure must not fail the event.
      }
    },
    [sub, setAll],
  )
  const suggestions = useMemo(() => distinct([...remembered, ...seen]), [remembered, seen])
  return { suggestions, remember }
}
