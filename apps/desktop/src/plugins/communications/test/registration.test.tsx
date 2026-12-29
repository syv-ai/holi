import { createStore } from 'jotai'
import { expect, test, vi } from 'vitest'
import { waitFor } from '@/test/render'
import { communicationsRenderer } from '../renderer'
import { communications } from '../renderer/service-cap'

vi.mock('../renderer/service-cap', () => ({ communications: { list: vi.fn() } }))

test('removes unavailable apps and ignores discovery completing after vault teardown', async () => {
  const store = createStore()
  const plugin = communicationsRenderer([])
  const remote = 'owner/vault'
  const apps = () => store.get(plugin.sidebarApps).map((app) => app.id)
  vi.mocked(communications.list).mockResolvedValueOnce([
    { kind: 'mail', account: 'one', provider: 'limited', operations: ['messages', 'threads'] },
  ])
  const stop = plugin.vault(remote, store)
  await waitFor(() => expect(apps()).toEqual(['mail']))
  vi.mocked(communications.list).mockResolvedValueOnce([])
  plugin.events['services-changed']({ remote, payload: null }, store)
  await waitFor(() => expect(apps()).toEqual([]))
  vi.mocked(communications.list).mockResolvedValueOnce([
    { kind: 'calendar', account: 'two', provider: 'limited', operations: ['events', 'calendars'] },
  ])
  plugin.events['services-changed']({ remote, payload: null }, store)
  stop()
  await Promise.resolve()
  expect(apps()).toEqual([])
})
