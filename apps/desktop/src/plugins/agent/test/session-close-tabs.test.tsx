import { createStore } from 'jotai'
import { expect, test } from 'vitest'
import { activeSurfaceIdAtom, openTabAtom } from '@/plugin-api'
import { closeSessionRowAtom, sessionRowsAtom } from '../renderer/state/session-list'
import { agentHistoryAtom, agentSessionsAtom } from '../renderer/state/sessions'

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

test('closing a live provider session closes the tab opened for its job identity', async () => {
  const store = createStore()
  store.set(agentSessionsAtom, [
    { id: 'a1234567', name: 'Live session', provider: 'claude', state: 'idle' },
  ])
  store.set(openTabAtom, { kind: 'board' })
  store.set(openTabAtom, { kind: 'session', owner: 'agent', id: 'session:a1234567' })

  await store.set(closeSessionRowAtom, {
    key: 'agent:a1234567',
    jobId: 'a1234567',
    title: 'Live session',
    state: 'idle',
    updatedAt: 0,
  })

  expect(store.get(activeSurfaceIdAtom('agent'))).toBeNull()
})

test('closing a finished session closes its retained tab without closing another session', async () => {
  const store = createStore()
  const session = {
    id: 'a1234567',
    name: 'Finished session',
    provider: 'claude' as const,
    state: 'idle' as const,
  }
  store.set(agentSessionsAtom, [session])
  store.set(openTabAtom, { kind: 'session', owner: 'holis', id: 'unrelated' })
  store.set(openTabAtom, { kind: 'session', owner: 'agent', id: 'session:a1234567' })
  store.set(agentSessionsAtom, [])
  store.set(agentHistoryAtom, [session])
  const row = store.get(sessionRowsAtom).find((candidate) => candidate.item.jobId === session.id)
  expect(row).toBeDefined()

  await store.set(closeSessionRowAtom, row!.item)

  expect(store.get(activeSurfaceIdAtom('agent'))).toBeNull()
  expect(store.get(activeSurfaceIdAtom('holis'))).toBe('unrelated')
})
