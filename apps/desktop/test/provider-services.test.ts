import { describe, expect, it } from 'vitest'
import { createProviderServiceCatalog } from '../src/main/plugin-host/provider-services'
import type { CalendarProviderService, MailProviderService } from '@holi/shared'

const mail = (provider: string): MailProviderService => ({
  provider,
  accounts: async () => [],
  folders: async () => ({ ok: true, value: [] }),
  threads: async () => ({ ok: true, value: { items: [], nextCursor: null } }),
  messages: async () => ({ ok: true, value: [] }),
})

describe('provider service catalog', () => {
  it('represents read-only calendars and mail accounts without labels', async () => {
    const calendar: CalendarProviderService = {
      provider: 'calendar-reader',
      accounts: async () => [
        {
          account: { vault: 'vault', provider: 'calendar-reader', account: 'a' },
          permissions: { read: true, write: false, send: false },
        },
      ],
      calendars: async () => ({ ok: true, value: [] }),
      events: async () => ({ ok: true, value: { items: [], nextCursor: null } }),
    }
    const mailAccount = mail('mail-only')
    expect((await calendar.accounts())[0]?.permissions.write).toBe(false)
    expect(mailAccount.labels).toBeUndefined()
  })

  it('keeps providers independent and withdraws only the owning plugin', () => {
    const catalog = createProviderServiceCatalog()
    expect(catalog.list('vault', 'mail')).toEqual([])

    const stopGoogle = catalog.register('vault', 'google', 'mail', mail('google'))
    const stopOther = catalog.register('vault', 'other', 'mail', mail('other'))
    expect(catalog.list('vault', 'mail').map((service) => service.provider)).toEqual([
      'google',
      'other',
    ])

    stopGoogle()
    expect(catalog.list('vault', 'mail').map((service) => service.provider)).toEqual(['other'])
    stopOther()
    expect(catalog.list('vault', 'mail')).toEqual([])
  })
})
