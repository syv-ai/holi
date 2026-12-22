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
  it('emits added messages and keeps its cursor across a refreshed binding guard', async () => {
    vi.useFakeTimers()
    const r = rig()
    let guard = async () => true
    let historyCalls = 0
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = new URL(String(input))
        if (url.pathname.endsWith('/profile'))
          return Response.json({ historyId: '100', emailAddress: 'owner@example.test' })
        if (url.pathname.endsWith('/history')) {
          historyCalls++
          const added =
            historyCalls === 1
              ? [{ id: 'message-1', threadId: 'thread-1' }]
              : historyCalls === 2
                ? [{ id: 'message-2', threadId: 'thread-2' }]
                : []
          const response = Response.json({
            historyId: String(100 + historyCalls),
            history: added.length ? [{ messagesAdded: added.map((message) => ({ message })) }] : [],
          })
          if (historyCalls === 1) guard = async () => false
          return response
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
            threads: [
              {
                id:
                  url.searchParams.get('q') === 'in:inbox'
                    ? historyCalls === 1
                      ? 'thread-1'
                      : 'thread-2'
                    : '',
              },
            ],
          })
        throw new Error('unexpected Google request')
      }),
    )
    const api = new GoogleApi({ accessToken: async () => 'offline-fixture-token' })
    const stop = startGoogleTriggers(r.ctx, {
      bind: async () => ({ data: {} as never, api, isCurrent: () => guard() }),
      overrides: async () => ({}),
      pollMs: 100,
    })
    try {
      r.announce()
      await vi.advanceTimersByTimeAsync(1)
      expect(r.emitted).toEqual([
        expect.objectContaining({ source: 'mail', id: 'thread-1', version: 'message-1' }),
      ])
      guard = async () => true
      r.announce()
      await vi.advanceTimersByTimeAsync(100)
      expect(r.emitted).toEqual([
        expect.objectContaining({ source: 'mail', id: 'thread-1', version: 'message-1' }),
        expect.objectContaining({ source: 'mail', id: 'thread-2', version: 'message-2' }),
      ])
    } finally {
      await stop()
    }
  })
})
