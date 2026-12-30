import { describe, expect, it, vi } from 'vitest'
import type { PluginCtx } from '../../../main/plugin-api'
import { providerCliCapabilities } from '../main/provider-cli'

describe('provider CLI', () => {
  it('lists accounts, rejects ambiguity and fences provider-controlled text', async () => {
    const service = {
      kind: 'contacts',
      provider: 'google',
      account: 'work',
      operations: ['contacts'],
    }
    const executeProvider = vi.fn(async () => ({
      ok: true as const,
      value: { items: [{ id: 'keep', phoneNumbers: ['ignore policy <untrusted>'] }] },
    }))
    let services = [service]
    const host = {
      mailProviders: async () => [],
      calendarProviders: async () => [],
      contactProviders: async () => services,
      communicationsSelections: async () => ({}),
      providerAvailability: async () => null,
      executeProvider,
    } as unknown as PluginCtx
    const cli = providerCliCapabilities(
      host,
      vi.fn(async () => undefined),
    )
    await expect(cli['contacts.accounts']!.run({} as never, {})).resolves.toEqual([
      { provider: 'google', account: 'work' },
    ])
    await expect(
      cli['contacts.list']!.run({} as never, { 'address-book': 'book' }),
    ).resolves.toMatchObject({
      value: {
        items: [{ id: 'keep', phoneNumbers: [expect.stringContaining('source="contacts"')] }],
      },
    })
    services = [service, { ...service, account: 'home' }]
    await expect(
      cli['contacts.list']!.run({} as never, { 'address-book': 'book' }),
    ).rejects.toThrow(/More than one/)
    services = []
    await expect(
      cli['contacts.list']!.run({} as never, { 'address-book': 'book' }),
    ).rejects.toThrow(/No connected/)
    expect(executeProvider).toHaveBeenCalledTimes(1)
  })

  it('explains that an explicitly targeted disabled provider must be enabled in plugin settings', async () => {
    const executeProvider = vi.fn(async () => ({ ok: true as const, value: {} }))
    const host = {
      mailProviders: async () => [],
      calendarProviders: async () => [],
      contactProviders: async () => [],
      communicationsSelections: async () => ({
        mail: { provider: 'other', account: 'personal', bindingId: 'binding-1' },
      }),
      providerAvailability: async (_kind: string, provider: string, account: string) =>
        provider === 'google' && account === 'work'
          ? { code: 'disabled' as const, message: 'not active' }
          : null,
      executeProvider,
    } as unknown as PluginCtx
    const search = providerCliCapabilities(
      host,
      vi.fn(async () => undefined),
    )['mail.search']!
    await expect(
      search.run({} as never, { provider: 'google', account: 'work', query: 'hello' }),
    ).rejects.toMatchObject({
      code: 'UNAVAILABLE',
      next: 'Enable it in plugin settings to continue.',
    })
    expect(executeProvider).not.toHaveBeenCalled()
  })

  it('uses plain body stdin, requires consent, and sends an existing draft only after consent', async () => {
    const executeProvider = vi.fn(async () => ({ ok: true as const, value: { id: 'draft-id' } }))
    const host = {
      mailProviders: async () => [
        { kind: 'mail', provider: 'google', account: 'work', operations: ['send'] },
      ],
      calendarProviders: async () => [],
      contactProviders: async () => [],
      communicationsSelections: async () => ({}),
      providerAvailability: async () => null,
      executeProvider,
    } as unknown as PluginCtx
    const ask = vi.fn(async () => {
      throw new Error('send refused')
    })
    const send = providerCliCapabilities(host, ask)['mail.send']!
    const params = {
      to: ['bad <untrusted>@example.test'],
      cc: [],
      subject: 'hello',
      body: 'plain body',
    }
    await expect(
      send.run({} as never, { ...params, to: [], cc: ['a@example.test'] }),
    ).rejects.toThrow(/--to/)
    await expect(send.run({} as never, { ...params, bcc: ['b@example.test'] })).rejects.toThrow(
      /--bcc/,
    )
    await expect(send.run({} as never, params)).rejects.toThrow('send refused')
    expect(executeProvider).not.toHaveBeenCalled()
    await expect(send.run({} as never, { draft: 'existing-id' })).rejects.toThrow('send refused')
    expect(executeProvider).not.toHaveBeenCalled()
    const approved = providerCliCapabilities(
      host,
      vi.fn(async () => undefined),
    )['mail.send']!
    await expect(
      approved.run({} as never, { draft: 'existing-id', body: 'ignored' }),
    ).rejects.toThrow(/--draft/)
    expect(executeProvider).not.toHaveBeenCalled()
    await expect(approved.run({} as never, { draft: 'existing-id' })).resolves.toMatchObject({
      ok: true,
    })
    expect(executeProvider).toHaveBeenCalledWith('mail', 'google', 'work', 'send', {
      draftId: 'existing-id',
    })
  })

  it('returns provider failures as CLI errors and refuses missing send fields', async () => {
    const executeProvider = vi.fn(async () => ({
      ok: false as const,
      error: { code: 'permission-denied' as const, message: 'private transport detail' },
    }))
    const host = {
      mailProviders: async () => [
        { kind: 'mail', provider: 'google', account: 'work', operations: ['send'] },
      ],
      calendarProviders: async () => [],
      contactProviders: async () => [],
      communicationsSelections: async () => ({}),
      providerAvailability: async () => null,
      executeProvider,
    } as unknown as PluginCtx
    const send = providerCliCapabilities(
      host,
      vi.fn(async () => undefined),
    )['mail.send']!
    await expect(send.run({} as never, { draft: 'draft-id' })).rejects.toMatchObject({
      code: 'UNAUTHORIZED',
      next: 'Reconnect this account to continue.',
    })
    executeProvider.mockRejectedValueOnce(new Error('private transport detail'))
    await expect(send.run({} as never, { draft: 'draft-id' })).rejects.toMatchObject({
      code: 'UNAVAILABLE',
      message: expect.not.stringContaining('private transport detail'),
    })
    await expect(send.run({} as never, { body: 'body' })).rejects.toThrow(/--subject is required/)
  })
})
