import { describe, expect, it, vi } from 'vitest'
import type { PluginCtx } from '../../../main/plugin-api'
import { communicationsCapabilities } from '../main/capabilities'

describe('communications capabilities', () => {
  it('lists provider services and dispatches only a granted account operation', async () => {
    const service = { kind: 'mail', provider: 'limited', account: 'work', operations: ['threads'] }
    const executeProvider = vi.fn(async () => ({
      ok: true as const,
      value: { items: [], nextCursor: null },
    }))
    const host = {
      mailProviders: async () => [service],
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
    const unavailable = await table['communications.execute']!.run({} as never, {
      ...input,
      operation: 'send',
    })
    expect(unavailable).toMatchObject({ ok: false, error: { code: 'unsupported' } })
    expect(executeProvider).toHaveBeenCalledTimes(1)
  })
})
