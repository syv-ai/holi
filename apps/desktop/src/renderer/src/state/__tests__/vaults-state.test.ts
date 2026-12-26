import { atom, createStore } from 'jotai'
import { flushAllBuffers, registerBuffer } from '@/lib/buffer-registry'
import { toast } from '@/lib/toast'
import { openTabAtom, shellWorkspaceAtom } from '@/state/shell-tabs'
import { tabKey } from '@/state/tab-descriptor'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { VAULT_SETTING_DEFAULTS, type VaultSnapshot } from '@holi/shared'
import { installFakeHoli, type FakeHoli } from '@/test/fake-holi'
import {
  openDocumentAtom,
  openDocumentRequestAtom,
  pendingHeadingAtom,
} from '@/state/open-document'
import { revealInFilesRequestAtom } from '@/state/reveal-in-files'
import { navigationEpochAtom, advanceNavigationEpochAtom } from '@/state/navigation'
import { documentRunsAtom } from '@/state/document-runs'
import type { RendererPlugin } from '@/plugin-api'
import { installedPluginsAtom } from '@/state/plugins'
import { loadVaultSettingsAtom } from '@/state/settings'
import {
  activeRemoteAtom,
  addVaultAtom,
  createVaultAtom,
  loadSnapshotAtom,
  loadVaultsAtom,
  openVaultAtom,
  openedRemoteAtom,
  selectedVaultOpenAttemptedAtom,
  snapshotAtom,
  syncStateAtom,
  heldBackAtom,
  historyEpochsAtom,
  subscribeToVault,
  vaultsAtom,
  retryVaultOpenAtom,
  vaultOpenFailureAtom,
} from '@/state/vaults'

let holi: FakeHoli | null = null
let unsubscribe: (() => void) | null = null
afterEach(() => {
  unsubscribe?.()
  unsubscribe = null
  holi?.restore()
  holi = null
  vi.restoreAllMocks()
})

const snapshot = (...paths: string[]): VaultSnapshot => ({
  docs: paths.map((path) => ({ path, kind: 'note' as const, updatedAt: '2026-07-22T00:00:00Z' })),
  claimed: {},
  files: [],
  dirs: [],
  icons: {},
  ignored: [],
})

const entry = (remote: string) => ({
  remote,
  path: `/tmp/${remote}`,
  name: remote.split('/')[1]!,
  lastOpenedAt: '2026-07-22T00:00:00Z',
})

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: Error) => void
  const promise = new Promise<T>((yes, no) => {
    resolve = yes
    reject = no
  })
  return { promise, resolve, reject }
}

function controlledOpens(count: number) {
  const opens = Array.from({ length: count }, () => ({
    entered: deferred<string>(),
    response: deferred<VaultSnapshot>(),
  }))
  let epoch = 0
  let physicalRemote: string | null = null
  holi = installFakeHoli(async (op) => {
    if (op.path !== 'vaults.open') return undefined
    const request = ++epoch
    const open = opens[request - 1]!
    const { remote } = op.input as { remote: string }
    open.entered.resolve(remote)
    const result = await open.response.promise
    if (epoch === request) physicalRemote = remote
    return result
  })
  return { opens, physicalRemote: () => physicalRemote }
}

function observeReady() {
  const ready = deferred<void>()
  const signal = vi.spyOn(window.holi.vault, 'openReady').mockImplementation(() => ready.resolve())
  return { ready: ready.promise, signal }
}

