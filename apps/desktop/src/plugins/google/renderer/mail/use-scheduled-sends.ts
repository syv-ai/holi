import { useCallback, useEffect, useState } from 'react'
import { useStore } from 'jotai'
import { atom } from 'jotai'
import {
  activeRemoteAtom,
  openTabAtom,
  type PluginEventHandler,
  type PluginStore,
  toast,
} from '@/plugin-api'
import type {
  ScheduledSend,
  ScheduledSendNotice,
  ScheduledSendOutcome,
} from '../../shared/scheduled-send'
import { googleConnectedAtom } from '../account'
import { googleCap } from '../google-cap'
import { messageOf } from '../google-errors'

const CHANGED = 'holi-scheduled-sends-changed'

export const scheduledSendsChanged: PluginEventHandler = ({ remote }, store) => {
  window.dispatchEvent(new CustomEvent(CHANGED, { detail: { remote } }))
  refreshScheduledPresence(remote, store)
}

export const scheduledReviewAtom = atom<{ remote: string; connectionId: string } | null>(null)
const scheduledPresenceAtom = atom<Record<string, boolean>>({})
export const heldMailAtom = atom((get) => {
  const remote = get(activeRemoteAtom)
  return remote !== null && get(scheduledPresenceAtom)[remote] === true
})

export const mailVisibleAtom = atom((get) => get(googleConnectedAtom) || get(heldMailAtom))
const presenceRequests = new Map<string, number>()

function refreshScheduledPresence(remote: string, store: PluginStore): void {
  const request = (presenceRequests.get(remote) ?? 0) + 1
  presenceRequests.set(remote, request)
  void googleCap
    .scheduled(remote, {})
    .then((sends) => {
      if (presenceRequests.get(remote) !== request) return
      store.set(scheduledPresenceAtom, (presence) => ({
        ...presence,
        [remote]: sends.some((send) => send.state === 'held'),
      }))
    })
    .catch(() => undefined)
}

export function announceHeldScheduled(remote: string, store: PluginStore): void {
  refreshScheduledPresence(remote, store)
  void googleCap
    .announceHeldScheduled(remote, {})
    .then((held) => {
      if (held === null) return
      toast.warning(
        held.count === 1
          ? 'A scheduled message needs review. Check whether it was sent before trying again.'
          : `${held.count} scheduled messages need review. Check whether they were sent before trying again.`,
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
  const store = useStore()
  const owner = `${remote ?? ''}\n${account ?? ''}`
  const [loaded, setLoaded] = useState<{ owner: string; value: ScheduledSendsState } | null>(null)
  const [generation, setGeneration] = useState(0)
  const reload = useCallback(() => setGeneration((n) => n + 1), [])
  const retry = useCallback(() => {
    setLoaded(null)
    setGeneration((n) => n + 1)
  }, [])

  useEffect(() => {
    if (remote === null) return
    let cancelled = false
    void googleCap
      .scheduled(remote, account === null ? {} : { expectedAccountSub: account })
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
    remote === null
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
      refreshScheduledPresence(remote, store)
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
