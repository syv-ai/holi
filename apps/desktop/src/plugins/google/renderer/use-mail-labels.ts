import { useCallback, useEffect, useMemo, useReducer, useRef } from 'react'
import { useAtomValue, useStore } from 'jotai'
import { activeRemoteRevisionValueAtom, type PluginEventHandler } from '@/plugin-api'
import { googleAccountRevisionAtom } from './account'
import type { MailLabelId, MailLabelPreferences, MailLabelState } from '../shared/mail-labels'
import { googleCap } from './google-cap'
import { messageOf } from './google-errors'
import { useErrorToast } from './use-error-toast'

export const mailLabelsChanged: PluginEventHandler = ({ remote, payload }) => {
  if (typeof payload !== 'object' || payload === null || !('expectedAccountSub' in payload)) return
  if (typeof payload.expectedAccountSub !== 'string') return
  window.dispatchEvent(
    new CustomEvent('holi-mail-labels-changed', {
      detail: { remote, account: payload.expectedAccountSub },
    }),
  )
}

type Change = { label: MailLabelId; present: boolean }

export function useMailLabels({
  remote,
  accountSub,
  ids,
}: {
  remote: string | null
  accountSub: string | null
  ids: readonly string[]
}) {
  const store = useStore()
  const remoteRevision = useAtomValue(activeRemoteRevisionValueAtom)
  const accountRevision = useAtomValue(googleAccountRevisionAtom)
  const session = useMemo(
    () => ({
      remote,
      accountSub,
      remoteRevision,
      accountRevision,
      states: new Map<string, MailLabelState>(),
      queues: new Map<string, Change[]>(),
      reads: new Map<string, number>(),
      preferences: null as MailLabelPreferences | null,
      error: null as string | null,
      retry: null as (() => void) | null,
      sequence: 0,
      active: false,
    }),
    [remote, accountSub, remoteRevision, accountRevision],
  )
  const owner = useRef(session)
  owner.current = session
  const [, redraw] = useReducer((value: number) => value + 1, 0)
  const current = useCallback(
    () =>
      owner.current === session &&
      session.active &&
      store.get(activeRemoteRevisionValueAtom) === remoteRevision &&
      store.get(googleAccountRevisionAtom) === accountRevision,
    [session, store, remoteRevision, accountRevision],
  )
  const idsKey = [...new Set(ids)].filter(Boolean).sort().join('\u0000')
  const selectedIds = useMemo(() => (idsKey ? idsKey.split('\u0000') : []), [idsKey])

  const fail = useCallback(
    (cause: unknown, retry: () => void) => {
      if (!current()) return
      session.error = `Couldn’t update personal mail labels. ${messageOf(cause, 'Try again.')}`
      session.retry = retry
      redraw()
    },
    [session, current],
  )

  const load = useCallback(
    async (targets: readonly string[]): Promise<void> => {
      if (!remote || !accountSub || !current()) return
      const attempt = ++session.sequence
      session.error = null
      redraw()
      try {
        const preferences = await googleCap.mailLabelPreferences(remote, {
          expectedAccountSub: accountSub,
        })
        if (!current() || attempt !== session.sequence) return
        session.preferences = preferences
        redraw()
      } catch (cause) {
        fail(cause, () => {
          void load(targets)
        })
      }
      for (let offset = 0; offset < targets.length; offset += 100) {
        if (!current()) return
        const batch = targets.slice(offset, offset + 100).filter((id) => !session.queues.has(id))
        if (!batch.length) continue
        for (const id of batch) session.reads.set(id, attempt)
        try {
          const result = await googleCap.mailLabels(remote, {
            expectedAccountSub: accountSub,
            ids: batch,
          })
          if (!current()) return
          for (const id of batch) {
            if (session.reads.get(id) !== attempt || session.queues.has(id)) continue
            const state = result[id]
            if (state && state.revision >= (session.states.get(id)?.revision ?? 0))
              session.states.set(id, state)
          }
          redraw()
        } catch (cause) {
          fail(cause, () => {
            void load(targets)
          })
        }
      }
    },
    [remote, accountSub, current, session, fail],
  )

  const change = useCallback(
    (threadId: string, label: MailLabelId, present: boolean): void => {
      if (!remote || !accountSub || !current()) return
      const state = session.states.get(threadId)
      if (
        !state ||
        !session.preferences ||
        (present && !session.preferences.enabled.includes(label))
      )
        return
      const queued = session.queues.get(threadId)
      if (queued) {
        queued.push({ label, present })
        redraw()
        return
      }
      const queue: Change[] = [{ label, present }]
      session.queues.set(threadId, queue)
      session.reads.delete(threadId)
      session.error = null
      redraw()
      void (async () => {
        while (queue.length && current()) {
          const next = queue[0]!
          const before = session.states.get(threadId)!
          try {
            const saved = await googleCap.changeMailLabel(remote, {
              expectedAccountSub: accountSub,
              threadId,
              ...next,
              expectedRevision: before.revision,
            })
            if (!current()) return
            session.states.set(threadId, saved)
            queue.shift()
            redraw()
          } catch (cause) {
            if (!current()) return
            const desired = [...queue]
            session.queues.delete(threadId)
            fail(cause, () => {
              void (async () => {
                await load([threadId])
                if (!current() || session.error !== null) return
                for (const intent of desired) change(threadId, intent.label, intent.present)
              })()
            })
            return
          }
        }
        if (!current()) return
        session.queues.delete(threadId)
        redraw()
        window.dispatchEvent(
          new CustomEvent('holi-mail-labels-changed', { detail: { remote, account: accountSub } }),
        )
      })()
    },
    [remote, accountSub, current, session, fail, load],
  )

  useEffect(() => {
    session.active = true
    return () => {
      session.active = false
    }
  }, [session])

  useEffect(() => {
    void load(selectedIds)
    const changed = (event: Event) => {
      const detail: unknown = (event as CustomEvent<unknown>).detail
      if (
        typeof detail !== 'object' ||
        detail === null ||
        !('remote' in detail) ||
        !('account' in detail)
      )
        return
      if (detail.remote === remote && detail.account === accountSub) void load(selectedIds)
    }
    window.addEventListener('holi-mail-labels-changed', changed)
    return () => window.removeEventListener('holi-mail-labels-changed', changed)
  }, [remote, accountSub, load, selectedIds])

  useErrorToast('mail-labels', session.error, {
    action: { label: 'Retry', onClick: () => session.retry?.() },
  })

  const get = (id: string): MailLabelState | undefined => {
    const state = session.states.get(id)
    if (!state) return undefined
    const labels = new Set(state.labels)
    for (const intent of session.queues.get(id) ?? []) {
      if (intent.present) labels.add(intent.label)
      else labels.delete(intent.label)
    }
    return { ...state, labels: [...labels] }
  }
  return {
    get,
    preferences: session.preferences,
    error: session.error,
    change,
    retry: () => {
      void load(selectedIds)
    },
  }
}

export type MailLabelsControl = ReturnType<typeof useMailLabels>