describe('vaults', () => {
  it('rejects a hidden open without opening it and acknowledges the refusal', () => {
    holi = installFakeHoli()
    const store = createStore()
    store.set(activeRemoteAtom, 'syv-ai/alpha')
    store.set(openedRemoteAtom, 'syv-ai/alpha')
    unsubscribe = subscribeToVault(store)

    holi.pushOpen({ remote: 'syv-ai/beta', path: 'hidden.md', requestId: 'request-1' })

    expect(holi.calls.filter((call) => call.path === 'vaults.open')).toEqual([])
    expect(holi.opened).toEqual([
      { id: 'request-1', error: 'The requested vault is not currently displayed.' },
    ])
  })

  it('does not mutate navigation when main rejects a displayed-only admission', async () => {
    holi = installFakeHoli()
    holi.setOpenAdmission(async () => false)
    const store = createStore()
    store.set(activeRemoteAtom, 'syv-ai/alpha')
    store.set(openedRemoteAtom, 'syv-ai/alpha')
    unsubscribe = subscribeToVault(store)
    const epoch = store.get(navigationEpochAtom)
    holi.pushOpen({
      remote: 'syv-ai/alpha',
      path: 'stale.md',
      heading: 'stale heading',
      requestId: 'expired',
      provenance: 'displayed-only',
    })
    await vi.waitFor(() => expect(holi!.opened).toHaveLength(1))
    expect(store.get(openDocumentRequestAtom)).toBeNull()
    expect(store.get(navigationEpochAtom)).toBe(epoch)
    expect(store.get(pendingHeadingAtom)).toBeNull()
    expect(holi.opened[0]).toMatchObject({ id: 'expired', error: expect.any(String) })
  })

  it('discards displayed-only admission that resolves after local navigation', async () => {
    let resolveAdmission!: (valid: boolean) => void
    holi = installFakeHoli()
    holi.setOpenAdmission(() => new Promise((resolve) => (resolveAdmission = resolve)))
    const store = createStore()
    store.set(activeRemoteAtom, 'syv-ai/alpha')
    store.set(openedRemoteAtom, 'syv-ai/alpha')
    unsubscribe = subscribeToVault(store)
    holi.pushOpen({
      remote: 'syv-ai/alpha',
      path: 'stale.md',
      requestId: 'pending',
      provenance: 'displayed-only',
    })
    await vi.waitFor(() => expect(resolveAdmission).toBeTypeOf('function'))
    store.set(advanceNavigationEpochAtom)
    resolveAdmission(true)
    await vi.waitFor(() => expect(holi!.opened).toHaveLength(1))
    expect(store.get(openDocumentRequestAtom)).toBeNull()
    expect(holi.opened[0]).toMatchObject({ id: 'pending', error: expect.any(String) })
  })

  it('routes a directory arrival to its vault browser without issuing a document open', async () => {
    holi = installFakeHoli((op) =>
      op.path === 'vaults.open' ? snapshot('folder/note.md') : undefined,
    )
    const store = createStore()
    store.set(activeRemoteAtom, 'syv-ai/alpha')
    store.set(openedRemoteAtom, 'syv-ai/alpha')
    unsubscribe = subscribeToVault(store)
    holi.pushOpen({
      remote: 'syv-ai/beta',
      path: 'folder',
      kind: 'directory',
      heading: 'ignored',
      provenance: 'user',
    })
    await vi.waitFor(() =>
      expect(store.get(revealInFilesRequestAtom)).toMatchObject({
        remote: 'syv-ai/beta',
        path: 'folder',
        directory: true,
      }),
    )
    expect(store.get(activeRemoteAtom)).toBe('syv-ai/beta')
    expect(store.get(openDocumentRequestAtom)).toBeNull()
    expect(store.get(pendingHeadingAtom)).toBeNull()
  })

  it.each(['tab', 'document'] as const)(
    'restores the selected vault when local %s navigation supersedes a directory open',
    async (navigation) => {
      const { opens, physicalRemote } = controlledOpens(2)
      const store = createStore()
      store.set(activeRemoteAtom, 'syv-ai/alpha')
      store.set(openedRemoteAtom, 'syv-ai/alpha')
      store.set(snapshotAtom, snapshot('alpha.md'))
      store.set(openTabAtom, { kind: 'doc', path: 'alpha.md' })
      unsubscribe = subscribeToVault(store)
      holi!.pushOpen({
        remote: 'syv-ai/beta',
        path: 'folder',
        kind: 'directory',
        provenance: 'user',
      })
      await opens[0]!.entered.promise
      if (navigation === 'tab') store.set(openTabAtom, { kind: 'settings' })
      else store.set(openDocumentAtom, 'alpha.md', 'current-heading')
      const workspace = JSON.stringify(store.get(shellWorkspaceAtom))
      opens[0]!.response.resolve(snapshot('beta.md'))
      expect(await opens[1]!.entered.promise).toBe('syv-ai/alpha')
      opens[1]!.response.resolve(snapshot('alpha.md'))
      await vi.waitFor(() => expect(store.get(openedRemoteAtom)).toBe('syv-ai/alpha'))
      expect(physicalRemote()).toBe('syv-ai/alpha')
      expect(store.get(activeRemoteAtom)).toBe('syv-ai/alpha')
      expect(store.get(snapshotAtom)).toEqual(snapshot('alpha.md'))
      expect(JSON.stringify(store.get(shellWorkspaceAtom))).toBe(workspace)
      expect(store.get(revealInFilesRequestAtom)).toBeNull()
      if (navigation === 'document') {
        expect(store.get(openDocumentRequestAtom)).toMatchObject({ path: 'alpha.md' })
        expect(store.get(pendingHeadingAtom)).toEqual({
          path: 'alpha.md',
          heading: 'current-heading',
        })
      }
    },
  )

  it('a newer same-vault directory intent supersedes a delayed other-vault file', async () => {
    const { opens } = controlledOpens(2)
    const store = createStore()
    store.set(activeRemoteAtom, 'syv-ai/alpha')
    store.set(openedRemoteAtom, 'syv-ai/alpha')
    unsubscribe = subscribeToVault(store)
    holi!.pushOpen({ remote: 'syv-ai/beta', path: 'stale.md', provenance: 'user' })
    await opens[0]!.entered.promise
    holi!.pushOpen({
      remote: 'syv-ai/alpha',
      path: 'folder',
      kind: 'directory',
      provenance: 'user',
    })
    expect(store.get(revealInFilesRequestAtom)).toMatchObject({
      remote: 'syv-ai/alpha',
      path: 'folder',
    })
    opens[0]!.response.resolve(snapshot('stale.md'))
    await opens[1]!.entered.promise
    opens[1]!.response.resolve(snapshot('folder/note.md'))
    await vi.waitFor(() => expect(store.get(openedRemoteAtom)).toBe('syv-ai/alpha'))
    expect(store.get(openDocumentRequestAtom)).toBeNull()
    expect(store.get(revealInFilesRequestAtom)).toMatchObject({
      remote: 'syv-ai/alpha',
      path: 'folder',
    })
  })

  it('a refused buffer flush leaves directory navigation and the selected vault unchanged', async () => {
    holi = installFakeHoli((op) =>
      op.path === 'vaults.open' ? snapshot('existing.md') : undefined,
    )
    const store = createStore()
    store.set(activeRemoteAtom, 'syv-ai/alpha')
    store.set(openedRemoteAtom, 'syv-ai/alpha')
    store.set(snapshotAtom, snapshot('existing.md'))
    unsubscribe = subscribeToVault(store)
    const failed = deferred<void>()
    const unregister = registerBuffer(() => {
      failed.resolve()
      return Promise.reject(new Error('write failed'))
    })
    const error = vi.spyOn(toast, 'error')
    try {
      holi.pushOpen({
        remote: 'syv-ai/beta',
        path: 'folder',
        kind: 'directory',
        provenance: 'user',
      })
      await failed.promise
      await vi.waitFor(() => expect(error).toHaveBeenCalled())
      expect(store.get(activeRemoteAtom)).toBe('syv-ai/alpha')
      expect(store.get(revealInFilesRequestAtom)).toBeNull()
      expect(store.get(openDocumentRequestAtom)).toBeNull()
      expect(
        holi.calls.filter((call) => call.path === 'vaults.open').map((call) => call.input),
      ).not.toContainEqual({ remote: 'syv-ai/beta' })
      expect(store.get(snapshotAtom).docs.map((doc) => doc.path)).toEqual(['existing.md'])
    } finally {
      unregister()
      error.mockRestore()
    }
  })

  it('ignores background vault events without replacing the displayed presentation', () => {
    holi = installFakeHoli()
    const store = createStore()
    const displayed = 'syv-ai/displayed'
    const background = 'syv-ai/background'
    const pluginRemote = atom<string | null>(null)
    store.set(activeRemoteAtom, displayed)
    unsubscribe = subscribeToVault(store, [
      {
        info: { id: 'proof', label: 'Proof', default: true },
        events: {
          update: (event, target) => target.set(pluginRemote, event.remote),
        },
      },
    ])
    holi.pushSnapshot(displayed, snapshot('displayed.md'))
    holi.pushSyncState(displayed, { kind: 'offline', count: 1 })
    holi.pushHeldBack(displayed, [{ path: 'b.bin', bytes: 100, limit: 50 }])
    holi.pushCommitted(displayed, ['displayed.md'])
    holi.pushPluginEvent('proof', { remote: displayed, name: 'update', payload: {} })
    const history = store.get(historyEpochsAtom)
    holi.pushSnapshot(background, snapshot('background.md'))
    holi.pushSyncState(background, { kind: 'up-to-date' })
    holi.pushHeldBack(background, [])
    holi.pushCommitted(background, ['background.md'])
    holi.pushPluginEvent('proof', { remote: background, name: 'update', payload: {} })
    expect(store.get(snapshotAtom).docs.map((doc) => doc.path)).toEqual(['displayed.md'])
    expect(store.get(syncStateAtom)).toEqual({ kind: 'offline', count: 1 })
    expect(store.get(heldBackAtom).map((file) => file.path)).toEqual(['b.bin'])
    expect(store.get(historyEpochsAtom)).toEqual(history)
    expect(store.get(pluginRemote)).toBe(displayed)
  })

  it('routes declared background events across vaults while ordinary events stay selected', () => {
    holi = installFakeHoli()
    const store = createStore()
    const displayed = 'syv-ai/displayed'
    const owner = 'syv-ai/owner'
    const ordinary = atom<string[]>([])
    const background = atom<string[]>([])
    const plugin: RendererPlugin = {
      info: { id: 'proof', label: 'Proof', default: true },
      events: {
        update: ({ remote }, target) => target.set(ordinary, [...target.get(ordinary), remote]),
      },
      backgroundEvents: {
        'stop-recording': ({ remote }, target) =>
          target.set(background, [...target.get(background), remote]),
      },
    }
    store.set(activeRemoteAtom, displayed)
    unsubscribe = subscribeToVault(store, [plugin])

    holi.pushPluginEvent('proof', { remote: owner, name: 'update', payload: {} })
    holi.pushPluginEvent('proof', { remote: owner, name: 'stop-recording', payload: {} })
    holi.pushPluginEvent('proof', { remote: displayed, name: 'update', payload: {} })

    expect(store.get(ordinary)).toEqual([displayed])
    expect(store.get(background)).toEqual([owner])
  })

  it('applies target sync and held-back events received before a cross-vault open resolves', async () => {
    const response = deferred<VaultSnapshot>()
    holi = installFakeHoli((op) => (op.path === 'vaults.open' ? response.promise : undefined))
    const store = createStore()
    store.set(activeRemoteAtom, 'syv-ai/alpha')
    store.set(openedRemoteAtom, 'syv-ai/alpha')
    store.set(syncStateAtom, { kind: 'offline', count: 2 })
    store.set(heldBackAtom, [{ path: 'alpha.bin', bytes: 200, limit: 100 }])
    unsubscribe = subscribeToVault(store)

    const opening = store.set(openVaultAtom, 'syv-ai/beta')
    await vi.waitFor(() =>
      expect(holi?.calls).toContainEqual({
        path: 'vaults.open',
        input: { remote: 'syv-ai/beta' },
      }),
    )
    holi.pushSyncState('syv-ai/beta', { kind: 'conflict', paths: ['main.md'] })
    holi.pushHeldBack('syv-ai/beta', [{ path: 'beta.bin', bytes: 300, limit: 100 }])

    expect(store.get(activeRemoteAtom)).toBe('syv-ai/alpha')
    expect(store.get(syncStateAtom)).toEqual({ kind: 'offline', count: 2 })
    expect(store.get(heldBackAtom).map((file) => file.path)).toEqual(['alpha.bin'])

    response.resolve(snapshot('beta.md'))
    await expect(opening).resolves.toBe(true)
    expect(store.get(activeRemoteAtom)).toBe('syv-ai/beta')
    expect(store.get(syncStateAtom)).toEqual({ kind: 'conflict', paths: ['main.md'] })
    expect(store.get(heldBackAtom).map((file) => file.path)).toEqual(['beta.bin'])
  })

  it('waits for target settings before dispatching navigation events', async () => {
    const betaSettings = deferred<unknown>()
    const gammaSettings = deferred<unknown>()
    holi = installFakeHoli((op) => {
      if (op.path === 'vaults.open') return snapshot()
      if (op.path === 'settings.read') {
        const { remote } = op.input as { remote: string }
        return remote === 'syv-ai/beta' ? betaSettings.promise : gammaSettings.promise
      }
      return undefined
    })
    const store = createStore()
    const handled = atom<string[]>([])
    const plugin: RendererPlugin = {
      info: { id: 'google', label: 'Google', default: true },
      events: {
        'mail-open': ({ remote }, eventStore) => {
          eventStore.set(handled, (events) => [...events, remote])
          eventStore.set(openTabAtom, { kind: 'app', id: 'mail' })
        },
      },
    }
    store.set(installedPluginsAtom, [plugin])
    store.set(activeRemoteAtom, 'syv-ai/origin')
    store.set(openedRemoteAtom, 'syv-ai/origin')
    unsubscribe = subscribeToVault(store, [plugin])

    holi.pushNavigate({
      remote: 'syv-ai/beta',
      plugin: 'google',
      name: 'mail-open',
      payload: {},
      provenance: 'user',
    })
    await vi.waitFor(() =>
      expect(holi?.calls).toContainEqual({
        path: 'settings.read',
        input: { remote: 'syv-ai/beta' },
      }),
    )
    betaSettings.resolve({
      ...VAULT_SETTING_DEFAULTS,
      plugins: { ...VAULT_SETTING_DEFAULTS.plugins, google: false },
      warnings: [],
    })
    await vi.waitFor(() => expect(store.get(activeRemoteAtom)).toBe('syv-ai/beta'))
    expect(store.get(handled)).toEqual([])
    expect(store.get(openTabAtom)).not.toEqual({ kind: 'app', id: 'mail' })

    holi.pushNavigate({
      remote: 'syv-ai/gamma',
      plugin: 'google',
      name: 'mail-open',
      payload: {},
      provenance: 'user',
    })
    await vi.waitFor(() =>
      expect(holi?.calls).toContainEqual({
        path: 'settings.read',
        input: { remote: 'syv-ai/gamma' },
      }),
    )
    store.set(openTabAtom, { kind: 'settings' })
    gammaSettings.resolve({
      ...VAULT_SETTING_DEFAULTS,
      plugins: { ...VAULT_SETTING_DEFAULTS.plugins, google: true },
      warnings: [],
    })
    await vi.waitFor(() => expect(store.get(activeRemoteAtom)).toBe('syv-ai/gamma'))
    expect(store.get(handled)).toEqual([])
    expect(store.get(shellWorkspaceAtom).active).toBe(tabKey({ kind: 'settings' }))
  })

  it('follows the latest same-vault settings read before dispatching navigation', async () => {
    const settingsReads = [deferred<unknown>(), deferred<unknown>()]
    holi = installFakeHoli((op) => {
      if (op.path === 'vaults.open') return snapshot()
      if (op.path === 'settings.read')
        return settingsReads[
          holi!.calls.filter((call) => call.path === 'settings.read').length - 1
        ]!.promise
      return undefined
    })
    const store = createStore()
    const handled = atom<string[]>([])
    const plugin: RendererPlugin = {
      info: { id: 'target', label: 'Target', default: true },
      events: {
        open: ({ remote }, target) => target.set(handled, (events) => [...events, remote]),
      },
    }
    store.set(installedPluginsAtom, [plugin])
    store.set(activeRemoteAtom, 'syv-ai/origin')
    store.set(openedRemoteAtom, 'syv-ai/origin')
    unsubscribe = subscribeToVault(store, [plugin])

    holi.pushNavigate({
      remote: 'syv-ai/target',
      plugin: 'target',
      name: 'open',
      payload: {},
      provenance: 'user',
    })
    await vi.waitFor(() =>
      expect(holi?.calls.filter((call) => call.path === 'settings.read')).toHaveLength(1),
    )
    void store.set(loadVaultSettingsAtom, { force: true })
    await vi.waitFor(() =>
      expect(holi?.calls.filter((call) => call.path === 'settings.read')).toHaveLength(2),
    )

    settingsReads[0]!.resolve({ ...VAULT_SETTING_DEFAULTS, warnings: [] })
    await Promise.resolve()
    expect(store.get(handled)).toEqual([])
    settingsReads[1]!.resolve({ ...VAULT_SETTING_DEFAULTS, warnings: [] })
    await vi.waitFor(() => expect(store.get(handled)).toEqual(['syv-ai/target']))
    expect(holi.calls.filter((call) => call.path === 'settings.read')).toHaveLength(2)
  })

  it('follows superseded settings reads until navigation settings publish', async () => {
    const settingsReads = [deferred<unknown>(), deferred<unknown>(), deferred<unknown>()]
    holi = installFakeHoli((op) => {
      if (op.path === 'vaults.open') return snapshot()
      if (op.path === 'settings.read')
        return settingsReads[
          holi!.calls.filter((call) => call.path === 'settings.read').length - 1
        ]!.promise
      return undefined
    })
    const store = createStore()
    const handled = atom<string[]>([])
    const plugin: RendererPlugin = {
      info: { id: 'target', label: 'Target', default: true },
      events: {
        open: ({ remote }, target) => target.set(handled, (events) => [...events, remote]),
      },
    }
    store.set(installedPluginsAtom, [plugin])
    store.set(activeRemoteAtom, 'syv-ai/origin')
    store.set(openedRemoteAtom, 'syv-ai/origin')
    unsubscribe = subscribeToVault(store, [plugin])

    holi.pushNavigate({
      remote: 'syv-ai/target',
      plugin: 'target',
      name: 'open',
      payload: {},
      provenance: 'user',
    })
    await vi.waitFor(() =>
      expect(holi?.calls.filter((call) => call.path === 'settings.read')).toHaveLength(1),
    )
    void store.set(loadVaultSettingsAtom, { force: true })
    await vi.waitFor(() =>
      expect(holi?.calls.filter((call) => call.path === 'settings.read')).toHaveLength(2),
    )
    settingsReads[0]!.resolve({ ...VAULT_SETTING_DEFAULTS, warnings: [] })
    await Promise.resolve()
    void store.set(loadVaultSettingsAtom, { force: true })
    await vi.waitFor(() =>
      expect(holi?.calls.filter((call) => call.path === 'settings.read')).toHaveLength(3),
    )
    settingsReads[1]!.resolve({ ...VAULT_SETTING_DEFAULTS, warnings: [] })
    await Promise.resolve()
    expect(store.get(handled)).toEqual([])
    settingsReads[2]!.resolve({ ...VAULT_SETTING_DEFAULTS, warnings: [] })
    await vi.waitFor(() => expect(store.get(handled)).toEqual(['syv-ai/target']))
  })

  it('does not dispatch delayed settings after the destination leaves and returns', async () => {
    const settings = deferred<unknown>()
    holi = installFakeHoli((op) => {
      if (op.path === 'vaults.open') return snapshot()
      if (op.path === 'settings.read') return settings.promise
      return undefined
    })
    const store = createStore()
    const handled = atom(false)
    const plugin: RendererPlugin = {
      info: { id: 'google', label: 'Google', default: true },
      events: { open: (_event, target) => target.set(handled, true) },
    }
    store.set(installedPluginsAtom, [plugin])
    store.set(activeRemoteAtom, 'syv-ai/alpha')
    store.set(openedRemoteAtom, 'syv-ai/alpha')
    unsubscribe = subscribeToVault(store, [plugin])

    holi.pushNavigate({
      remote: 'syv-ai/alpha',
      plugin: 'google',
      name: 'open',
      payload: {},
      provenance: 'user',
    })
    await vi.waitFor(() =>
      expect(holi?.calls).toContainEqual({
        path: 'settings.read',
        input: { remote: 'syv-ai/alpha' },
      }),
    )
    store.set(activeRemoteAtom, 'syv-ai/beta')
    store.set(activeRemoteAtom, 'syv-ai/alpha')
    await store.set(openVaultAtom, 'syv-ai/alpha')
    settings.resolve({ ...VAULT_SETTING_DEFAULTS, warnings: [] })
    await Promise.resolve()

    expect(store.get(handled)).toBe(false)
  })

  it('refuses navigation into a plugin disabled in the target vault', async () => {
    holi = installFakeHoli((op) => (op.path === 'vaults.open' ? snapshot() : undefined))
    const store = createStore()
    const handled = atom(false)
    const plugin: RendererPlugin = {
      info: { id: 'target', label: 'Target', default: false },
      events: { 'target-open': (_event, eventStore) => eventStore.set(handled, true) },
    }
    store.set(installedPluginsAtom, [plugin])
    store.set(activeRemoteAtom, 'syv-ai/alpha')
    store.set(openedRemoteAtom, 'syv-ai/alpha')
    unsubscribe = subscribeToVault(store, [plugin])

    holi.pushNavigate({
      remote: 'syv-ai/alpha',
      plugin: 'target',
      name: 'target-open',
      payload: {},
      provenance: 'user',
    })
    expect(store.get(handled)).toBe(false)
  })

  it('dispatches ready same-vault notification without reopening the plugin vault', async () => {
    holi = installFakeHoli((op) => (op.path === 'vaults.open' ? snapshot() : undefined))
    const store = createStore()
    const handled = atom<string | null>(null)
    store.set(activeRemoteAtom, 'syv-ai/alpha')
    store.set(openedRemoteAtom, 'syv-ai/alpha')
    unsubscribe = subscribeToVault(store, [
      {
        info: { id: 'agent', label: 'Agent', default: true },
        events: {
          'inbox-open': ({ remote, payload }, eventStore) => {
            eventStore.set(handled, `${remote}:${(payload as { session: string }).session}`)
          },
        },
      },
    ])

    holi.pushNavigate({
      remote: 'syv-ai/alpha',
      plugin: 'agent',
      name: 'inbox-open',
      payload: { session: 'existing-session' },
      provenance: 'user',
    })
    await vi.waitFor(() => expect(store.get(handled)).toBe('syv-ai/alpha:existing-session'))
    expect(holi.calls.filter((call) => call.path === 'vaults.open')).toHaveLength(0)
    expect(store.get(openedRemoteAtom)).toBe('syv-ai/alpha')
  })

  it('switches vaults then invokes the supplied plugin event handler locally', async () => {
    holi = installFakeHoli((op) => (op.path === 'vaults.open' ? snapshot() : undefined))
    const store = createStore()
    const handled = atom<string | null>(null)
    store.set(activeRemoteAtom, 'syv-ai/origin')
    store.set(openedRemoteAtom, 'syv-ai/origin')
    unsubscribe = subscribeToVault(store, [
      {
        info: { id: 'agent', label: 'Agent', default: true },
        events: {
          'inbox-open': ({ remote, payload }, eventStore) => {
            eventStore.set(handled, `${remote}:${(payload as { session: string }).session}`)
          },
        },
      },
    ])

    holi.pushNavigate({
      remote: 'syv-ai/target',
      plugin: 'agent',
      name: 'inbox-open',
      payload: { session: 'p0123456789ab' },
      provenance: 'user',
    })
    await vi.waitFor(() => expect(store.get(handled)).toBe('syv-ai/target:p0123456789ab'))

    expect(store.get(activeRemoteAtom)).toBe('syv-ai/target')
    expect(holi.calls).toContainEqual({ path: 'vaults.open', input: { remote: 'syv-ai/target' } })
    expect(holi.pluginSent).toEqual([])
  })

  it('does not route a navigation event when switching vaults fails', async () => {
    holi = installFakeHoli((op) => {
      if (op.path === 'vaults.open') {
        const { remote } = op.input as { remote: string }
        if (remote === 'syv-ai/target') throw new Error('switch refused')
        return snapshot('origin.md')
      }
      return undefined
    })
    const store = createStore()
    store.set(activeRemoteAtom, 'syv-ai/origin')
    store.set(openedRemoteAtom, 'syv-ai/origin')
    unsubscribe = subscribeToVault(store)
    const error = vi.spyOn(toast, 'error').mockImplementation(() => 'toast-id')

    holi.pushNavigate({
      remote: 'syv-ai/target',
      plugin: 'agent',
      name: 'inbox-open',
      payload: { session: 'p0123456789ab' },
      provenance: 'user',
    })
    await vi.waitFor(() => expect(error).toHaveBeenCalled())
    await vi.waitFor(() => expect(store.get(openedRemoteAtom)).toBe('syv-ai/origin'))
    expect(store.get(activeRemoteAtom)).toBe('syv-ai/origin')
    expect(holi.pluginSent).toEqual([])
    expect(holi.calls).toEqual([
      { path: 'vaults.open', input: { remote: 'syv-ai/target' } },
      { path: 'vaults.open', input: { remote: 'syv-ai/origin' } },
    ])
  })

  it('invokes the event handler locally when the target vault is already active', async () => {
    holi = installFakeHoli()
    const store = createStore()
    const handled = atom<string | null>(null)
    store.set(activeRemoteAtom, 'syv-ai/origin')
    store.set(openedRemoteAtom, 'syv-ai/origin')
    unsubscribe = subscribeToVault(store, [
      {
        info: { id: 'agent', label: 'Agent', default: true },
        events: {
          'inbox-open': ({ remote, payload }, eventStore) => {
            eventStore.set(handled, `${remote}:${(payload as { session: string }).session}`)
          },
        },
      },
    ])

    holi.pushNavigate({
      remote: 'syv-ai/origin',
      plugin: 'agent',
      name: 'inbox-open',
      payload: { session: 'p0123456789ab' },
      provenance: 'user',
    })
    await vi.waitFor(() => expect(store.get(handled)).toBe('syv-ai/origin:p0123456789ab'))

    expect(holi.calls).toEqual([])
    expect(holi.pluginSent).toEqual([])
  })

  it('lets a newer same-vault navigation supersede an older cross-vault open', async () => {
    const responses: ((value: VaultSnapshot) => void)[] = []
    holi = installFakeHoli((op) =>
      op.path === 'vaults.open'
        ? new Promise<VaultSnapshot>((resolve) => responses.push(resolve))
        : undefined,
    )
    const store = createStore()
    const handled = atom<string[]>([])
    store.set(activeRemoteAtom, 'syv-ai/alpha')
    store.set(openedRemoteAtom, 'syv-ai/alpha')
    unsubscribe = subscribeToVault(store, [
      {
        info: { id: 'agent', label: 'Agent', default: true },
        events: {
          open: ({ remote, payload }, eventStore) =>
            eventStore.set(handled, (events) => [...events, `${remote}:${String(payload)}`]),
        },
      },
    ])

    holi.pushNavigate({
      remote: 'syv-ai/beta',
      plugin: 'agent',
      name: 'open',
      payload: 'beta',
      provenance: 'user',
    })
    await vi.waitFor(() => expect(responses).toHaveLength(1))
    holi.pushNavigate({
      remote: 'syv-ai/alpha',
      plugin: 'agent',
      name: 'open',
      payload: 'alpha',
      provenance: 'user',
    })
    await vi.waitFor(() => expect(responses).toHaveLength(2))

    responses[1]!(snapshot('alpha-latest.md'))
    await vi.waitFor(() => expect(store.get(handled)).toEqual(['syv-ai/alpha:alpha']))
    responses[0]!(snapshot('beta-stale.md'))
    await vi.waitFor(() => expect(store.get(openedRemoteAtom)).toBe('syv-ai/alpha'))

    expect(store.get(activeRemoteAtom)).toBe('syv-ai/alpha')
    expect(store.get(snapshotAtom).docs.map((doc) => doc.path)).toEqual(['alpha-latest.md'])
    expect(store.get(handled)).toEqual(['syv-ai/alpha:alpha'])
  })

  it('lists vaults and makes the first one active', async () => {
    holi = installFakeHoli(() => [entry('syv-ai/notes'), entry('syv-ai/other')])
    const store = createStore()

    await store.set(loadVaultsAtom)

    expect(store.get(vaultsAtom).map((v) => v.remote)).toEqual(['syv-ai/notes', 'syv-ai/other'])
    expect(store.get(activeRemoteAtom)).toBe('syv-ai/notes')
  })

  it('replaces the snapshot wholesale, so a deleted note disappears', async () => {
    holi = installFakeHoli()
    const store = createStore()
    store.set(activeRemoteAtom, 'syv-ai/notes')
    store.set(openedRemoteAtom, 'syv-ai/notes')
    unsubscribe = subscribeToVault(store)

    holi.pushSnapshot('syv-ai/notes', snapshot('a.md', 'b.md'))
    expect(store.get(snapshotAtom).docs.map((d) => d.path)).toEqual(['a.md', 'b.md'])

    holi.pushSnapshot('syv-ai/notes', snapshot('a.md'))

    expect(store.get(snapshotAtom).docs.map((d) => d.path)).toEqual(['a.md'])
  })

  it('does not let an older open overwrite a newer vault selection', async () => {
    const responses = new Map<string, (value: VaultSnapshot) => void>()
    holi = installFakeHoli((op) => {
      if (op.path !== 'vaults.open') return undefined
      const remote = (op.input as { remote: string }).remote
      return new Promise<VaultSnapshot>((resolve) => responses.set(remote, resolve))
    })
    const store = createStore()
    store.set(activeRemoteAtom, 'syv-ai/alpha')

    const alpha = store.set(openVaultAtom, 'syv-ai/alpha')
    await vi.waitFor(() => expect(responses.has('syv-ai/alpha')).toBe(true))
    store.set(activeRemoteAtom, 'syv-ai/beta')
    const beta = store.set(openVaultAtom, 'syv-ai/beta')
    await vi.waitFor(() => expect(responses.has('syv-ai/beta')).toBe(true))

    responses.get('syv-ai/beta')!(snapshot('beta.md'))
    await beta
    responses.get('syv-ai/alpha')!(snapshot('alpha.md'))
    await alpha

    expect(store.get(activeRemoteAtom)).toBe('syv-ai/beta')
    expect(store.get(snapshotAtom).docs.map((doc) => doc.path)).toEqual(['beta.md'])
    expect(store.get(openedRemoteAtom)).toBe('syv-ai/beta')
  })

  it('rejects an open after the selection changes before another open starts', async () => {
    let resolveOpen!: (value: VaultSnapshot) => void
    holi = installFakeHoli(() => new Promise<VaultSnapshot>((resolve) => (resolveOpen = resolve)))
    const store = createStore()
    store.set(activeRemoteAtom, 'syv-ai/alpha')

    const pending = store.set(openVaultAtom, 'syv-ai/alpha')
    await vi.waitFor(() => expect(holi!.calls).toHaveLength(1))
    store.set(activeRemoteAtom, 'syv-ai/beta')
    resolveOpen(snapshot('alpha.md'))

    await expect(pending).resolves.toBe(false)
    expect(store.get(activeRemoteAtom)).toBe('syv-ai/beta')
    expect(store.get(snapshotAtom).docs).toEqual([])
    expect(store.get(openedRemoteAtom)).toBeNull()
  })

  it('uses the latest intent for A→B→A and overlapping same-vault opens', async () => {
    const responses: ((value: VaultSnapshot) => void)[] = []
    holi = installFakeHoli(() => new Promise<VaultSnapshot>((resolve) => responses.push(resolve)))
    const store = createStore()
    store.set(activeRemoteAtom, 'syv-ai/alpha')

    const first = store.set(openVaultAtom, 'syv-ai/alpha')
    await vi.waitFor(() => expect(responses).toHaveLength(1))
    store.set(activeRemoteAtom, 'syv-ai/beta')
    store.set(activeRemoteAtom, 'syv-ai/alpha')
    const second = store.set(openVaultAtom, 'syv-ai/alpha')
    await vi.waitFor(() => expect(responses).toHaveLength(2))

    responses[1]!(snapshot('latest.md'))
    await expect(second).resolves.toBe(true)
    responses[0]!(snapshot('stale.md'))
    await expect(first).resolves.toBe(false)

    expect(store.get(activeRemoteAtom)).toBe('syv-ai/alpha')
    expect(store.get(snapshotAtom).docs.map((doc) => doc.path)).toEqual(['latest.md'])
    expect(store.get(openedRemoteAtom)).toBe('syv-ai/alpha')
  })

  it('supersedes a pending cross-vault document open with a same-vault intent', async () => {
    const responses: ((value: VaultSnapshot) => void)[] = []
    holi = installFakeHoli((op) =>
      op.path === 'vaults.open'
        ? new Promise<VaultSnapshot>((resolve) => responses.push(resolve))
        : undefined,
    )
    const store = createStore()
    store.set(activeRemoteAtom, 'syv-ai/alpha')
    store.set(openedRemoteAtom, 'syv-ai/alpha')
    unsubscribe = subscribeToVault(store)

    holi.pushOpen({ remote: 'syv-ai/beta', path: 'beta.md', provenance: 'user' })
    await vi.waitFor(() => expect(responses).toHaveLength(1))
    holi.pushOpen({ remote: 'syv-ai/alpha', path: 'alpha.md', provenance: 'user' })
    expect(store.get(openDocumentRequestAtom)).toMatchObject({ path: 'alpha.md' })

    responses[0]!(snapshot('stale-beta.md'))
    await vi.waitFor(() => expect(holi!.calls).toHaveLength(2))
    expect((holi!.calls[1]!.input as { remote: string }).remote).toBe('syv-ai/alpha')
    responses[1]!(snapshot('alpha.md'))
    await vi.waitFor(() =>
      expect(store.get(snapshotAtom).docs.map((doc) => doc.path)).toEqual(['alpha.md']),
    )

    expect(store.get(activeRemoteAtom)).toBe('syv-ai/alpha')
    expect(store.get(openedRemoteAtom)).toBe('syv-ai/alpha')
  })

  it('recovers the selected vault before its superseded initial open became ready', async () => {
    const { opens, physicalRemote } = controlledOpens(3)
    const [initial, beta, recovery] = opens
    const store = createStore()
    store.set(activeRemoteAtom, 'syv-ai/alpha')
    unsubscribe = subscribeToVault(store)
    const { ready, signal } = observeReady()

    expect(store.get(selectedVaultOpenAttemptedAtom)).toBe(false)
    const initialOpen = store.set(openVaultAtom, 'syv-ai/alpha')
    expect(await initial!.entered.promise).toBe('syv-ai/alpha')
    expect(store.get(selectedVaultOpenAttemptedAtom)).toBe(true)
    holi!.pushOpen({ remote: 'syv-ai/beta', path: 'stale-beta.md', provenance: 'user' })
    expect(await beta!.entered.promise).toBe('syv-ai/beta')
    holi!.pushOpen({
      remote: 'syv-ai/alpha',
      path: 'latest-alpha.md',
      heading: 'latest',
      provenance: 'user',
    })
    expect(await recovery!.entered.promise).toBe('syv-ai/alpha')
    expect(store.get(openedRemoteAtom)).toBeNull()
    expect(signal).not.toHaveBeenCalled()

    initial!.response.resolve(snapshot('stale-initial.md'))
    await expect(initialOpen).resolves.toBe(false)
    beta!.response.resolve(snapshot('stale-beta.md'))
    recovery!.response.resolve(snapshot('latest-alpha.md'))
    await ready

    expect(holi!.calls.map((call) => call.input)).toEqual([
      { remote: 'syv-ai/alpha' },
      { remote: 'syv-ai/beta' },
      { remote: 'syv-ai/alpha' },
    ])
    expect(physicalRemote()).toBe('syv-ai/alpha')
    expect(store.get(activeRemoteAtom)).toBe('syv-ai/alpha')
    expect(store.get(openedRemoteAtom)).toBe('syv-ai/alpha')
    expect(store.get(snapshotAtom)).toEqual(snapshot('latest-alpha.md'))
    expect(store.get(openDocumentRequestAtom)).toMatchObject({ path: 'latest-alpha.md' })
    expect(store.get(pendingHeadingAtom)).toEqual({ path: 'latest-alpha.md', heading: 'latest' })
    expect(signal).toHaveBeenCalledOnce()
  })

  it('catches a failed superseding flush and restores selection without retrying dirty buffers', async () => {
    const { opens, physicalRemote } = controlledOpens(2)
    const [beta, recovery] = opens
    const store = createStore()
    store.set(activeRemoteAtom, 'syv-ai/alpha')
    store.set(openedRemoteAtom, 'syv-ai/alpha')
    store.set(snapshotAtom, snapshot('alpha.md'))
    unsubscribe = subscribeToVault(store)
    holi!.pushOpen({ remote: 'syv-ai/alpha', path: 'alpha.md', provenance: 'user' })
    const workspace = store.get(shellWorkspaceAtom)
    const document = store.get(openDocumentRequestAtom)
    const { ready, signal } = observeReady()
    const errorShown = deferred<void>()
    const errorToast = vi.spyOn(toast, 'error').mockImplementation(() => {
      errorShown.resolve()
      return 'error'
    })
    vi.spyOn(console, 'error').mockImplementation(() => {})

    holi!.pushOpen({ remote: 'syv-ai/beta', path: 'stale-beta.md', provenance: 'user' })
    expect(await beta!.entered.promise).toBe('syv-ai/beta')
    expect(store.get(openedRemoteAtom)).toBeNull()
    const flush = vi.fn(() => Promise.reject(new Error('write failed')))
    const unregister = registerBuffer(flush)
    try {
      holi!.pushOpen({ remote: 'syv-ai/gamma', path: 'failed-gamma.md', provenance: 'user' })
      await errorShown.promise
      expect(await recovery!.entered.promise).toBe('syv-ai/alpha')
      expect(errorToast).toHaveBeenCalledWith('Couldn’t open the document.', {
        description: 'write failed',
      })
      expect(store.get(openedRemoteAtom)).toBeNull()
      expect(signal).not.toHaveBeenCalled()
      beta!.response.resolve(snapshot('stale-beta.md'))
      recovery!.response.resolve(snapshot('alpha.md'))
      await ready

      expect(holi!.calls.map((call) => call.input)).toEqual([
        { remote: 'syv-ai/beta' },
        { remote: 'syv-ai/alpha' },
      ])
      expect(physicalRemote()).toBe('syv-ai/alpha')
      expect(store.get(activeRemoteAtom)).toBe('syv-ai/alpha')
      expect(store.get(openedRemoteAtom)).toBe('syv-ai/alpha')
      expect(store.get(snapshotAtom)).toEqual(snapshot('alpha.md'))
      expect(store.get(openDocumentRequestAtom)).toBe(document)
      expect(store.get(shellWorkspaceAtom)).toBe(workspace)
      expect(flush).toHaveBeenCalledOnce()
      expect(signal).toHaveBeenCalledOnce()
      await expect(flushAllBuffers()).rejects.toThrow('write failed')
      expect(flush).toHaveBeenCalledTimes(2)
    } finally {
      unregister()
    }
  })

  it('does not start recovery for a failed intent after the selection changed away and back', async () => {
    const { opens } = controlledOpens(1)
    const store = createStore()
    store.set(activeRemoteAtom, 'syv-ai/alpha')
    store.set(openedRemoteAtom, 'syv-ai/alpha')
    unsubscribe = subscribeToVault(store)
    holi!.pushOpen({ remote: 'syv-ai/beta', path: 'stale-beta.md', provenance: 'user' })
    await opens[0]!.entered.promise
    const flushing = deferred<void>()
    const flush = deferred<void>()
    const unregister = registerBuffer(() => {
      flushing.resolve()
      return flush.promise
    })
    const errorShown = deferred<void>()
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.spyOn(toast, 'error').mockImplementation(() => {
      errorShown.resolve()
      return 'error'
    })
    const { signal } = observeReady()
    try {
      holi!.pushOpen({ remote: 'syv-ai/gamma', path: 'failed-gamma.md', provenance: 'user' })
      await flushing.promise
      store.set(activeRemoteAtom, 'syv-ai/delta')
      store.set(activeRemoteAtom, 'syv-ai/alpha')
      flush.reject(new Error('write failed'))
      await errorShown.promise
      opens[0]!.response.resolve(snapshot('stale-beta.md'))

      expect(holi!.calls).toHaveLength(1)
      expect(store.get(activeRemoteAtom)).toBe('syv-ai/alpha')
      expect(store.get(openedRemoteAtom)).toBeNull()
      expect(store.get(openDocumentRequestAtom)).toBeNull()
      expect(signal).not.toHaveBeenCalled()
    } finally {
      unregister()
    }
  })

  it('fences recovery after a newer selection, including a return to the same remote', async () => {
    const { opens, physicalRemote } = controlledOpens(3)
    const [beta, recovery, latest] = opens
    const store = createStore()
    store.set(activeRemoteAtom, 'syv-ai/alpha')
    store.set(openedRemoteAtom, 'syv-ai/alpha')
    unsubscribe = subscribeToVault(store)
    const { signal } = observeReady()
    const published: VaultSnapshot[] = []
    const off = store.sub(snapshotAtom, () => published.push(store.get(snapshotAtom)))
    try {
      holi!.pushOpen({ remote: 'syv-ai/beta', path: 'stale-beta.md', provenance: 'user' })
      await beta!.entered.promise
      holi!.pushOpen({ remote: 'syv-ai/alpha', path: 'alpha.md', provenance: 'user' })
      await recovery!.entered.promise
      store.set(activeRemoteAtom, 'syv-ai/gamma')
      store.set(activeRemoteAtom, 'syv-ai/alpha')
      expect(store.get(selectedVaultOpenAttemptedAtom)).toBe(false)
      const latestOpen = store.set(openVaultAtom, 'syv-ai/alpha')
      await latest!.entered.promise
      recovery!.response.resolve(snapshot('stale-recovery.md'))
      beta!.response.resolve(snapshot('stale-beta.md'))
      latest!.response.resolve(snapshot('selected-alpha.md'))
      await expect(latestOpen).resolves.toBe(true)

      expect(physicalRemote()).toBe('syv-ai/alpha')
      expect(store.get(activeRemoteAtom)).toBe('syv-ai/alpha')
      expect(store.get(openedRemoteAtom)).toBe('syv-ai/alpha')
      expect(published).toEqual([snapshot('selected-alpha.md')])
      expect(signal).not.toHaveBeenCalled()
      expect(holi!.calls).toHaveLength(3)
    } finally {
      off()
    }
  })

  it('lets a newer same-vault document intent replace an in-flight recovery', async () => {
    const { opens, physicalRemote } = controlledOpens(3)
    const [beta, staleRecovery, recovery] = opens
    const store = createStore()
    store.set(activeRemoteAtom, 'syv-ai/alpha')
    store.set(openedRemoteAtom, 'syv-ai/alpha')
    unsubscribe = subscribeToVault(store)
    const { ready, signal } = observeReady()
    const published: VaultSnapshot[] = []
    const off = store.sub(snapshotAtom, () => published.push(store.get(snapshotAtom)))
    try {
      holi!.pushOpen({ remote: 'syv-ai/beta', path: 'stale-beta.md', provenance: 'user' })
      await beta!.entered.promise
      holi!.pushOpen({ remote: 'syv-ai/alpha', path: 'older-alpha.md', provenance: 'user' })
      await staleRecovery!.entered.promise
      holi!.pushOpen({ remote: 'syv-ai/alpha', path: 'latest-alpha.md', provenance: 'user' })
      expect(await recovery!.entered.promise).toBe('syv-ai/alpha')
      expect(store.get(openedRemoteAtom)).toBeNull()
      staleRecovery!.response.resolve(snapshot('stale-recovery.md'))
      beta!.response.resolve(snapshot('stale-beta.md'))
      recovery!.response.resolve(snapshot('latest-alpha.md'))
      await ready

      expect(physicalRemote()).toBe('syv-ai/alpha')
      expect(store.get(activeRemoteAtom)).toBe('syv-ai/alpha')
      expect(store.get(openedRemoteAtom)).toBe('syv-ai/alpha')
      expect(store.get(openDocumentRequestAtom)).toMatchObject({ path: 'latest-alpha.md' })
      expect(published).toEqual([snapshot('latest-alpha.md')])
      expect(signal).toHaveBeenCalledOnce()
      expect(holi!.calls).toHaveLength(3)
    } finally {
      off()
    }
  })

  it('lets a newer cross-vault document intent supersede recovery without stale readiness', async () => {
    const { opens, physicalRemote } = controlledOpens(3)
    const [beta, recovery, gamma] = opens
    const store = createStore()
    store.set(activeRemoteAtom, 'syv-ai/alpha')
    store.set(openedRemoteAtom, 'syv-ai/alpha')
    unsubscribe = subscribeToVault(store)
    const { signal } = observeReady()
    const documentOpened = deferred<void>()
    const off = store.sub(openDocumentRequestAtom, () => {
      if (store.get(openDocumentRequestAtom)?.path === 'gamma.md') documentOpened.resolve()
    })
    const published: VaultSnapshot[] = []
    const offSnapshot = store.sub(snapshotAtom, () => published.push(store.get(snapshotAtom)))
    try {
      holi!.pushOpen({ remote: 'syv-ai/beta', path: 'stale-beta.md', provenance: 'user' })
      await beta!.entered.promise
      holi!.pushOpen({ remote: 'syv-ai/alpha', path: 'alpha.md', provenance: 'user' })
      await recovery!.entered.promise
      holi!.pushOpen({ remote: 'syv-ai/gamma', path: 'gamma.md', provenance: 'user' })
      expect(await gamma!.entered.promise).toBe('syv-ai/gamma')
      expect(store.get(openedRemoteAtom)).toBeNull()
      recovery!.response.resolve(snapshot('stale-recovery.md'))
      beta!.response.resolve(snapshot('stale-beta.md'))
      gamma!.response.resolve(snapshot('gamma.md'))
      await documentOpened.promise

      expect(physicalRemote()).toBe('syv-ai/gamma')
      expect(store.get(activeRemoteAtom)).toBe('syv-ai/gamma')
      expect(store.get(openedRemoteAtom)).toBe('syv-ai/gamma')
      expect(published).toEqual([snapshot('gamma.md')])
      expect(signal).not.toHaveBeenCalled()
      expect(holi!.calls).toHaveLength(3)
    } finally {
      off()
      offSnapshot()
    }
  })

  it('keeps shell open ownership across document-selected vaults and cleared readiness', async () => {
    const { opens, physicalRemote } = controlledOpens(3)
    const [beta, gamma, recovery] = opens
    const store = createStore()
    store.set(activeRemoteAtom, 'syv-ai/alpha')
    unsubscribe = subscribeToVault(store)
    const betaDocument = deferred<void>()
    const off = store.sub(openDocumentRequestAtom, () => {
      if (store.get(openDocumentRequestAtom)?.path === 'beta.md') betaDocument.resolve()
    })
    const { ready } = observeReady()
    try {
      holi!.pushOpen({ remote: 'syv-ai/beta', path: 'beta.md', provenance: 'user' })
      await beta!.entered.promise
      beta!.response.resolve(snapshot('beta.md'))
      await betaDocument.promise
      expect(store.get(activeRemoteAtom)).toBe('syv-ai/beta')
      expect(store.get(selectedVaultOpenAttemptedAtom)).toBe(true)
      holi!.pushOpen({ remote: 'syv-ai/gamma', path: 'stale-gamma.md', provenance: 'user' })
      await gamma!.entered.promise
      expect(store.get(openedRemoteAtom)).toBeNull()
      expect(store.get(selectedVaultOpenAttemptedAtom)).toBe(true)
      holi!.pushOpen({ remote: 'syv-ai/beta', path: 'latest-beta.md', provenance: 'user' })
      expect(await recovery!.entered.promise).toBe('syv-ai/beta')
      expect(store.get(selectedVaultOpenAttemptedAtom)).toBe(true)
      gamma!.response.resolve(snapshot('stale-gamma.md'))
      recovery!.response.resolve(snapshot('latest-beta.md'))
      await ready

      expect(physicalRemote()).toBe('syv-ai/beta')
      expect(store.get(activeRemoteAtom)).toBe('syv-ai/beta')
      expect(store.get(openedRemoteAtom)).toBe('syv-ai/beta')
      expect(store.get(selectedVaultOpenAttemptedAtom)).toBe(true)
      expect(store.get(openDocumentRequestAtom)).toMatchObject({ path: 'latest-beta.md' })
      expect(holi!.calls).toHaveLength(3)
    } finally {
      off()
    }
  })

  it('reports recovery failure without retry loops or false readiness', async () => {
    const { opens } = controlledOpens(2)
    const [beta, recovery] = opens
    const store = createStore()
    store.set(activeRemoteAtom, 'syv-ai/alpha')
    store.set(openedRemoteAtom, 'syv-ai/alpha')
    unsubscribe = subscribeToVault(store)
    const { signal } = observeReady()
    const errorShown = deferred<void>()
    vi.spyOn(toast, 'error').mockImplementation(() => {
      errorShown.resolve()
      return 'error'
    })

    holi!.pushOpen({ remote: 'syv-ai/beta', path: 'stale-beta.md', provenance: 'user' })
    await beta!.entered.promise
    holi!.pushOpen({ remote: 'syv-ai/alpha', path: 'alpha.md', provenance: 'user' })
    await recovery!.entered.promise
    beta!.response.resolve(snapshot('stale-beta.md'))
    recovery!.response.reject(new Error('open failed'))
    await errorShown.promise

    expect(toast.error).toHaveBeenCalledWith('Couldn’t open the document.', {
      description: 'open failed',
    })
    expect(store.get(activeRemoteAtom)).toBe('syv-ai/alpha')
    expect(store.get(openedRemoteAtom)).toBeNull()
    expect(signal).not.toHaveBeenCalled()
    expect(holi!.calls).toHaveLength(2)
  })

  it('clears document runs only when a different remote becomes active', async () => {
    holi = installFakeHoli((op) => (op.path === 'vaults.open' ? snapshot('shared.md') : undefined))
    const store = createStore()
    store.set(documentRunsAtom, { 'shared.md': { status: 'completed' } } as never)
    store.set(activeRemoteAtom, 'syv-ai/alpha')
    expect(store.get(documentRunsAtom)).toEqual({})
    store.set(documentRunsAtom, { 'shared.md': { status: 'completed' } } as never)
    store.set(activeRemoteAtom, 'syv-ai/alpha')
    expect(store.get(documentRunsAtom)).toHaveProperty('shared.md')

    await store.set(openVaultAtom, 'syv-ai/beta')
    expect(store.get(documentRunsAtom)).toEqual({})
  })

  it('waits for dirty buffers before opening another vault', async () => {
    holi = installFakeHoli((op) => (op.path === 'vaults.open' ? snapshot('beta.md') : undefined))
    const store = createStore()
    store.set(activeRemoteAtom, 'syv-ai/alpha')
    let finishFlush!: () => void
    const unregister = registerBuffer(() => new Promise<void>((resolve) => (finishFlush = resolve)))

    const pending = store.set(openVaultAtom, 'syv-ai/beta')
    await vi.waitFor(() => expect(finishFlush).toBeTypeOf('function'))
    expect(holi.calls).toEqual([])
    finishFlush()
    await expect(pending).resolves.toBe(true)
    unregister()
    expect(holi.calls.map((call) => call.path)).toEqual(['vaults.open'])
  })

  it('does not open another vault when flushing a buffer fails', async () => {
    holi = installFakeHoli()
    const store = createStore()
    store.set(activeRemoteAtom, 'syv-ai/alpha')
    const unregister = registerBuffer(() => Promise.reject(new Error('write failed')))
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})

    await expect(store.set(openVaultAtom, 'syv-ai/beta')).rejects.toThrow('write failed')
    unregister()
    error.mockRestore()
    expect(holi.calls).toEqual([])
    expect(store.get(activeRemoteAtom)).toBe('syv-ai/alpha')
  })

  it('does not open a stale remote if selection changes while buffers flush', async () => {
    holi = installFakeHoli()
    const store = createStore()
    store.set(activeRemoteAtom, 'syv-ai/alpha')
    let finishFlush!: () => void
    const unregister = registerBuffer(() => new Promise<void>((resolve) => (finishFlush = resolve)))

    const pending = store.set(openVaultAtom, 'syv-ai/beta')
    await vi.waitFor(() => expect(finishFlush).toBeTypeOf('function'))
    store.set(activeRemoteAtom, 'syv-ai/gamma')
    finishFlush()
    await expect(pending).resolves.toBe(false)
    unregister()
    expect(holi.calls).toEqual([])
    expect(store.get(activeRemoteAtom)).toBe('syv-ai/gamma')
  })

  it('does not publish a snapshot query for a no-longer-active vault', async () => {
    let resolveSnapshot!: (value: VaultSnapshot) => void
    holi = installFakeHoli(
      () => new Promise<VaultSnapshot>((resolve) => (resolveSnapshot = resolve)),
    )
    const store = createStore()
    store.set(activeRemoteAtom, 'syv-ai/alpha')

    const pending = store.set(loadSnapshotAtom)
    await vi.waitFor(() => expect(holi!.calls).toHaveLength(1))
    store.set(activeRemoteAtom, 'syv-ai/beta')
    resolveSnapshot(snapshot('alpha.md'))
    await pending

    expect(store.get(snapshotAtom).docs).toEqual([])
  })

  it('opening a vault switches the active remote and takes its snapshot', async () => {
    holi = installFakeHoli((op) => (op.path === 'vaults.open' ? snapshot('other.md') : undefined))
    const store = createStore()

    await store.set(openVaultAtom, 'syv-ai/other')

    expect(store.get(activeRemoteAtom)).toBe('syv-ai/other')
    expect(store.get(snapshotAtom).docs.map((d) => d.path)).toEqual(['other.md'])
    expect(holi.calls.map((c) => c.path)).toEqual(['vaults.open'])
  })
})

