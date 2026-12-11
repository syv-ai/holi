import { expect, test, vi } from 'vitest'
import { serverAuthorization } from '../main/server-authorization'

const context = { root: '/vault', remote: 'owner/repo' }
const pluginRow = {
  id: 'notes',
  name: 'Notes',
  status: 'ready',
  running: true,
  sidebar: { label: 'Notes', icon: 'book-open', serve: ['node', 'server.js', '{vault}', '{port}'] },
}
const install = {
  id: 'notes',
  manifest: { serve: ['node', 'file.js', '{file}', '{port}'] },
  source: { kind: 'dev', folder: '/plugins/notes' },
  setup: 'ok',
}

test('sidebar acquisition uses its own key and can be released', async () => {
  const keys: string[] = []
  const release = vi.fn(async () => {})
  const supervisor = {
    acquire: vi.fn(async (key: string) => {
      keys.push(key)
      return { port: 4321, release, isCurrentAndRunning: () => true }
    }),
    state: vi.fn(() => null),
  }
  const deps = {
    store: { codeDir: () => '/plugins/notes' },
    bridgeScript: () => null,
    supervisor,
  } as never
  const auth = serverAuthorization(deps, { admit: (work) => work(), ensureContext: () => {} }, {
    pluginEntries: async () => [{ row: pluginRow, install, pin: null, enabled: true }],
    listPlugins: async () => [pluginRow],
  } as never)
  const result = await auth.sidebarAcquire(context as never, 'notes')
  expect(result.port).toBe(4321)
  expect(keys[0]).toBe('/vault\0notes\0sidebar\0')
  await auth.release(result.lease)
  expect(release).toHaveBeenCalledOnce()
})

test.each([
  ['disabled', false, true],
  ['local-off', true, false],
])('sidebar acquisition rejects %s plugins', async (_label, running, enabled) => {
  const deps = {
    store: { codeDir: () => '/plugins/notes' },
    bridgeScript: () => null,
    supervisor: { acquire: vi.fn() },
  } as never
  const auth = serverAuthorization(deps, { admit: (work) => work(), ensureContext: () => {} }, {
    pluginEntries: async () => [{ row: { ...pluginRow, running }, install, pin: null, enabled }],
    listPlugins: async () => [],
  } as never)
  await expect(auth.sidebarAcquire(context as never, 'notes')).rejects.toThrow()
})
