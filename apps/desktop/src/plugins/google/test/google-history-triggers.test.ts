import { afterEach, describe, expect, it, vi } from 'vitest'
import type { TriggerInterest, VaultEvent } from '@holi/shared'
import type { PluginCtx } from '../../../main/plugin-api'
import { GoogleApi } from '../main/api'
import { startGoogleTriggers } from '../main/triggers'

function rig() {
  const listeners = new Set<(event: VaultEvent) => void>()
  const emitted: VaultEvent[] = []
  const ctx = {
    activationSignal: new AbortController().signal,
    events: {
      on: (cb: (event: VaultEvent) => void) => {
        listeners.add(cb)
        return () => listeners.delete(cb)
      },
      emit: (event: VaultEvent) => emitted.push(event),
    },
  } as unknown as PluginCtx
  let interest: TriggerInterest = {
    task: false,
    calendar: [],
    mail: [{ account: 'account-a', query: 'in:inbox' }],
  }
  const announce = () => {
    for (const listener of listeners) listener({ type: 'interest', interest })
  }
  return { ctx, emitted, announce, setInterest: (value: TriggerInterest) => (interest = value) }
}

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('Google mail history triggers', () => {
  it.each(['binding refresh', 'watch restart'])(
    'does not replay a delivered message after %s and detects the next arrival',
    async (change) => {
      vi.useFakeTimers()
      const r = rig()
      const data = {} as never
      let revision = 0
      let head = 101
      let profileHistoryId = 100
      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: RequestInfo | URL) => {
          const url = new URL(String(input))
          if (url.pathname.endsWith('/profile'))
            return Response.json({
              historyId: String(profileHistoryId),
              emailAddress: 'owner@example.test',
            })
          if (url.pathname.endsWith('/history')) {
            const cursor = Number(url.searchParams.get('startHistoryId'))
            const added = [
              { at: 101, id: 'message-1', threadId: 'thread-1' },
              { at: 102, id: 'message-2', threadId: 'thread-2' },
            ]
              .filter((message) => message.at > cursor && message.at <= head)
              .map(({ id, threadId }) => ({ message: { id, threadId } }))
            return Response.json({
              historyId: String(head),
              history: added.length ? [{ messagesAdded: added }] : [],
            })
          }
          if (url.pathname.endsWith('/messages/message-1'))
            return Response.json({
              id: 'message-1',
              threadId: 'thread-1',
              labelIds: ['INBOX'],
              payload: { headers: [{ name: 'From', value: 'Sender <sender@example.test>' }] },
            })
          if (url.pathname.endsWith('/messages/message-2'))
            return Response.json({
              id: 'message-2',
              threadId: 'thread-2',
              labelIds: ['INBOX'],
              payload: { headers: [{ name: 'From', value: 'Sender <sender@example.test>' }] },
            })
          if (url.pathname.endsWith('/threads'))
            return Response.json({
              threads:
                url.searchParams.get('q') === 'in:inbox'
                  ? [{ id: 'thread-1' }, { id: 'thread-2' }]
                  : [],
            })
          throw new Error('unexpected Google request')
        }),
      )
      const api = new GoogleApi({ accessToken: async () => 'offline-fixture-token' })
      const start = () =>
        startGoogleTriggers(r.ctx, {
          bind: async () => {
            const captured = revision
            return { data, api, isCurrent: async () => captured === revision }
          },
          overrides: async () => ({}),
          pollMs: 100,
        })
      let stop = start()
      try {
        r.announce()
        await vi.advanceTimersByTimeAsync(1)
        expect(r.emitted).toEqual([
          expect.objectContaining({ source: 'mail', id: 'thread-1', version: 'message-1' }),
        ])
        revision++
        if (change === 'watch restart') {
          await stop()
          profileHistoryId = head
          stop = start()
        }
        head = 102
        r.announce()
        await vi.advanceTimersByTimeAsync(100)
        expect(r.emitted).toEqual([
          expect.objectContaining({ source: 'mail', id: 'thread-1', version: 'message-1' }),
          expect.objectContaining({ source: 'mail', id: 'thread-2', version: 'message-2' }),
        ])
      } finally {
        await stop()
      }
    },
  )
})