describe('getting a vault in the first place', () => {
  it('adds an existing repo and makes it the open vault', async () => {
    holi = installFakeHoli((op) => {
      if (op.path === 'vaults.add') return snapshot('README.md')
      if (op.path === 'vaults.list') return [entry('syv-ai/notes')]
      return undefined
    })
    const store = createStore()

    await store.set(addVaultAtom, 'syv-ai/notes')

    expect(store.get(activeRemoteAtom)).toBe('syv-ai/notes')
    expect(store.get(snapshotAtom).docs.map((d) => d.path)).toEqual(['README.md'])
    expect(store.get(vaultsAtom).map((v) => v.remote)).toEqual(['syv-ai/notes'])
  })

  it('creates a new vault and returns the remote, activating nothing', async () => {
    holi = installFakeHoli((op) => {
      if (op.path === 'vaults.create') return snapshot('AGENTS.md', 'README.md')
      if (op.path === 'vaults.list') return [entry('syv-ai/fresh')]
      return undefined
    })
    const store = createStore()
    store.set(activeRemoteAtom, 'syv-ai/already-open')

    const remote = await store.set(createVaultAtom, { name: 'fresh', owner: 'syv-ai' })

    expect(remote).toBe('syv-ai/fresh')
    expect(store.get(activeRemoteAtom)).toBe('syv-ai/already-open')
    expect(store.get(vaultsAtom)).toEqual([])
  })

  it('surfaces a refusal instead of leaving a half-open vault', async () => {
    holi = installFakeHoli(() => {
      throw new Error('could not clone syv-ai/nope')
    })
    const store = createStore()

    await expect(store.set(addVaultAtom, 'syv-ai/nope')).rejects.toThrow(/could not clone/)
    expect(store.get(activeRemoteAtom)).toBeNull()
  })
})

