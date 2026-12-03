/**
 * The places a person has given their new events, offered back when they make
 * the next one.
 *
 * Kept per vault and, within it, per Google account: a vault's Google
 * connection shares nothing with another vault's, even when both are the same
 * account. On this machine in `localStorage`: a list that grows with every
 * event is UI state, not vault content or a setting (`state/recents.ts` says
 * why).
 */
import { useCallback, useMemo } from 'react'
import { useAtom, useAtomValue } from 'jotai'
import { atomWithStorage } from 'jotai/utils'
import { activeRemoteAtom } from '@/plugin-api'

/** Enough for the places someone goes, few enough to scan. */
const CAP = 20

type ByAccount = Record<string, readonly string[]>

const rememberedByVaultAtom = atomWithStorage<Record<string, ByAccount>>(
  'holi:calendar-locations-by-vault',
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
 * The places this vault remembers for the account, most recent first, then
 * `seen` (places on events already loaded) after them; and `remember`, which
 * puts a place first.
 */
export function useRememberedLocations(sub: string | null, seen: readonly string[]) {
  const remote = useAtomValue(activeRemoteAtom)
  const [all, setAll] = useAtom(rememberedByVaultAtom)
  const remembered = remote === null || sub === null ? NONE : (all[remote]?.[sub] ?? NONE)
  const remember = useCallback(
    (place: string) => {
      if (remote === null || sub === null || place.trim() === '') return
      try {
        setAll((current) => {
          const vault = current[remote] ?? {}
          return {
            ...current,
            [remote]: {
              ...vault,
              [sub]: distinct([place, ...(vault[sub] ?? NONE)]).slice(0, CAP),
            },
          }
        })
      } catch {
        // Location history is optional; a storage failure must not fail the event.
      }
    },
    [remote, sub, setAll],
  )
  const suggestions = useMemo(() => distinct([...remembered, ...seen]), [remembered, seen])
  return { suggestions, remember }
}
