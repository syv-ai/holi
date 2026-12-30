import { AsyncLocalStorage } from 'node:async_hooks'
import {
  pluginLabels,
  resolvePlugins,
  type ProviderOperation,
  type ProviderRequest,
  type ProviderServiceKind,
  type PluginResolution,
  type ResolvedVaultSettings,
  type VaultEvent,
  type VaultSnapshot,
} from '@holi/shared'
import type { BrowserWindow } from 'electron'
import type { AppDoor, AppDoorOpener } from '../capabilities/dispatch'
import type { AnsweredCommand } from '../bridge/answers'
import type { CapabilityRegistry } from '../capabilities/registry'
import type {
  AppCtx,
  AppFrameLeases,
  BridgeRoute,
  PrivateRouteHandler,
  PrivateRouteLease,
  Disposer,
  LiveVault,
  MainPlugin,
  SyncHoldOptions,
  Mention,
  Notice,
  PluginCtx,
  SafeStorageLike,
  QuitQuestion,
  UiReport,
} from '../plugin-api'
import type { ActiveVault } from '../vault/active-vault'
import type { ScanClaim } from '../vault/vault-store'
import type { Transform } from '../vault/hooks/runner'
import { pluginEvents, type PluginEventsDeps } from './events'
import { createAppFrameLeases } from './app-frame-leases'
import { ensureSeeded, withoutOwned } from '../vault/seed/seed'
import type { SeedContribution, SeedResult } from '../vault/seed/types'
import { readVaultSettings } from '../vault/settings'
import type { ActivityWrite } from '../activity/log'
import { captureRendererDocument } from '../mdx-document-lifetime'
import { createProviderServiceCatalog } from './provider-services'
import { createProviderAccounts } from './provider-accounts'
import { createProviderSyncCache } from './provider-sync'

/** @public */
export type OpenVault = LiveVault &
  Pick<ActiveVault, 'pause' | 'resume' | 'commitNow' | 'drainSync' | 'syncUnderHold'> & {
    repo: Pick<ActiveVault['repo'], 'head'>
  }

export interface PluginHostDeps {
  plugins: readonly MainPlugin[]
  registry: Pick<CapabilityRegistry, 'register'>
  userData: string
  credentials: SafeStorageLike
  coreSeeds: readonly SeedContribution[]
  release?: string
  active(): OpenVault | null
  rootFor(remote: string): Promise<string | null>
  events: PluginEventsDeps
  openAppDoor(opener: AppDoorOpener, remote: string): AppDoor
  appFrames?: AppFrameLeases
  route(path: string, route: BridgeRoute, remote: string): () => void
  privateRoute?(path: string, handler: PrivateRouteHandler, signal: AbortSignal): PrivateRouteLease
  binDir(remote: string): string | Promise<string>
  unaskedBinDir(remote: string): Promise<string>
  acceptOnce?(remote: string, command: AnsweredCommand): string
  githubToken(): string | null
  issueSubscriptionDisplayOwner?(input: {
    remote: string
    root: string
    path: string
    valid: () => boolean
  }): { token: string; dispose: () => void }
  frameOrigin(origin: string): () => void
  notify(notice: Notice): boolean
  navigate?(plugin: string, remote: string, name: string, payload: unknown): void
  focused(): boolean
  window?: () => BrowserWindow | null
  readSettings?: (root: string) => Promise<ResolvedVaultSettings>
  call?: (
    remote: string,
    name: string,
    params: unknown,
    beforeInvoke?: (target: { remote: string; root: string }) => Promise<void>,
    finalization?: (target: { remote: string; root: string }) => Promise<void>,
  ) => Promise<unknown>
  activity?: ActivityWrite
  background?: Omit<AppCtx, 'userData' | 'credentials' | 'vaults' | 'navigate'> & {
    registered(): Promise<LiveVault[]>
  }
}

export interface PluginHost {
  enabled(root: string): Promise<ReadonlySet<string>>
  serving(root: string, allowDrain?: boolean): Promise<ReadonlySet<string>>
  scanClaimsFor(root: string): Promise<ScanClaim[]>
  transformsFor(root: string): Promise<(Transform & { default: boolean })[]>
  seed(root: string): Promise<SeedResult>
  contributions(root: string): Promise<SeedContribution[]>
  reconcile(vault: OpenVault, why: 'open' | 'settings' | 'snapshot'): Promise<void>
  stop(remote: string): Promise<void>
  stopAll(): Promise<void>
  preventActivation(): void
  displayed(): string | null
  presentationLease(remote: string): () => boolean
  setDisplayed(remote: string | null): void
  onDisplayChange(cb: (remote: string | null) => void): () => void
  failures(remote: string): Record<string, string>
  report(remote: string, report: UiReport): void
  mentioned(remote: string, mentions: readonly Mention[]): void
  snapshot(remote: string, snapshot: VaultSnapshot): void
  editorSaved(remote: string, path: string, kind: 'added' | 'changed', version: string): void
  quitQuestions(): Promise<QuitQuestion[]>
  invalidate(remote?: string): void
  syncBackground(): Promise<void>
  stopBackground(): Promise<void>
}

interface Started {
  id: string
  dispose: Disposer
  lease: {
    pluginId: string
    phase: 'active' | 'draining' | 'closed'
    established: boolean
    superseded: boolean
    drainFailed: boolean
    events: ReturnType<typeof pluginEvents>
    cancel: () => void
  }
  establish(): void
  closeEvents(): void
  undos: Map<() => void, boolean>
  cancel: () => void
}

