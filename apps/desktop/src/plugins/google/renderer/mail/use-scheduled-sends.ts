import { useCallback, useEffect, useState } from 'react'
import type { PluginEventHandler } from '@/plugin-api'
import type { ScheduledSend, ScheduledSendOutcome } from '../../shared/scheduled-send'
import { googleCap } from '../google-cap'
import { messageOf } from '../google-errors'

const CHANGED = 'holi-scheduled-sends-changed'

export const scheduledSendsChanged: PluginEventHandler = ({ remote }) => {
  window.dispatchEvent(new CustomEvent(CHANGED, { detail: { remote } }))
}

export type ScheduledSendsState =
  | { kind: 'loading' }
  | { kind: 'ready'; sends: ScheduledSend[] }
  | { kind: 'error'; message: string }

export function useScheduledSends(remote: string | null, account: string | null) {
  const owner = `${remote ?? ''}\n${account ?? ''}`
  const [loaded, setLoaded] = useState<{ owner: string; value: ScheduledSendsState } | null>(null)
  const [generation, setGeneration] = useState(0)
  const reload = useCallback(() => setGeneration((n) => n + 1), [])

  useEffect(() => {
    if (remote === null || account === null) return
    let cancelled = false
    void googleCap
      .scheduled(remote, { expectedAccountSub: account })
      .then((sends) => {
        if (!cancelled) setLoaded({ owner, value: { kind: 'ready', sends } })
      })
      .catch((error: unknown) => {
        if (!cancelled)
          setLoaded({
            owner,
            value: {
              kind: 'error',
              message: messageOf(error, 'Could not load your scheduled messages.'),
            },
          })
      })
    return () => {
      cancelled = true
    }
  }, [remote, account, owner, generation])

  useEffect(() => {
    const changed = (event: Event) => {
      const detail = (event as CustomEvent<{ remote?: string }>).detail
      if (detail?.remote === remote) reload()
    }
    window.addEventListener(CHANGED, changed)
    return () => window.removeEventListener(CHANGED, changed)
  }, [remote, reload])

  const state: ScheduledSendsState =
    remote === null || account === null
      ? { kind: 'ready', sends: [] }
      : loaded?.owner === owner
        ? loaded.value
        : { kind: 'loading' }

  const act = async <T>(work: (remote: string) => Promise<T>): Promise<T> => {
    if (remote === null) throw new Error('No vault is open.')
    try {
      return await work(remote)
    } finally {
      reload()
    }
  }

  return {
    state,
    reload,
    held: state.kind === 'ready' ? state.sends.filter((entry) => entry.state === 'held').length : 0,
    cancel: (id: string): Promise<void> =>
      act((r) => googleCap['cancel-scheduled'](r, { id })).then(() => undefined),
    sendNow: (id: string): Promise<ScheduledSendOutcome> =>
      act((r) => googleCap.sendScheduledNow(r, { id })),
    reschedule: (id: string, sendAt: number): Promise<ScheduledSendOutcome> =>
      act((r) => googleCap.rescheduleSend(r, { id, sendAt })),
  }
}
