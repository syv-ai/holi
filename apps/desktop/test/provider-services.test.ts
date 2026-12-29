import { describe, expect, it } from 'vitest'
import { createProviderServiceCatalog } from '../src/main/plugin-host/provider-services'
import type { ProviderRegistration } from '@holi/shared'

const mail = (
  provider: string,
  onRead: () => void,
  includeLabels = false,
): ProviderRegistration<'mail'> => ({
  provider,
  accounts: async () => [
    { account: { vault: 'vault', provider, account: 'a' } },
    { account: { vault: 'vault', provider, account: 'b' } },
  ],
  operations: {
    folders: async () => {
      onRead()
      return {
        ok: true,
        value: [{ id: 'inbox', vault: 'vault', provider, account: 'a', name: 'Inbox' }],
      }
    },
    ...(includeLabels ? { labels: async () => ({ ok: true as const, value: [] }) } : {}),
  },
})

describe('provider service catalog', () => {
  it('lists only registered operations and refuses unsupported operations without invoking an adapter', async () => {
    const catalog = createProviderServiceCatalog()
    let reads = 0
    const registration = mail('mail-only', () => reads++)
    const stop = catalog.register('vault', 'google', 'mail', registration, () => true)
    const [service] = await catalog.list('vault', 'mail')

    expect(service?.operations).toEqual(['folders'])
    expect(
      await catalog.execute('vault', 'mail', 'mail-only', 'a', 'folders', { accountId: 'a' }),
    ).toEqual({
      ok: true,
      value: [{ id: 'inbox', vault: 'vault', provider: 'mail-only', account: 'a', name: 'Inbox' }],
    })
    expect(
      await catalog.execute('vault', 'mail', 'mail-only', 'a', 'labels', { accountId: 'a' }),
    ).toMatchObject({ ok: false, error: { code: 'unsupported' } })
    expect(reads).toBe(1)
    stop()
  })

  it('withdraws services on deactivation and isolates registrations by vault and owner', async () => {
    const catalog = createProviderServiceCatalog()
    let active = true
    const stop = catalog.register(
      'vault',
      'google',
      'mail',
      mail('google', () => {}),
      () => active,
    )
    catalog.register(
      'vault',
      'other',
      'mail',
      mail('other', () => {}),
      () => true,
    )
    catalog.register(
      'other-vault',
      'google',
      'mail',
      mail('google', () => {}),
      () => true,
    )

    expect((await catalog.list('vault', 'mail')).map(({ provider }) => provider)).toEqual([
      'google',
      'other',
    ])
    active = false
    expect((await catalog.list('vault', 'mail')).map(({ provider }) => provider)).toEqual(['other'])
    expect(
      await catalog.execute('vault', 'mail', 'google', 'a', 'folders', { accountId: 'a' }),
    ).toMatchObject({ ok: false, error: { code: 'unsupported' } })
    stop()
    expect((await catalog.list('other-vault', 'mail')).map(({ provider }) => provider)).toEqual([
      'google',
    ])
  })
})
