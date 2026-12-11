import { useCallback, useMemo } from 'react'
import { useAtom, useAtomValue } from 'jotai'
import { atomWithStorage } from 'jotai/utils'
import { activeRemoteAtom } from '@/plugin-api'

const CAP = 20

type ByAccount = Record<string, readonly string[]>

const rememberedByVaultAtom = atomWithStorage<Record<string, ByAccount>>(
  'holi:calendar-locations-by-vault',
  {},
)

const NONE: readonly string[] = []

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
      } catch {}
    },
    [remote, sub, setAll],
  )
  const suggestions = useMemo(() => distinct([...remembered, ...seen]), [remembered, seen])
  return { suggestions, remember }
}