describe('a failed open', () => {
  const failFirst = () => {
    let attempts = 0
    holi = installFakeHoli((op) => {
      if (op.path !== 'vaults.open') return undefined
      attempts += 1
      if (attempts === 1) throw new Error('EPERM: operation not permitted')
      return snapshot('note.md')
    })
  }

  it('is kept with its reason, and a retry opens the vault', async () => {
    failFirst()
    const signal = vi.spyOn(window.holi.vault, 'openReady')
    const store = createStore()
    store.set(activeRemoteAtom, 'syv-ai/alpha')

    await expect(store.set(openVaultAtom, 'syv-ai/alpha')).rejects.toThrow('EPERM')
    expect(store.get(vaultOpenFailureAtom)).toEqual({
      remote: 'syv-ai/alpha',
      message: 'EPERM: operation not permitted',
    })

    await store.set(retryVaultOpenAtom)
    expect(store.get(vaultOpenFailureAtom)).toBeNull()
    expect(store.get(openedRemoteAtom)).toBe('syv-ai/alpha')
    expect(store.get(snapshotAtom).docs.map((doc) => doc.path)).toEqual(['note.md'])
    expect(signal).toHaveBeenCalledTimes(1)
  })

  it('stays reported when the retry fails too', async () => {
    holi = installFakeHoli((op) => {
      if (op.path === 'vaults.open') throw new Error('still locked')
      return undefined
    })
    const store = createStore()
    store.set(activeRemoteAtom, 'syv-ai/alpha')
    await expect(store.set(openVaultAtom, 'syv-ai/alpha')).rejects.toThrow('still locked')

    await store.set(retryVaultOpenAtom)

    expect(store.get(vaultOpenFailureAtom)?.message).toBe('still locked')
  })

  it('is forgotten once another vault is selected', async () => {
    failFirst()
    const store = createStore()
    store.set(activeRemoteAtom, 'syv-ai/alpha')
    await expect(store.set(openVaultAtom, 'syv-ai/alpha')).rejects.toThrow()

    store.set(activeRemoteAtom, 'syv-ai/beta')

    expect(store.get(vaultOpenFailureAtom)).toBeNull()
  })

  it('is not reported for an open a newer one has replaced', async () => {
    const { opens } = controlledOpens(2)
    const store = createStore()
    store.set(activeRemoteAtom, 'syv-ai/alpha')
    const first = store.set(openVaultAtom, 'syv-ai/alpha')
    await opens[0]!.entered.promise
    const second = store.set(openVaultAtom, 'syv-ai/alpha')
    await opens[1]!.entered.promise

    opens[0]!.response.reject(new Error('stale'))
    await expect(first).rejects.toThrow('stale')
    expect(store.get(vaultOpenFailureAtom)).toBeNull()

    opens[1]!.response.resolve(snapshot())
    await second
    expect(store.get(vaultOpenFailureAtom)).toBeNull()
  })

  it('of another vault is not shown as the selected vault’s, and hides nothing', async () => {
    holi = installFakeHoli((op) => {
      if (op.path !== 'vaults.open') return undefined
      const { remote } = op.input as { remote: string }
      throw new Error(remote === 'syv-ai/beta' ? 'no clone' : 'locked')
    })
    const store = createStore()
    store.set(activeRemoteAtom, 'syv-ai/alpha')
    await expect(store.set(openVaultAtom, 'syv-ai/alpha')).rejects.toThrow('locked')

    await expect(store.set(openVaultAtom, 'syv-ai/beta')).rejects.toThrow('no clone')

    expect(store.get(vaultOpenFailureAtom)).toEqual({
      remote: 'syv-ai/alpha',
      message: 'locked',
    })
  })
})

