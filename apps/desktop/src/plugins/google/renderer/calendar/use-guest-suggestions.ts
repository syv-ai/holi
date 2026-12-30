import { useCallback, useEffect, useState } from 'react'
import { useAtomValue } from 'jotai'
import { activeRemoteRevisionValueAtom, activeRemoteAtom } from '@/plugin-api'
import { googleAccountRevisionAtom } from '../account'
import { googleCap } from '../google-cap'
import { calendarLookupsAtom } from '../contact-lookup'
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
  query: string,
) {
  const remote = useAtomValue(activeRemoteAtom)
  const vaultRevision = useAtomValue(activeRemoteRevisionValueAtom)
  const accountRevision = useAtomValue(googleAccountRevisionAtom)
  const lookups = useAtomValue(calendarLookupsAtom)
  const externalLookup = identityRemote === null ? undefined : lookups[identityRemote]
  const [generation, setGeneration] = useState(0)
  const [result, setResult] = useState<{
    lookup: typeof externalLookup
    key: string
    value: GuestSuggestions
  } | null>(null)
  const key =
    enabled && identityRemote && sub && remote === identityRemote
      ? JSON.stringify([identityRemote, sub, vaultRevision, accountRevision, generation, query])
      : ''
  const retry = useCallback(() => setGeneration((n) => n + 1), [])
  useEffect(() => {
    if (!key || !identityRemote || !sub || remote !== identityRemote) return
    let live = true
    const controller = new AbortController()
    const requestKey = key
    if (externalLookup !== undefined) {
      if (externalLookup === null) {
        setResult({
          lookup: externalLookup,
          key: requestKey,
          value: { people: [], limited: false, failed: false },
        })
        return () => {
          live = false
          controller.abort()
        }
      }
      void externalLookup(query, controller.signal).then(
        (people) => {
          if (live)
            setResult({
              lookup: externalLookup,
              key: requestKey,
              value: {
                people: people.map(({ address, name }) => ({
                  email: address,
                  name: name ?? address,
                })),
                limited: false,
                failed: false,
              },
            })
        },
        () => {
          if (live && !controller.signal.aborted)
            setResult({
              lookup: externalLookup,
              key: requestKey,
              value: { people: [], limited: false, failed: true },
            })
        },
      )
      return () => {
        live = false
        controller.abort()
      }
    }
    void googleCap
      .guestSuggestions(identityRemote, {
        expectedAccountSub: sub,
        refresh: generation > 0,
      })
      .then(
        (value) => {
          if (live) setResult({ lookup: externalLookup, key: requestKey, value })
        },
        () => {
          if (live)
            setResult({
              lookup: externalLookup,
              key: requestKey,
              value: { people: [], limited: false, failed: true },
            })
        },
      )
    return () => {
      live = false
      controller.abort()
    }
  }, [key, identityRemote, sub, remote, generation, query, externalLookup])
  const current =
    key && result?.key === key && result.lookup === externalLookup ? result.value : null
  return {
    people: current?.people ?? [],
    loading: Boolean(key) && current === null,
    failed: current?.failed ?? false,
    limited: current?.limited ?? false,
    retry,
  }
}