export function createPluginHost(deps: PluginHostDeps): PluginHost {
  const appFrames = deps.appFrames ?? createAppFrameLeases()
  const providerServices = createProviderServiceCatalog()
  const providerSync = createProviderSyncCache<unknown>(
    `${deps.userData}/provider-sync.enc`,
    deps.credentials,
  )
  const providerAccounts = createProviderAccounts(
    `${deps.userData}/provider-accounts.enc`,
    deps.credentials,
    (binding) => providerSync.invalidate(binding),
  )
  const infos = deps.plugins.map((p) => p.info)
  const readSettings = deps.readSettings ?? readVaultSettings
  const quitGuards = new Set<() => QuitQuestion | null | Promise<QuitQuestion | null>>()
  type VaultRun = {
    vault: OpenVault
    started: Started[]
    failed: Map<string, string>
    lastWant: string
    queue: Promise<void>
    parked: boolean
    closed: boolean
    generation: number
    configuration: number
    holds: {
      reasons: Map<() => void, { reason: string; turns: SyncHoldOptions['mergeTurns'] }>
    } | null
    stopping: Map<string, boolean>
    invalidated: Set<string>
    leases: Set<Started['lease']>
    stopPromise: Promise<void> | null
    teardownFailure: unknown
  }
  const runsByRemote = new Map<string, VaultRun>()
  const makeRun = (vault: OpenVault): VaultRun => ({
    vault,
    started: [],
    failed: new Map(),
    lastWant: '',
    queue: Promise.resolve(),
    parked: false,
    closed: false,
    generation: 0,
    configuration: 0,
    holds: null,
    stopping: new Map(),
    invalidated: new Set(),
    leases: new Set(),
    stopPromise: null,
    teardownFailure: null,
  })
  let displayed: string | null = null
  let displayEpoch = 0
  const displayListeners = new Set<(remote: string | null) => void>()
  const onDisplayChange = (cb: (remote: string | null) => void): (() => void) => {
    displayListeners.add(cb)
    return () => void displayListeners.delete(cb)
  }
  const reportListeners = new Set<{
    remote: string
    generation: number
    cb: (report: UiReport) => void
  }>()
  const heard = new Map<string, Set<(payload: unknown) => void>>()
  const mentionListeners = new Set<{
    remote: string
    generation: number
    cb: (mention: Mention) => void
  }>()
  const snapshotListeners = new Set<{
    remote: string
    generation: number
    cb: (s: VaultSnapshot) => void
  }>()
  const snapshots = new Map<string, { snapshot: VaultSnapshot; generation: number }>()
  type FinalizationOperation = {
    remote: string
    root: string
    state: VaultRun
    ownerLease: Started['lease']
    active: boolean
    allowCalls?: boolean
  }
  const finalizationOperations = new AsyncLocalStorage<FinalizationOperation>()
  const eventListeners = new Set<{
    remote: string
    generation: number
    live(): boolean
    cb: (e: VaultEvent) => void
  }>()
  const cache = new Map<string, ReadonlySet<string>>()
  const cacheVersions = new Map<string, number>()

  async function read(root: string): Promise<PluginResolution> {
    const version = cacheVersions.get(root) ?? 0
    cacheVersions.set(root, version)
    const resolution = resolvePlugins((await readSettings(root)).plugins, infos)
    if ((cacheVersions.get(root) ?? 0) === version) cache.set(root, resolution.running)
    return resolution
  }

  function forget(remote?: string): void {
    if (remote === undefined) {
      for (const root of cache.keys()) cacheVersions.set(root, (cacheVersions.get(root) ?? 0) + 1)
      cache.clear()
    } else {
      const state = runsByRemote.get(remote)
      if (state !== undefined) {
        cacheVersions.set(state.vault.root, (cacheVersions.get(state.vault.root) ?? 0) + 1)
        cache.delete(state.vault.root)
      }
    }
  }

  async function enabled(root: string): Promise<ReadonlySet<string>> {
    return cache.get(root) ?? (await read(root)).running
  }

  async function serving(root: string, allowDrain = true): Promise<ReadonlySet<string>> {
    const on = await enabled(root)
    const state = [...runsByRemote.values()].find((run) => run.vault.root === root)
    if (!allowDrain) {
      if (state === undefined) return on
      return new Set([...on].filter((id) => !state.invalidated.has(id)))
    }
    const going = [
      ...(state?.started.map((s) => s.id) ?? []),
      ...(state === undefined ? [] : [...state.stopping.keys()]),
    ].filter((id) => !on.has(id))
    return going.length === 0 ? on : new Set([...on, ...going])
  }

  const inBackground = new Map<string, { dispose: Disposer; retire(): void }>()
  let backgroundQueue: Promise<void> = Promise.resolve()
  let activationPrevented = false

  async function vaultsRunning(plugin: MainPlugin): Promise<LiveVault[]> {
    const all = (await deps.background?.registered()) ?? []
    const runs = await Promise.all(
      all.map(async (v) => {
        const running = await read(v.root).then(
          (r) => r.running.has(plugin.info.id),
          () => false,
        )
        return running ? [v] : []
      }),
    )
    return runs.flat()
  }

  async function syncBackgroundNow(): Promise<void> {
    const bg = deps.background
    if (activationPrevented || bg === undefined) return
    for (const plugin of deps.plugins) {
      const work = plugin.background
      if (work === undefined) continue
      const id = plugin.info.id
      const wanted = (await vaultsRunning(plugin)).length > 0
      if (activationPrevented) return
      const running = inBackground.get(id)
      if (!wanted && running !== undefined) {
        inBackground.delete(id)
        running.retire()
        await Promise.resolve()
          .then(running.dispose)
          .catch((err) => console.error(`[plugins] ${id} background stop failed:`, err))
      } else if (wanted && running === undefined) {
        let backgroundContext: { dispose: Disposer; retire(): void } | null = null
        let active = true
        const ctx: AppCtx = {
          userData: deps.userData,
          credentials: deps.credentials,
          vaults: () => vaultsRunning(plugin),
          scan: bg.scan,
          open: bg.open,
          navigate: (remote, name, payload) => {
            if (!active || activationPrevented) return
            if (backgroundContext !== null && inBackground.get(id) !== backgroundContext) return
            deps.navigate?.(id, remote, name, payload)
          },
          viewerLogin: bg.viewerLogin,
          notify: bg.notify,
        }
        try {
          const dispose = await work.start(ctx)
          backgroundContext = {
            dispose,
            retire: () => {
              active = false
            },
          }
          if (activationPrevented) {
            active = false
            await dispose()
          } else {
            inBackground.set(id, backgroundContext)
          }
        } catch (err) {
          active = false
          console.error(`[plugins] ${id} did not start in the background:`, err)
        }
      }
    }
  }

  function queuedBackground(job: () => Promise<void>): Promise<void> {
    const run = backgroundQueue.then(job, job)
    backgroundQueue = run.catch((err) => console.error('[plugins] background failed:', err))
    return run
  }

  const running = (enabled: ReadonlySet<string>): MainPlugin[] =>
    deps.plugins.filter((p) => enabled.has(p.info.id))

  function events(
    id: string,
    remote: string,
    root: string,
    isLive: () => boolean,
  ): ReturnType<typeof pluginEvents> {
    const runs = async (at: string): Promise<boolean> => {
      if (!isLive() || at !== remote) return false
      const registeredRoot = await deps.rootFor(at)
      return registeredRoot === root && (await serving(root)).has(id)
    }
    return pluginEvents(deps.events, id, runs, undefined, isLive)
  }

  async function seeding(root: string) {
    const { running: enabled, addingTo } = await read(root)
    const owned = deps.plugins.flatMap((p) =>
      (p.seed?.owns ?? []).map((prefix) => ({ id: p.info.id, prefix })),
    )
    const outside = (id: string, adding: readonly string[]) =>
      owned.filter((o) => o.id !== id && !adding.includes(o.id)).map((o) => o.prefix)
    const contributions = [
      ...deps.coreSeeds.map((c) => withoutOwned(c, outside(c.id, [...enabled]))),
      ...deps.plugins.flatMap((p) =>
        enabled.has(p.info.id) && p.seed !== undefined
          ? [withoutOwned(p.seed, outside(p.info.id, addingTo.get(p.info.id) ?? []))]
          : [],
      ),
    ]
    return {
      contributions,
      seedArgs: [contributions, [...enabled], deps.release] as [
        SeedContribution[],
        string[],
        string | undefined,
      ],
    }
  }

  function latchTeardownFailure(state: VaultRun, error: unknown): unknown {
    return (state.teardownFailure ??=
      error ?? new Error('plugin teardown failed', { cause: error }))
  }

  function startOrder(want: ReadonlySet<string>): MainPlugin[] {
    const byId = new Map(deps.plugins.map((p) => [p.info.id, p]))
    const ordered: MainPlugin[] = []
    const placed = new Set<string>()
    const place = (p: MainPlugin): void => {
      if (placed.has(p.info.id) || !want.has(p.info.id)) return
      placed.add(p.info.id)
      for (const id of p.info.requires ?? []) {
        const provider = byId.get(id)
        if (provider !== undefined) place(provider)
      }
      ordered.push(p)
    }
    deps.plugins.forEach(place)
    return ordered
  }

  async function start(
    plugin: MainPlugin,
    vault: OpenVault,
    state: VaultRun,
  ): Promise<Started | null> {
    const id = plugin.info.id
    state.invalidated.delete(id)
    const activation = state.generation
    let eventsLive = true
    const { remote, root } = vault
    const controller = new AbortController()
    const lease: Started['lease'] = {
      pluginId: id,
      phase: 'active',
      established: false,
      superseded: false,
      drainFailed: false,
      events: events(id, remote, root, () => lease.phase !== 'closed'),
      cancel: () => {
        if (controller.signal.aborted) return
        if (state.leases.has(lease)) state.invalidated.add(id)
        controller.abort()
        lease.events.cancelPending()
      },
    }
    state.leases.add(lease)
    let resolvedBinDir: string
    const eventBus = lease.events
    const valid = (): boolean =>
      lease.phase === 'active' && state.generation === activation && !controller.signal.aborted
    const draining = (): boolean => lease.phase === 'draining' && lease.established
    const access = async (kind: ProviderServiceKind, provider: string, account: string) => {
      if (!valid()) return null
      const scope = { remote, kind, provider, account }
      const lease = await providerAccounts.access(scope)
      if (!lease || !valid() || lease.signal.aborted) return null
      const signal = AbortSignal.any([controller.signal, lease.signal])
      return {
        scope: { ...scope, bindingId: lease.bindingId, lineage: lease.lineage },
        signal,
        live: () => valid() && !signal.aborted,
      }
    }
    const providerEnabled = async (provider: string) => {
      const running = resolvePlugins((await readSettings(root)).plugins, infos).running
      return valid() && running.has(id) && running.has(provider)
    }
    const isProviderConnected = async (
      kind: ProviderServiceKind,
      provider: string,
      account: string,
    ) => Boolean(await access(kind, provider, account)) && (await providerEnabled(provider))
    const finalizing = (): boolean => {
      const operation = finalizationOperations.getStore()
      return (
        operation !== undefined &&
        operation.active &&
        operation.remote === remote &&
        operation.root === root &&
        operation.state === state &&
        (operation.ownerLease.phase === 'active' || operation.ownerLease.phase === 'draining') &&
        state.leases.has(operation.ownerLease) &&
        state.parked &&
        runsByRemote.get(remote) === state &&
        lease.established &&
        (lease.phase === 'active' || (operation.ownerLease === lease && lease.phase === 'draining'))
      )
    }
    const notifyServicesChanged = (at = remote) =>
      deps.events.send('plugin:communications', {
        remote: at,
        name: 'services-changed',
        payload: null,
      })
    const changeGrant = async (account: string, change: () => Promise<void>) => {
      const affected = await Promise.all(
        [...runsByRemote.keys()].map(async (at) =>
          (await providerAccounts.bindings(at, id)).some((binding) => binding.account === account)
            ? at
            : null,
        ),
      )
      await change()
      for (const at of affected) if (at !== null && runsByRemote.has(at)) notifyServicesChanged(at)
    }
    const undos = new Map<() => void, boolean>()
    const keep = (undo: () => void, retainOnFailure = false): (() => void) => {
      const once = (): void => {
        if (!undos.delete(once)) return
        undo()
      }
      undos.set(once, retainOnFailure)
      return once
    }
    const holdSync = (reason: string, options?: SyncHoldOptions): (() => void) => {
      const mine = (state.holds ??= { reasons: new Map() })
      const release = keep(() => {
        if (!mine.reasons.delete(release)) return
        if (state.holds !== mine || runsByRemote.get(remote) !== state) return
        const still = [...mine.reasons.values()].at(-1)
        if (still === undefined) vault.resume()
        else if (mine.reasons.size === 1 && still.turns) vault.pause(still.reason, still.turns)
        else vault.pause(still.reason)
      }, options?.retainOnFailure)
      const turns = options?.mergeTurns
      mine.reasons.set(release, { reason, turns })
      if (mine.reasons.size === 1 && turns) vault.pause(reason, turns)
      else vault.pause(reason)
      return release
    }
    const displayOwners = new Set<() => void>()
    keep(() => {
      for (const dispose of displayOwners) dispose()
    })
    const ctx: PluginCtx = {
      activationSignal: controller.signal,
      invalidateActivation: lease.cancel,
      reportDrainFailure: (failure) => {
        lease.drainFailed = true
        latchTeardownFailure(state, failure)
        lease.cancel()
      },
      remote,
      root,
      userData: deps.userData,
      credentials: deps.credentials,
      displayed: () => displayed,
      presentationLease: () => {
        const epoch = displayEpoch
        return () => valid() && displayed === remote && displayEpoch === epoch
      },
      issueSubscriptionDisplayOwner: ({ path, valid: ownerValid }) => {
        if (!valid()) throw new Error(`${remote} plugin activation was cancelled`)
        const win = ctx.window()
        if (win === null) throw new Error('no Holi window for the displayed vault')
        if (!deps.issueSubscriptionDisplayOwner)
          throw new Error('subscription display ownership is unavailable')
        const presentation = ctx.presentationLease()
        const documentCurrent = captureRendererDocument(win.webContents)
        const owner = deps.issueSubscriptionDisplayOwner({
          remote,
          root,
          path,
          valid: () =>
            valid() &&
            presentation() &&
            ctx.window() === win &&
            !win.isDestroyed() &&
            documentCurrent() &&
            ownerValid(),
        })
        const dispose = (): void => {
          displayOwners.delete(dispose)
          owner.dispose()
        }
        if (displayOwners.size >= 512) displayOwners.values().next().value!()
        displayOwners.add(dispose)
        return { token: owner.token, dispose }
      },
      onDisplayChange: (cb) => {
        if (!valid()) throw new Error(`${remote} plugin activation was cancelled`)
        return keep(onDisplayChange(cb))
      },
      active: () => vault,
      register: (namespaces, table) => {
        if (!valid()) throw new Error(`${remote} plugin activation was cancelled`)
        return keep(
          deps.registry.register(namespaces, table, id, remote, {
            active: valid,
            draining,
            finalizing,
          }),
        )
      },
      registerProviderAccount: async (account, secret, metadata) => {
        if (!valid()) throw new Error(`${remote} plugin activation was cancelled`)
        await changeGrant(account, () =>
          providerAccounts.register(id, account, secret, valid, metadata),
        )
        if (!valid()) throw new Error(`${remote} plugin activation was cancelled`)
      },
      reconnectProviderAccount: async (account, secret, expectedBindingIds) => {
        if (!valid()) throw new Error(`${remote} plugin activation was cancelled`)
        await changeGrant(account, () =>
          providerAccounts.reconnect(id, account, secret, valid, expectedBindingIds),
        )
        if (!valid()) throw new Error(`${remote} plugin activation was cancelled`)
      },
      revokeProviderAccount: async (account, revision, metadata) => {
        if (!valid()) throw new Error(`${remote} plugin activation was cancelled`)
        await changeGrant(account, () =>
          providerAccounts.revoke(id, account, revision, valid, metadata),
        )
      },
      providerAccountMetadata: async (account) => {
        if (!valid()) return null
        return providerAccounts.metadata(id, account)
      },
      providerAccounts: async () => {
        if (!valid()) return []
        const result = await providerAccounts.list(id)
        return valid() ? result : []
      },
      providerAccountBindings: async (account) => {
        if (!valid()) return []
        const result = await providerAccounts.accountBindings(id, account)
        return valid() ? result : []
      },
      communicationsSelections: async () => {
        if (id !== 'communications' || !valid()) return {}
        return providerAccounts.selections(remote)
      },
      providerAvailability: async (kind, provider, account, bindingId) => {
        if ((id !== 'communications' && id !== provider) || !valid())
          return { code: 'unsupported', message: 'Provider unavailable' }
        if (!(await providerEnabled(provider)))
          return { code: 'disabled', message: 'Provider is disabled' }
        const binding = await providerAccounts.binding({ remote, kind, provider, account })
        if (!binding) return { code: 'revoked', message: 'Provider account is not connected' }
        if (bindingId && binding.bindingId !== bindingId)
          return { code: 'stale', message: 'Provider selection changed' }
        if (!(await providerAccounts.secret({ remote, kind, provider, account })))
          return { code: 'revoked', message: 'Provider access was revoked' }
        const services = await providerServices.list(remote, kind, isProviderConnected, valid)
        if (!valid()) return { code: 'offline', message: 'Provider unavailable' }
        if (
          !services.some((service) => service.provider === provider && service.account === account)
        )
          return { code: 'unsupported', message: 'Provider service is unavailable' }
        return null
      },
      assertProviderExecution: async (kind, account, bindingId) => {
        if (!valid()) throw new Error('plugin activation was cancelled')
        const availability = await ctx.providerAvailability(kind, id, account, bindingId)
        if (availability !== null || !valid())
          throw new Error(availability?.message ?? 'Provider execution is no longer available')
      },
      selectCommunication: async (kind, selection) => {
        if (id !== 'communications' || !valid())
          throw new Error('communications access unavailable')
        if (selection) {
          const available =
            kind === 'mail'
              ? await providerServices.list(remote, 'mail', isProviderConnected, valid)
              : kind === 'calendar'
                ? await providerServices.list(remote, 'calendar', isProviderConnected, valid)
                : await providerServices.list(remote, 'contacts', isProviderConnected, valid)
          if (
            !valid() ||
            !available.some(
              (service) =>
                service.provider === selection.provider && service.account === selection.account,
            )
          )
            throw new Error('provider service unavailable')
          const binding = await providerAccounts.binding({
            remote,
            kind,
            provider: selection.provider,
            account: selection.account,
          })
          if (!binding || (selection.bindingId && binding.bindingId !== selection.bindingId))
            throw new Error('provider binding unavailable')
          return providerAccounts.select(
            remote,
            kind,
            { ...selection, bindingId: binding.bindingId },
            valid,
          )
        }
        return providerAccounts.select(remote, kind, null, valid)
      },
      providerBindings: async () => {
        if (!valid()) return []
        const result = await providerAccounts.bindings(remote, id)
        return valid() ? result : []
      },
      providerAccountSecret: async (kind, account) => {
        if (!valid()) return null
        const secret = await providerAccounts.secret({ remote, kind, provider: id, account })
        return valid() ? secret : null
      },
      replaceProviderAccountGroup: async (observedBindingIds, replacement, signal) => {
        if (!valid()) throw new Error(`${remote} plugin activation was cancelled`)
        const active = () => valid() && !signal?.aborted
        await providerAccounts.replaceGroup(remote, id, observedBindingIds, replacement, active)
        if (valid()) notifyServicesChanged()
      },
      bindProviderAccount: async (kind, account, resources = {}) => {
        if (!valid()) throw new Error(`${remote} plugin activation was cancelled`)
        await providerAccounts.bind({ remote, kind, provider: id, account, resources }, valid)
        if (valid()) notifyServicesChanged()
      },
      unlinkProviderAccount: async (kind, account, expectedBindingId) => {
        await providerAccounts.unlink(
          { remote, kind, provider: id, account },
          valid,
          expectedBindingId,
        )
        if (valid()) notifyServicesChanged()
      },
      removeProviderAccount: async (account, expectedBindingIds) => {
        await changeGrant(account, () =>
          providerAccounts.remove(id, account, valid, expectedBindingIds),
        )
      },
      providerSyncRead: async (kind, account) => {
        const lease = await access(kind, id, account)
        return lease ? providerSync.read(lease.scope, lease.live) : null
      },
      refreshProviderSync: async ({ kind, account, bindingId }, adapter, selection) => {
        const lease = await access(kind, id, account)
        if (!lease || lease.scope.bindingId !== bindingId || selection?.aborted) return null
        return providerSync.refresh(
          lease.scope,
          adapter,
          lease.live,
          selection ? AbortSignal.any([selection, lease.signal]) : lease.signal,
        )
      },
      providerSyncPending: async (kind, account, bindingId) => {
        const lease = await access(kind, id, account)
        if (bindingId !== undefined && lease?.scope.bindingId !== bindingId)
          throw new Error('Provider binding unavailable')
        return lease ? providerSync.pending(lease.scope, lease.live) : []
      },
      setProviderSyncPending: async (kind, account, items, bindingId) => {
        const copy = structuredClone(items)
        const lease = await access(kind, id, account)
        if (!lease || (bindingId !== undefined && lease.scope.bindingId !== bindingId))
          throw new Error('Provider binding unavailable')
        await providerSync.setPending(lease.scope, copy, lease.live)
      },
      registerMailProvider: (service) => {
        if (!valid()) throw new Error(`${remote} plugin activation was cancelled`)
        const unregister = providerServices.register(
          remote,
          id,
          'mail',
          { ...service, label: service.label ?? infos.find((info) => info.id === id)?.label },
          valid,
          controller.signal,
        )
        notifyServicesChanged()
        return keep(() => {
          unregister()
          notifyServicesChanged()
        })
      },
      registerCalendarProvider: (service) => {
        if (!valid()) throw new Error(`${remote} plugin activation was cancelled`)
        const unregister = providerServices.register(
          remote,
          id,
          'calendar',
          { ...service, label: service.label ?? infos.find((info) => info.id === id)?.label },
          valid,
          controller.signal,
        )
        notifyServicesChanged()
        return keep(() => {
          unregister()
          notifyServicesChanged()
        })
      },
      registerContactProvider: (service) => {
        if (!valid()) throw new Error(`${remote} plugin activation was cancelled`)
        const unregister = providerServices.register(
          remote,
          id,
          'contacts',
          { ...service, label: service.label ?? infos.find((info) => info.id === id)?.label },
          valid,
          controller.signal,
        )
        notifyServicesChanged()
        return keep(() => {
          unregister()
          notifyServicesChanged()
        })
      },
      mailProviders: (includeBindingId = false) =>
        providerServices.list(
          remote,
          'mail',
          isProviderConnected,
          valid,
          includeBindingId
            ? async (provider, account) =>
                (await access('mail', provider, account))?.scope.bindingId ?? null
            : undefined,
        ),
      calendarProviders: (includeBindingId = false) =>
        providerServices.list(
          remote,
          'calendar',
          isProviderConnected,
          valid,
          includeBindingId
            ? async (provider, account) =>
                (await access('calendar', provider, account))?.scope.bindingId ?? null
            : undefined,
        ),
      contactProviders: (includeBindingId = false) =>
        providerServices.list(
          remote,
          'contacts',
          isProviderConnected,
          valid,
          includeBindingId
            ? async (provider, account) =>
                (await access('contacts', provider, account))?.scope.bindingId ?? null
            : undefined,
        ),
      executeProvider: <K extends ProviderServiceKind, O extends ProviderOperation<K>>(
        kind: K,
        provider: string,
        accountId: string,
        operation: O,
        request: ProviderRequest<K, O>,
        selection?: AbortSignal,
        bindingId?: string,
      ) =>
        providerServices.execute(
          remote,
          kind,
          provider,
          accountId,
          operation,
          request,
          valid,
          async () => {
            const lease = await access(kind, provider, accountId)
            if (bindingId && lease?.scope.bindingId !== bindingId) return null
            if (!lease || !(await providerEnabled(provider))) return null
            return {
              signal: selection ? AbortSignal.any([lease.signal, selection]) : lease.signal,
              bindingId: lease.scope.bindingId,
            }
          },
          bindingId,
        ),
      emit: (at, name, payload, guard) => {
        if (valid() || draining()) eventBus.emit(at, name, payload, guard)
      },
      on: (name, handler, deliveryGuard) => {
        if (!valid()) throw new Error(`${remote} plugin activation was cancelled`)
        return keep(
          eventBus.on(
            name,
            (at, payload) => {
              if (valid() && eventsLive) handler(at, payload)
            },
            deliveryGuard,
          ),
        )
      },
      openAppDoor: (opener) => {
        if (!valid()) throw new Error(`${remote} plugin activation was cancelled`)
        const door = deps.openAppDoor(opener, remote)
        keep(() => door.close())
        return door
      },
      issueAppFrameLease: (bundle) => {
        if (!valid()) throw new Error(`${remote} plugin activation was cancelled`)
        const win = ctx.window()
        if (win === null) throw new Error('no Holi window for the displayed vault')
        const presentation = ctx.presentationLease()
        const lease = appFrames.issue({
          remote,
          root,
          bundle,
          activation,
          window: win,
          current: () => valid() && presentation() && ctx.window() === win,
        })
        keep(() => appFrames.revoke(lease))
        return lease
      },
      releaseAppFrameLease: (token, bundle) => {
        if (!valid()) return false
        return appFrames.release(token, remote, bundle)
      },
      validateAppFrameLease: ({ token, nonce, window: frameWindow, bundle }) =>
        appFrames.validate({ token, nonce, window: frameWindow, remote, bundle }),
      guardQuit: (check) => {
        if (!valid()) throw new Error(`${remote} plugin activation was cancelled`)
        const guarded = async () => {
          if (!valid()) return null
          const question = await check()
          return valid() ? question : null
        }
        quitGuards.add(guarded)
        return keep(() => void quitGuards.delete(guarded))
      },
      route: (path, route) => {
        if (!valid()) throw new Error(`${remote} plugin activation was cancelled`)
        return keep(deps.route(path, route, remote))
      },
      privateRoute: (path, handler) => {
        if (!valid()) throw new Error(`${remote} plugin activation was cancelled`)
        if (deps.privateRoute === undefined)
          throw new Error('private bridge routes are unavailable')
        const lease = deps.privateRoute(path, handler, controller.signal)
        keep(lease.dispose)
        return lease
      },
      binDir: () => resolvedBinDir,
      unaskedBinDir: () => deps.unaskedBinDir(remote),
      acceptOnce: (command) => {
        if (!valid()) throw new Error(`${remote} plugin activation was cancelled`)
        if (deps.acceptOnce === undefined) throw new Error('answers cannot be recorded')
        return deps.acceptOnce(remote, command)
      },
      toolGates: () =>
        deps.plugins.flatMap((p) =>
          state.started.some((s) => s.id === p.info.id) ? (p.toolGates ?? []) : [],
        ),
      githubToken: deps.githubToken,
      frameOrigin: (origin) => {
        if (!valid()) throw new Error(`${remote} plugin activation was cancelled`)
        return keep(deps.frameOrigin(origin))
      },
      pauseSync: (reason, options) => {
        if (!valid()) throw new Error(`${remote} plugin context is no longer active`)
        return holdSync(reason, options)
      },
      pauseSyncAndDrain: async (reason, options) => {
        if (!valid()) throw new Error(`${remote} plugin context is no longer active`)
        const release = holdSync(reason)
        try {
          await vault.drainSync()
          if (!valid()) throw new Error(`${remote} plugin activation was cancelled`)
          if (options?.retainOnFailure) undos.set(release, true)
          return release
        } catch (error) {
          release()
          throw error
        }
      },
      syncUnderHold: async (hold, signal) => {
        const alone = (): boolean => {
          const reasons = state.holds?.reasons
          return valid() && !signal.aborted && reasons?.size === 1 && reasons.has(hold)
        }
        return alone() ? vault.syncUnderHold(alone, signal) : null
      },
      commitNow: async (source) => {
        if (!valid() && !draining() && !finalizing())
          throw new Error(`${remote} plugin context is no longer active`)
        return vault.commitNow(source)
      },
      head: async () => {
        if (!valid() && !draining() && !finalizing())
          throw new Error(`${remote} plugin context is no longer active`)
        return vault.repo.head()
      },
      captureFinalization: () => {
        if (!valid()) throw new Error(`${remote} plugin activation was cancelled`)
        const operation: FinalizationOperation = {
          remote,
          root,
          state,
          ownerLease: lease,
          active: false,
          allowCalls: false,
        }
        return async <T>(work: () => Promise<T>): Promise<T> => {
          if (
            operation.ownerLease.phase === 'closed' ||
            !state.leases.has(operation.ownerLease) ||
            runsByRemote.get(remote) !== state ||
            (!valid() && !operation.ownerLease.established)
          )
            throw new Error(`${remote} plugin context is no longer active`)
          operation.active = true
          try {
            return await finalizationOperations.run(operation, work)
          } finally {
            operation.active = false
          }
        }
      },
      onReport: (cb) => {
        if (!valid()) throw new Error(`${remote} plugin activation was cancelled`)
        const entry = {
          remote,
          generation: activation,
          cb: (report: UiReport) => {
            if (valid()) cb(report)
          },
        }
        reportListeners.add(entry)
        return keep(() => void reportListeners.delete(entry))
      },
      call: async (name, params) => {
        if (deps.call === undefined) throw new Error(`no capability calls here: ${name}`)
        const inherited = finalizationOperations.getStore()
        const inFinalization = finalizing() && inherited?.allowCalls !== false
        const admittedDuringDrain = draining() || inFinalization
        if ((!valid() && !admittedDuringDrain) || !eventsLive)
          throw new Error(`${remote} plugin context is no longer active`)
        const operation =
          inherited !== undefined && inFinalization
            ? inherited
            : draining() && state.parked
              ? { remote, root, state, ownerLease: lease, active: true }
              : null
        const invoke = () =>
          deps.call!(remote, name, params, validate, admittedDuringDrain ? validate : undefined)
        const validate = async (target: { remote: string; root: string }): Promise<void> => {
          if (
            !eventsLive ||
            target.remote !== remote ||
            target.root !== root ||
            (operation !== null
              ? !operation.active ||
                operation.remote !== remote ||
                operation.root !== root ||
                operation.state !== state ||
                (operation.ownerLease.phase !== 'draining' &&
                  !(operation.ownerLease.phase === 'active' && state.parked)) ||
                !state.leases.has(operation.ownerLease) ||
                !state.parked ||
                runsByRemote.get(remote) !== state ||
                !(draining() || finalizing())
              : admittedDuringDrain
                ? !draining()
                : !valid())
          )
            throw new Error(`${remote} plugin context is no longer active`)
        }
        if (operation === null) return invoke()
        try {
          return await finalizationOperations.run(operation, invoke)
        } finally {
          if (operation !== inherited) operation.active = false
        }
      },
      log: (level, message, detail) => {
        if (!valid() && !draining()) return
        deps.activity?.({
          channel: id === 'agent' ? 'agent' : 'plugins',
          level,
          message: id === 'agent' ? message : `${plugin.info.label}: ${message}`,
          remote,
          plugin: id,
          ...(detail === undefined ? {} : { detail }),
        })
      },
      publish: (name, payload) => {
        if ((!valid() && !draining()) || !eventsLive || runsByRemote.get(remote) !== state) return
        for (const handler of heard.get(`${remote}/${id}/${name}`) ?? []) {
          try {
            handler(payload)
          } catch (err) {
            console.error(`[plugins] ${id} ${name}:`, err)
          }
        }
      },
      hear: (from, name, handler) => {
        if (!valid()) throw new Error(`${remote} plugin activation was cancelled`)
        if (!(plugin.info.requires ?? []).includes(from)) {
          throw new Error(`${id} hears ${from}, which it does not require`)
        }
        const key = `${remote}/${from}/${name}`
        const set = heard.get(key) ?? new Set()
        heard.set(key, set)
        const guarded = (payload: unknown): void => {
          if (valid() || (state.parked && lease.phase === 'active' && lease.established))
            handler(payload)
        }
        set.add(guarded)
        return keep(() => void set.delete(guarded))
      },
      onMention: (cb) => {
        if (!valid()) throw new Error(`${remote} plugin activation was cancelled`)
        const entry = {
          remote,
          generation: activation,
          cb: (mention: Mention) => {
            if (valid()) cb(mention)
          },
        }
        mentionListeners.add(entry)
        return keep(() => void mentionListeners.delete(entry))
      },
      notify: (notice) => {
        if (!valid() && !draining()) return false
        const click = notice.onClick
        const guard = notice.navigate?.guard
        const target =
          notice.navigate === undefined
            ? null
            : Object.freeze({
                plugin: id,
                remote,
                name: notice.navigate.name,
                payload: structuredClone(notice.navigate.payload),
              })
        return deps.notify({
          title: notice.title,
          body: notice.body,
          ...(notice.replaceKey === undefined ? {} : { replaceKey: notice.replaceKey }),
          ...(notice.onRetire === undefined ? {} : { onRetire: notice.onRetire }),
          onClick: () => {
            if (guard === undefined) {
              if (target !== null)
                deps.navigate?.(target.plugin, target.remote, target.name, target.payload)
              click?.()
              return
            }
            void (async () => {
              if ((!valid() && !draining()) || !(await guard()) || (!valid() && !draining())) return
              if (target !== null)
                deps.navigate?.(target.plugin, target.remote, target.name, target.payload)
              click?.()
            })().catch(() => {})
          },
        })
      },
      navigate: (at, name, payload) => {
        if (valid() || draining()) deps.navigate?.(id, at, name, payload)
      },
      focused: deps.focused,
      window: () => (valid() && displayed === remote ? deps.window?.() : null) ?? null,
      onSnapshot: (cb) => {
        if (!valid()) throw new Error(`${remote} plugin activation was cancelled`)
        const entry = {
          remote,
          generation: activation,
          cb: (snapshot: VaultSnapshot) => {
            if (valid()) cb(snapshot)
          },
        }
        snapshotListeners.add(entry)
        const held = snapshots.get(remote) ?? null
        if (held !== null && held.generation === state.generation) {
          queueMicrotask(() => {
            if (snapshotListeners.has(entry) && valid() && runsByRemote.get(remote) === state)
              tell(entry.cb, held.snapshot, 'snapshot')
          })
        }
        return keep(() => void snapshotListeners.delete(entry))
      },
      events: {
        emit: (event) => {
          const admittedDuringDrain = draining()
          if (!valid() && !admittedDuringDrain) return
          const scheduledGeneration = state.generation
          queueMicrotask(() => {
            if (
              runsByRemote.get(remote) !== state ||
              state.generation !== scheduledGeneration ||
              (admittedDuringDrain ? !draining() : !valid())
            )
              return
            for (const l of [...eventListeners]) {
              if (l.remote === remote && l.generation === activation && l.live())
                tell(l.cb, event, 'event')
            }
          })
        },
        on: (cb) => {
          if (!valid()) throw new Error(`${remote} plugin activation was cancelled`)
          const entry = {
            remote,
            generation: activation,
            live: () => lease.phase === 'active',
            cb,
          }
          eventListeners.add(entry)
          return keep(() => void eventListeners.delete(entry))
        },
      },
    }
    if (plugin.activate === undefined)
      return {
        id,
        dispose: () => {},
        lease,
        establish: () => {
          lease.established = true
        },
        closeEvents: () => {
          eventsLive = false
        },
        undos,
        cancel: lease.cancel,
      }
    try {
      resolvedBinDir = await deps.binDir(remote)
      if (!valid() || lease.superseded || state.closed)
        throw new Error(`${remote} plugin activation was cancelled`)
      const dispose = await plugin.activate(ctx)
      return {
        id,
        dispose,
        lease,
        establish: () => {
          lease.established = true
        },
        closeEvents: () => {
          eventsLive = false
        },
        undos,
        cancel: lease.cancel,
      }
    } catch (err) {
      const cancelled = lease.superseded || state.closed || state.generation !== activation
      lease.cancel()
      lease.phase = 'closed'
      state.leases.delete(lease)
      eventsLive = false
      if (!cancelled) {
        console.error(`[plugins] ${id} did not start:`, err)
        state.failed.set(id, err instanceof Error ? err.message : String(err))
        deps.activity?.({
          channel: 'plugins',
          level: 'error',
          message: `${plugin.info.label} did not start`,
          detail: err instanceof Error ? err.message : String(err),
          remote,
          plugin: id,
        })
      }
      const cleanupFailures = undoAll(id, undos, true)
      if (cleanupFailures.length > 0)
        throw latchTeardownFailure(
          state,
          new AggregateError([err, ...cleanupFailures], `plugin ${id} activation cleanup failed`),
        )
      if (undos.size > 0) throw latchTeardownFailure(state, err)
      if (state.teardownFailure !== null) throw state.teardownFailure
      return null
    }
  }

  function tell<T>(cb: (value: T) => void, value: T, what: string): void {
    try {
      cb(value)
    } catch (err) {
      console.error(`[plugins] ${what} listener failed:`, err)
    }
  }

  function undoAll(
    id: string,
    undos: ReadonlyMap<() => void, boolean>,
    ownerFailed: boolean,
  ): unknown[] {
    const failures: unknown[] = []
    for (const [undo, retainOnFailure] of [...undos].reverse()) {
      if (ownerFailed && retainOnFailure) continue
      try {
        undo()
      } catch (err) {
        failures.push(err)
        console.error(`[plugins] ${id} undo failed:`, err)
      }
    }
    return failures
  }

  async function stopOne(s: Started, state: VaultRun): Promise<void> {
    state.stopping.set(s.id, true)
    s.lease.cancel()
    s.lease.phase = 'draining'
    const failures: unknown[] = []
    let disposerFailed = false
    try {
      try {
        await Promise.resolve().then(s.dispose)
      } catch (err) {
        disposerFailed = true
        failures.push(err)
        console.error(`[plugins] ${s.id} stop failed:`, err)
      }
      try {
        await s.lease.events.drain()
      } catch (err) {
        failures.push(err)
      }
    } finally {
      s.lease.phase = 'closed'
      s.lease.events.cancelPending()
      s.closeEvents()
      failures.push(...undoAll(s.id, s.undos, disposerFailed || s.lease.drainFailed))
      state.leases.delete(s.lease)
      state.stopping.delete(s.id)
    }
    if (s.lease.drainFailed) throw state.teardownFailure
    if (failures.length > 0) throw new AggregateError(failures, `plugin ${s.id} teardown failed`)
    state.invalidated.delete(s.id)
  }

  async function stopDuringReconcile(s: Started, state: VaultRun): Promise<void> {
    try {
      await stopOne(s, state)
    } catch (error) {
      throw latchTeardownFailure(state, error)
    }
  }

  async function stopNow(remote: string, state: VaultRun): Promise<void> {
    if (state.teardownFailure !== null) throw state.teardownFailure
    state.parked = true
    state.failed.clear()
    state.lastWant = ''
    const failures: unknown[] = []
    for (const s of [...state.started].reverse()) {
      state.started = state.started.filter((x) => x !== s)
      try {
        await stopOne(s, state)
      } catch (err) {
        failures.push(err)
        break
      }
    }
    for (const entry of reportListeners) if (entry.remote === remote) reportListeners.delete(entry)
    for (const entry of mentionListeners)
      if (entry.remote === remote) mentionListeners.delete(entry)
    for (const entry of snapshotListeners)
      if (entry.remote === remote) snapshotListeners.delete(entry)
    for (const entry of eventListeners) if (entry.remote === remote) eventListeners.delete(entry)
    for (const key of heard.keys()) if (key.startsWith(`${remote}/`)) heard.delete(key)
    snapshots.delete(remote)
    if (state.teardownFailure !== null) throw state.teardownFailure
    if (failures.length > 0)
      throw new AggregateError(failures, `plugins in ${remote} failed to stop`)
    state.holds = null
  }

  async function reconcileNow(
    vault: OpenVault,
    why: 'open' | 'settings' | 'snapshot',
    scheduledGeneration: number,
    configuration: number,
  ): Promise<void> {
    if (activationPrevented) return
    const { remote, root } = vault
    let state = runsByRemote.get(remote)
    if (state === undefined) {
      state = makeRun(vault)
      runsByRemote.set(remote, state)
    }
    if (state.generation !== scheduledGeneration || state.configuration !== configuration) return
    if (state.teardownFailure !== null) throw state.teardownFailure
    state.vault = vault
    if (why === 'open') {
      state.closed = false
      state.parked = false
    } else if (state.closed) return
    const activation = state.generation
    const want = (await read(root)).running
    if (
      activationPrevented ||
      runsByRemote.get(remote) !== state ||
      state.generation !== activation ||
      state.configuration !== configuration ||
      state.closed
    )
      return
    const wantKey = [...want].sort().join(' ')
    if (why !== 'snapshot' || wantKey !== state.lastWant) {
      state.failed.clear()
      void queuedBackground(syncBackgroundNow)
    }
    state.lastWant = wantKey
    for (const s of [...state.started].reverse()) {
      if (want.has(s.id) && !state.invalidated.has(s.id)) continue
      state.started = state.started.filter((x) => x !== s)
      await stopDuringReconcile(s, state)
    }
    if (state.closed || state.configuration !== configuration || state.generation !== activation)
      return
    state.parked = false
    const isStarted = (id: string): boolean => state.started.some((s) => s.id === id)
    const joining = startOrder(want).filter(
      (p) => !isStarted(p.info.id) && !state.failed.has(p.info.id),
    )
    if (joining.length === 0) return
    if (why !== 'open') {
      await ensureSeeded(root, ...(await seeding(root)).seedArgs).catch((err) =>
        console.error('[plugins] seed failed:', err),
      )
    }
    for (const plugin of joining) {
      if (
        activationPrevented ||
        runsByRemote.get(remote) !== state ||
        state.generation !== activation ||
        state.configuration !== configuration ||
        state.closed ||
        state.parked
      )
        return
      const id = plugin.info.id
      const down = (plugin.info.requires ?? []).filter((r) => !isStarted(r))
      if (down.length > 0) {
        state.failed.set(id, `${pluginLabels(down, infos)} did not start.`)
        continue
      }
      const s = await start(plugin, vault, state)
      if (
        runsByRemote.get(remote) !== state ||
        state.generation !== activation ||
        state.configuration !== configuration ||
        state.closed ||
        state.parked ||
        (s !== null && state.invalidated.has(id))
      ) {
        if (s !== null) await stopDuringReconcile(s, state)
        if (
          state.stopPromise === null &&
          state.teardownFailure === null &&
          state.invalidated.size === 0
        )
          state.parked = false
        return
      }
      if (s !== null) {
        state.started.push(s)
        s.establish()
      }
    }
  }

  function queued(state: VaultRun, job: () => Promise<void>): Promise<void> {
    const run = state.queue.then(job, job)
    state.queue = run.catch((err) =>
      console.error(`[plugins] ${state.vault.remote} reconcile failed:`, err),
    )
    return run
  }

  function revoke(remote: string, state: VaultRun): void {
    if (!state.closed) {
      appFrames.revokeActivation(remote, state.generation)
      state.generation += 1
      state.closed = true
      cacheVersions.set(state.vault.root, (cacheVersions.get(state.vault.root) ?? 0) + 1)
      cache.delete(state.vault.root)
    }
    state.parked = true
    for (const lease of state.leases) lease.cancel()
  }

  return {
    enabled,
    serving,

    transformsFor: async (root) =>
      running(await enabled(root)).flatMap((p) =>
        (p.transforms ?? []).map((t) => ({
          ...t,
          default: (p.info.transforms ?? []).find((x) => x.name === t.name)?.default ?? false,
        })),
      ),

    scanClaimsFor: async (root) =>
      running(await enabled(root)).flatMap((p) =>
        (p.claims ?? []).map((claim) => ({ ...claim, plugin: p.info.id })),
      ),

    contributions: async (root) => (await seeding(root)).contributions,

    async seed(root) {
      return ensureSeeded(root, ...(await seeding(root)).seedArgs)
    },

    reconcile: async (vault, why) => {
      if (activationPrevented) return
      const state = runsByRemote.get(vault.remote) ?? makeRun(vault)
      runsByRemote.set(vault.remote, state)
      if (why !== 'open' && state.closed) return
      if (state.teardownFailure !== null) throw state.teardownFailure
      state.vault = vault
      const scheduledGeneration = state.generation
      const configuration = ++state.configuration
      forget(vault.remote)
      for (const lease of state.leases) {
        if (!lease.established) {
          lease.superseded = true
          lease.cancel()
        }
      }
      if (why === 'settings' || why === 'snapshot') {
        const configured = (await read(vault.root)).running
        if (
          runsByRemote.get(vault.remote) !== state ||
          state.generation !== scheduledGeneration ||
          state.configuration !== configuration ||
          state.closed
        )
          return
        const unavailable = new Set(
          [...state.leases]
            .filter((lease) => !configured.has(lease.pluginId))
            .map((lease) => lease.pluginId),
        )
        if (unavailable.size > 0) state.parked = true
        for (const lease of state.leases) {
          if (unavailable.has(lease.pluginId)) {
            lease.superseded = true
            lease.cancel()
          }
        }
      }
      return queued(state, () => reconcileNow(vault, why, scheduledGeneration, configuration))
    },

    async stop(remote) {
      const state = runsByRemote.get(remote)
      if (state === undefined) return
      revoke(remote, state)
      if (state.teardownFailure !== null) throw state.teardownFailure
      if (state.stopPromise !== null) return state.stopPromise
      const stopping = queued(state, () => stopNow(remote, state)).catch((err) => {
        throw latchTeardownFailure(state, err)
      })
      state.stopPromise = stopping
      try {
        await stopping
        forget(remote)
      } finally {
        if (state.teardownFailure === null) state.stopPromise = null
      }
    },

    async stopAll() {
      const entries = [...runsByRemote.entries()]
      for (const [remote, state] of entries) {
        revoke(remote, state)
      }
      const results = await Promise.allSettled(
        entries.map(async ([remote, state]) => {
          if (state.teardownFailure !== null) throw state.teardownFailure
          if (state.stopPromise !== null) return state.stopPromise
          const stopping = queued(state, () => stopNow(remote, state)).catch((err) => {
            throw latchTeardownFailure(state, err)
          })
          state.stopPromise = stopping
          try {
            await stopping
          } finally {
            if (state.teardownFailure === null) state.stopPromise = null
          }
        }),
      )
      cache.clear()
      const failures = results.flatMap((result) =>
        result.status === 'rejected' ? [result.reason] : [],
      )
      if (failures.length > 0)
        throw new AggregateError(failures, 'one or more plugin lifetimes failed to stop')
    },

    preventActivation() {
      activationPrevented = true
    },
    displayed: () => displayed,
    presentationLease(remote) {
      const epoch = displayEpoch
      return () => displayed === remote && displayEpoch === epoch
    },
    setDisplayed(remote) {
      if (displayed === remote) return
      if (displayed !== null) appFrames.revokeRemote(displayed)
      displayed = remote
      displayEpoch += 1
      for (const cb of [...displayListeners]) tell(cb, remote, 'display')
    },
    onDisplayChange,

    failures: (remote) => Object.fromEntries(runsByRemote.get(remote)?.failed ?? []),

    invalidate: forget,

    syncBackground: () => queuedBackground(syncBackgroundNow),

    stopBackground: () =>
      queuedBackground(async () => {
        for (const [id, b] of [...inBackground].reverse()) {
          inBackground.delete(id)
          b.retire()
          await Promise.resolve()
            .then(b.dispose)
            .catch((err) => console.error(`[plugins] ${id} background stop failed:`, err))
        }
      }),

    snapshot(remote, snapshot) {
      const state = runsByRemote.get(remote)
      if (state === undefined || state.parked) return
      snapshots.set(remote, { snapshot, generation: state.generation })
      for (const { remote: at, generation, cb } of [...snapshotListeners]) {
        if (at === remote && generation === state.generation) tell(cb, snapshot, 'snapshot')
      }
    },

    editorSaved(remote, path, kind, version) {
      const state = runsByRemote.get(remote)
      if (state === undefined || state.parked) return
      const event: VaultEvent = { type: 'editor-saved', path, kind, version }
      for (const listener of [...eventListeners]) {
        if (
          listener.remote === remote &&
          listener.generation === state.generation &&
          listener.live()
        )
          tell(listener.cb, event, 'editor-saved')
      }
    },

    report(remote, report) {
      const state = runsByRemote.get(remote)
      if (state === undefined || state.parked) return
      for (const { remote: at, generation, cb } of [...reportListeners]) {
        if (at === remote && generation === state.generation) tell(cb, report, 'report')
      }
    },

    mentioned(remote, mentions) {
      const state = runsByRemote.get(remote)
      if (state === undefined || state.parked) return
      for (const { remote: at, generation, cb } of [...mentionListeners]) {
        if (at !== remote || generation !== state.generation) continue
        for (const mention of mentions) tell(cb, mention, 'mention')
      }
    },

    quitQuestions: async () =>
      (await Promise.all([...quitGuards].map((check) => check()))).filter(
        (question): question is QuitQuestion => question !== null,
      ),
  }
}
