import { createStore } from 'jotai'
import { expect, test } from 'vitest'
import { activeSurfaceIdAtom, openTabAtom } from '@/plugin-api'
import { closeSessionRowAtom } from '../renderer/state/session-list'

test('closing a session row also closes its selected session tab', async () => {
  const store = createStore()
  const target = { kind: 'session' as const, owner: 'holis', id: 'run:one' }
  store.set(openTabAtom, { kind: 'board' })
  store.set(openTabAtom, target)
  expect(store.get(activeSurfaceIdAtom(target.owner))).toBe(target.id)

  await store.set(closeSessionRowAtom, {
    key: 'holis:run:one',
    title: 'Run one',
    state: 'idle',
    selection: { owner: target.owner, id: target.id },
    updatedAt: 0,
  })

  expect(store.get(activeSurfaceIdAtom(target.owner))).toBeNull()
})