describe('a failed open, with another on its way', () => {
  it('is not offered while the newer open saves, and returns if that one never reaches main', async () => {
    holi = installFakeHoli((op) => {
      if (op.path === 'vaults.open') throw new Error('locked')
      return undefined
    })
    const store = createStore()
    store.set(activeRemoteAtom, 'syv-ai/alpha')
    await expect(store.set(openVaultAtom, 'syv-ai/alpha')).rejects.toThrow('locked')
    const saving = deferred<void>()
    const unregister = registerBuffer(() => saving.promise)

    const newer = store.set(openVaultAtom, 'syv-ai/beta')
    expect(store.get(vaultOpenFailureAtom)).toBeNull()

    saving.reject(new Error('disk full'))
    await expect(newer).rejects.toThrow()
    expect(store.get(vaultOpenFailureAtom)?.message).toBe('locked')
    unregister()
  })

  it('stays hidden while the newer open of another vault is in main', async () => {
    const entered = deferred<void>()
    const inMain = deferred<VaultSnapshot>()
    let attempts = 0
    holi = installFakeHoli(async (op) => {
      if (op.path !== 'vaults.open') return undefined
      attempts += 1
      if (attempts === 1) throw new Error('locked')
      entered.resolve()
      return inMain.promise
    })
    const store = createStore()
    store.set(activeRemoteAtom, 'syv-ai/alpha')
    await expect(store.set(openVaultAtom, 'syv-ai/alpha')).rejects.toThrow('locked')

    const newer = store.set(openVaultAtom, 'syv-ai/beta')
    await entered.promise
    expect(store.get(vaultOpenFailureAtom)).toBeNull()

    inMain.reject(new Error('no clone'))
    await expect(newer).rejects.toThrow('no clone')
    expect(store.get(vaultOpenFailureAtom)?.message).toBe('locked')
  })
})
