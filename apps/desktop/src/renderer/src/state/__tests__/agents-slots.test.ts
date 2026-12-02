import { atom, createStore } from 'jotai'
import { afterEach, expect, test, vi } from 'vitest'
import { activeRemoteAtom } from '@/state/vaults'
import { installedPluginsAtom } from '@/state/plugins'
import type { ConversationStart } from '@/state/plugin-types'
import { registerBuffer } from '@/lib/buffer-registry'
import { startSessionWithFilesAtom } from '../agents-slots'

let unregister: (() => void) | undefined

afterEach(() => {
  unregister?.()
  unregister = undefined
})

function sessionStore(start: (args: ConversationStart) => void) {
  const store = createStore()
  store.set(activeRemoteAtom, 'owner/notes')
  store.set(installedPluginsAtom, [
    {
      info: { id: 'agent', label: 'Agent', default: true },
      agentsSlot: {
        start: atom(null, async (_get, _set, args: ConversationStart) => {
          start(args)
          return { ok: true as const }
        }),
      },
    },
  ] as never)
  return store
}

test('starting a context session waits for buffers to flush', async () => {
  let finishFlush!: () => void
  const started = vi.fn()
  const store = sessionStore(started)
  unregister = registerBuffer(() => new Promise<void>((resolve) => (finishFlush = resolve)))

  const pending = store.set(startSessionWithFilesAtom, [{ path: 'Plan.md', folder: false }])
  expect(started).not.toHaveBeenCalled()
  finishFlush()
  await pending

  expect(started).toHaveBeenCalledWith({
    text: '',
    context: [{ kind: 'files', files: [{ path: 'Plan.md', folder: false }] }],
  })
})

test('a context session does not start after a vault switch during flush', async () => {
  let finishFlush!: () => void
  const started = vi.fn()
  const store = sessionStore(started)
  unregister = registerBuffer(() => new Promise<void>((resolve) => (finishFlush = resolve)))

  const pending = store.set(startSessionWithFilesAtom, [{ path: 'Plan.md', folder: false }])
  store.set(activeRemoteAtom, 'owner/other')
  finishFlush()
  await pending

  expect(started).not.toHaveBeenCalled()
})

test('a context session does not start when saving a buffer fails', async () => {
  const started = vi.fn()
  const store = sessionStore(started)
  unregister = registerBuffer(async () => {
    throw new Error('disk write failed')
  })
  const error = vi.spyOn(console, 'error').mockImplementation(() => undefined)

  await store.set(startSessionWithFilesAtom, [{ path: 'Plan.md', folder: false }])

  expect(started).not.toHaveBeenCalled()
  error.mockRestore()
})
