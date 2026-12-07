import { useCallback, useEffect, useState } from 'react'
import { useAtomValue } from 'jotai'
import { activeRemoteRevisionValueAtom, activeRemoteAtom } from '@/plugin-api'
import { googleAccountRevisionAtom } from '../account'
import { googleCap } from '../google-cap'
import type { MailAddress } from '../mail-types'

interface GuestSuggestions {
  people: MailAddress[]
  limited: boolean
  failed: boolean
}

export function useGuestSuggestions(
  identityRemote: string | null,
  sub: string | null,
  enabled: boolean,
) {
  const remote = useAtomValue(activeRemoteAtom)
  const vaultRevision = useAtomValue(activeRemoteRevisionValueAtom)
  const accountRevision = useAtomValue(googleAccountRevisionAtom)
  const [generation, setGeneration] = useState(0)
  const [result, setResult] = useState<{ key: string; value: GuestSuggestions } | null>(null)
  const key =
    enabled && identityRemote && sub && remote === identityRemote
      ? JSON.stringify([identityRemote, sub, vaultRevision, accountRevision, generation])
      : ''
  const retry = useCallback(() => setGeneration((n) => n + 1), [])
  useEffect(() => {
    if (!key || !identityRemote || !sub || remote !== identityRemote) return
    let live = true
    const requestKey = key
    void googleCap
      .guestSuggestions(identityRemote, {
        expectedAccountSub: sub,
        refresh: generation > 0,
      })
      .then(
        (value) => {
          if (live) setResult({ key: requestKey, value })
        },
        () => {
          if (live)
            setResult({ key: requestKey, value: { people: [], limited: false, failed: true } })
        },
      )
    return () => {
      live = false
    }
  }, [key, identityRemote, sub, remote, generation])
  const current = key && result?.key === key ? result.value : null
  return {
    people: current?.people ?? [],
    loading: Boolean(key) && current === null,
    failed: current?.failed ?? false,
    limited: current?.limited ?? false,
    retry,
  }
}
