import { useCallback, useEffect, useState } from 'react'
import { atom } from 'jotai'
import { toast } from 'sonner'
import { openTabAtom, type PluginEventHandler, type PluginStore } from '@/plugin-api'
import type {
  ScheduledSend,
  ScheduledSendNotice,
  ScheduledSendOutcome,
} from '../../shared/scheduled-send'
import { googleCap } from '../google-cap'
import { messageOf } from '../google-errors'

const CHANGED = 'holi-scheduled-sends-changed'

export const scheduledSendsChanged: PluginEventHandler = ({ remote }) => {
  window.dispatchEvent(new CustomEvent(CHANGED, { detail: { remote } }))
}

export const scheduledReviewAtom = atom<{ remote: string; connectionId: string } | null>(null)

export function announceHeldScheduled(remote: string, store: PluginStore): void {
  void googleCap
    .announceHeldScheduled(remote, {})
    .then((held) => {
      if (held === null) return
      toast.warning(
        held.count === 1
          ? 'A scheduled message was not sent.'
          : `${held.count} scheduled messages were not sent.`,
        {
          action: {
            label: 'Review',
            onClick: () => {
              store.set(scheduledReviewAtom, { remote, connectionId: held.connectionId })
              store.set(openTabAtom, { kind: 'app', id: 'mail' })
            },
          },
        },
      )
    })
    .catch(() => undefined)
}

export const scheduledSendNotice: PluginEventHandler = ({ remote, payload }, store) => {
  const notice = payload as Partial<ScheduledSendNotice> | null
  if (notice?.kind === 'held') announceHeldScheduled(remote, store)
  if (notice?.kind === 'lost')
    toast.error(
      'Holi could not read its list of scheduled messages, so it is empty now. Nothing was sent, and the drafts are still in Gmail Drafts. Schedule them again.',
    )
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
  const retry = useCallback(() => {
    setLoaded(null)
    setGeneration((n) => n + 1)
  }, [])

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
    retry,
    of: (draftId: string): ScheduledSend | undefined =>
      state.kind === 'ready' ? state.sends.find((entry) => entry.draftId === draftId) : undefined,
    cancel: (id: string): Promise<void> =>
      act((r) => googleCap['cancel-scheduled'](r, { id })).then(() => undefined),
    sendNow: (id: string): Promise<ScheduledSendOutcome> =>
      act((r) => googleCap.sendScheduledNow(r, { id })),
    reschedule: (id: string, sendAt: number): Promise<ScheduledSendOutcome> =>
      act((r) => googleCap.rescheduleSend(r, { id, sendAt })),
  }
}
