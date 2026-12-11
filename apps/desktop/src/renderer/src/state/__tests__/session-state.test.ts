import { createStore } from 'jotai'
import { afterEach, describe, expect, it } from 'vitest'
import { installFakeHoli, type FakeHoli } from '@/test/fake-holi'
import { loadSessionAtom, sessionAtom, signOutAtom } from '@/state/session'

let holi: FakeHoli | null = null
afterEach(() => {
  holi?.restore()
  holi = null
})

describe('session', () => {
  it('takes the viewer the router reports', async () => {
    holi = installFakeHoli((op) =>
      op.path === 'auth.status' ? { viewer: { login: 'nthomsencph' } } : undefined,
    )
    const store = createStore()

    await store.set(loadSessionAtom)

    expect(store.get(sessionAtom)).toEqual({ login: 'nthomsencph' })
  })

  it('reports signed out as null, never as "not asked yet"', async () => {
    holi = installFakeHoli(() => ({ viewer: null }))
    const store = createStore()

    await store.set(loadSessionAtom)

    expect(store.get(sessionAtom)).toBeNull()
  })

  it('clears the session on sign-out', async () => {
    holi = installFakeHoli((op) =>
      op.path === 'auth.status' ? { viewer: { login: 'nthomsencph' } } : { ok: true },
    )
    const store = createStore()
    await store.set(loadSessionAtom)

    await store.set(signOutAtom)

    expect(store.get(sessionAtom)).toBeNull()
    expect(holi.calls.map((c) => c.path)).toEqual(['auth.status', 'auth.signOut'])
  })
})
