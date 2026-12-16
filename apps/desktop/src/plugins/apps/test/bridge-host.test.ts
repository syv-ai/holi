import { createStore } from 'jotai/vanilla'
import { describe, expect, it } from 'vitest'
import { hostBridgeMessage, openTarget } from '../renderer/bridge-host'
import type { PluginStore } from '@/plugin-api'

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

describe('vault app open bridge', () => {
  it('refuses a local open when native document authority was revoked', async () => {
    const store = createStore() as PluginStore
    const [{ shellWorkspaceAtom }, { tabKey }] = await Promise.all([
      import('@/state/shell-tabs'),
      import('@/state/tab-descriptor'),
    ])
    const before = store.get(shellWorkspaceAtom)
    const replies: unknown[] = []
    expect(
      hostBridgeMessage(
        { nonce: 'lease', id: 'open-1', method: 'open', params: { target: 'calendar' } },
        {
          store,
          remote: 'ada/a',
          bundle: 'Tools/Calendar.app',
          token: 'token',
          nonce: 'lease',
          current: () => true,
          authorize: async () => false,
          reply: (message) => replies.push(message),
        },
      ),
    ).toBe(true)
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(store.get(shellWorkspaceAtom)).toEqual(before)
    expect(store.get(shellWorkspaceAtom).entries).not.toContain(
      tabKey({ kind: 'app', id: 'calendar' }),
    )
    expect(replies).toEqual([])
  })

  it('does not locally open after the current document is revoked during authorization', async () => {
    const store = createStore() as PluginStore
    const authorization = deferred<boolean>()
    let current = true
    const replies: unknown[] = []
    hostBridgeMessage(
      { nonce: 'lease', id: 'open-delayed', method: 'open', params: { target: 'calendar' } },
      {
        store,
        remote: 'ada/a',
        bundle: 'Tools/Calendar.app',
        token: 'token',
        nonce: 'lease',
        current: () => current,
        authorize: () => authorization.promise,
        reply: (message) => replies.push(message),
      },
    )
    current = false
    authorization.resolve(true)
    await new Promise((resolve) => setTimeout(resolve, 0))

    const { shellWorkspaceAtom } = await import('@/state/shell-tabs')
    expect(store.get(shellWorkspaceAtom).entries).toEqual([])
    expect(replies).toEqual([])
  })

  it('does not send a success reply when the current document is revoked during authorization', async () => {
    const store = createStore() as PluginStore
    const [{ shellWorkspaceAtom }] = await Promise.all([import('@/state/shell-tabs')])
    const before = store.get(shellWorkspaceAtom)
    const authorization = deferred<boolean>()
    let current = true
    let authorizations = 0
    const replies: unknown[] = []
    hostBridgeMessage(
      { nonce: 'lease', id: 'success-delayed', method: 'open', params: { target: 'calendar' } },
      {
        store,
        remote: 'ada/a',
        bundle: 'Tools/Calendar.app',
        token: 'token',
        nonce: 'lease',
        current: () => current,
        authorize: () => (++authorizations === 1 ? Promise.resolve(true) : authorization.promise),
        reply: (message) => replies.push(message),
      },
    )
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(authorizations).toBe(2)
    expect(store.get(shellWorkspaceAtom)).not.toEqual(before)

    current = false
    authorization.resolve(true)
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(replies).toEqual([])
  })

  it('does not reply when the current document is revoked during error authorization', async () => {
    const store = createStore() as PluginStore
    const authorization = deferred<boolean>()
    let current = true
    const replies: unknown[] = []
    hostBridgeMessage(
      { nonce: 'lease', id: 'error-delayed', method: 'docs.list' },
      {
        store,
        remote: null,
        bundle: 'Tools/Calendar.app',
        token: 'token',
        nonce: 'lease',
        current: () => current,
        authorize: () => authorization.promise,
        reply: (message) => replies.push(message),
      },
    )
    await Promise.resolve()
    current = false
    authorization.resolve(true)
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(replies).toEqual([])
  })

  it('opens canonical Calendar for legacy and canonical targets without changing the saved workspace', async () => {
    const store = createStore() as PluginStore
    const [{ openTabAtom, shellWorkspaceAtom }, { tabKey }, { openInSplit, setSticky }] =
      await Promise.all([
        import('@/state/shell-tabs'),
        import('@/state/tab-descriptor'),
        import('@/state/shell-workspace'),
      ])
    store.set(openTabAtom, { kind: 'doc', path: 'Plan.md' })
    store.set(shellWorkspaceAtom, (ws) => setSticky(openInSplit(ws, 'Ideas.md'), 'Plan.md', true))
    const saved = store.get(shellWorkspaceAtom)
    const calendarTab = tabKey({ kind: 'app', id: 'calendar' })

    expect(openTarget(store, { target: 'agenda' })).toEqual({ ok: true })
    const visited = store.get(shellWorkspaceAtom)
    expect(visited).toEqual({
      ...saved,
      destination: calendarTab,
      recent: [calendarTab, ...saved.recent],
    })

    expect(openTarget(store, { target: 'calendar' })).toEqual({ ok: true })
    expect(store.get(shellWorkspaceAtom)).toEqual(visited)
    expect(openTarget(store, { target: 'agenda' })).toEqual({ ok: true })
    expect(store.get(shellWorkspaceAtom)).toEqual(visited)
  })
})
