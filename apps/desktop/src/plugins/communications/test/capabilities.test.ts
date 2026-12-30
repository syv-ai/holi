import { describe, expect, it, vi } from 'vitest'
import type { PluginCtx } from '../../../main/plugin-api'
import { communicationsCapabilities } from '../main/capabilities'

describe('communications capabilities', () => {
  it('rejects malformed operation requests before invoking a provider', async () => {
    const executeProvider = vi.fn()
    const host = {
      mailProviders: async () => [
        { kind: 'mail', provider: 'limited', account: 'work', operations: ['send', 'triage'] },
      ],
      calendarProviders: async () => [
        { kind: 'calendar', provider: 'limited', account: 'work', operations: ['deleteEvent'] },
      ],
      contactProviders: async () => [],
      executeProvider,
    } as unknown as PluginCtx
    const execute = communicationsCapabilities(host)['communications.execute']!

    await expect(
      execute.run({} as never, {
        kind: 'mail',
        provider: 'limited',
        account: 'work',
        operation: 'send',
        request: { draft: {} },
      }),
    ).rejects.toThrow()
    await expect(
      execute.run({} as never, {
        kind: 'mail',
        provider: 'limited',
        account: 'work',
        operation: 'triage',
        request: { threadId: 'thread' },
      }),
    ).rejects.toThrow()
    await expect(
      execute.run({} as never, {
        kind: 'calendar',
        provider: 'limited',
        account: 'work',
        operation: 'deleteEvent',
        request: { calendarId: 'calendar', eventId: 'event', recurrenceId: 7 },
      }),
    ).rejects.toThrow()
    expect(executeProvider).not.toHaveBeenCalled()
  })

  it('lists exact bindings and rejects execution with a stale binding', async () => {
    const service = {
      kind: 'mail',
      provider: 'limited',
      account: 'work',
      bindingId: 'live-binding',
      operations: ['threads'],
    }
    const executeProvider = vi.fn(async () => ({
      ok: true as const,
      value: { items: [], nextCursor: null },
    }))
    const host = {
      mailProviders: async () => [service],
      providerAvailability: async () => ({ code: 'stale', message: 'Binding changed' }),
      calendarProviders: async () => [],
      contactProviders: async () => [],
      executeProvider,
    } as unknown as PluginCtx
    const table = communicationsCapabilities(host)
    const listed = await table['communications.list']!.run({} as never, {})
    expect(listed).toEqual([service])
    const input = {
      kind: 'mail' as const,
      provider: 'limited',
      account: 'work',
      operation: 'threads',
      request: { query: 'hello' },
    }
    await table['communications.execute']!.run({} as never, input)
    expect(executeProvider).toHaveBeenCalledWith(
      'mail',
      'limited',
      'work',
      'threads',
      input.request,
    )
    await expect(
      table['communications.execute']!.run({} as never, {
        ...input,
        bindingId: 'replaced-binding',
      }),
    ).resolves.toMatchObject({ ok: false, error: { code: 'stale' } })
    expect(executeProvider).toHaveBeenCalledTimes(1)
    const unavailable = await table['communications.execute']!.run({} as never, {
      ...input,
      operation: 'send',
      request: {
        draft: { to: [], cc: [], bcc: [], subject: '', bodyText: '', attachments: [] },
      },
    })
    expect(unavailable).toMatchObject({ ok: false, error: { code: 'unsupported' } })
    expect(executeProvider).toHaveBeenCalledTimes(1)
  })
})
