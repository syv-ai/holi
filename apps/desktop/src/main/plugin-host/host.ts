/**
 * Runs the installed plugins (docs/architecture.md, Plugins).
 *
 * A plugin runs in a vault when the vault's settings enable it
 * (`resolvePlugins`). The host answers that question for dispatch, which
 * refuses a disabled plugin's capabilities, and for the seeder, which writes
 * only enabled plugins' files. And it keeps what is started in step with it:
 * `reconcile` starts what the open vault runs and stops what it no longer
 * does, at the open, on a settings write and on any change to the files (a
 * hand edit). A plugin it requires starts first and stops last. Each vault is
 * its own world: leaving one stops every plugin, so nothing started in one
 * vault carries into the next.
 *
 * No `electron` import: this loads under plain Node in the tests.
 */
import { AsyncLocalStorage } from 'node:async_hooks'
import {
  pluginLabels,
  resolvePlugins,
  type PluginResolution,
  type ResolvedVaultSettings,
  type VaultEvent,
  type VaultSnapshot,
} from '@holi/shared'
import type { BrowserWindow } from 'electron'
import type { AppDoor, AppDoorOpener } from '../capabilities/dispatch'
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
  Mention,
  Notice,
  PluginCtx,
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

/**
 * The open vault, as far as a plugin's `PluginCtx` drives it.
 * @public exported for its test
 */
export type OpenVault = LiveVault &
  Pick<ActiveVault, 'pause' | 'resume' | 'commitNow' | 'drainSync'> & {
    repo: Pick<ActiveVault['repo'], 'head'>
  }

export interface PluginHostDeps {
  plugins: readonly MainPlugin[]
  registry: Pick<CapabilityRegistry, 'register'>
  userData: string
  /** What core seeds into every vault, ahead of any plugin. */
  coreSeeds: readonly SeedContribution[]
  /** The running Holi's version, recorded when seeding writes shipped files. */
  release?: string
  /** The open vault, whose answer is cached; null with none open. */
  active(): OpenVault | null
  /** The clone of the vault `remote` names, open or not; null for none. */
  rootFor(remote: string): Promise<string | null>
  /** The window and `ipcMain`, for plugin events. */
  events: PluginEventsDeps
  /** The capability host's app door, which one plugin opens and the host
   *  closes when that plugin stops. */
  openAppDoor(opener: AppDoorOpener, remote: string): AppDoor
  appFrames?: AppFrameLeases
  /** Serve a path on the bridge. Returns the undo. */
  route(path: string, route: BridgeRoute, remote: string): () => void
  privateRoute?(path: string, handler: PrivateRouteHandler, signal: AbortSignal): PrivateRouteLease
  /** Where the `holi` command lives. */
  binDir(remote: string): string | Promise<string>
  /** The signed-in GitHub token, or null. */
  githubToken(): string | null
  /** Confine frames on `origin` to it (`window-guard.ts`). Returns the undo. */
  frameOrigin(origin: string): () => void
  /** A native notification, raised only while no Holi window has focus
   *  (`PluginCtx.notify`). */
  notify(notice: Notice): boolean
  /** Navigate to a vault, then deliver an event to that plugin's renderer. */
  navigate?(plugin: string, remote: string, name: string, payload: unknown): void
  /** Whether a Holi window has focus. */
  focused(): boolean
  /** Holi's window, or null with none open. Absent, as in most tests, it is
   *  null. */
  window?: () => BrowserWindow | null
  readSettings?: (root: string) => Promise<ResolvedVaultSettings>
  /** One capability call at the UI door in the vault `remote`, for
   *  `ctx.call`. Absent, a call is refused. */
  call?: (
    remote: string,
    name: string,
    params: unknown,
    beforeInvoke?: (target: { remote: string; root: string }) => Promise<void>,
    /** Main-only disposer authority, separate from ordinary target validation. */
    finalization?: (target: { remote: string; root: string }) => Promise<void>,
  ) => Promise<unknown>
  /** The activity log (`activity/log.ts`), for `ctx.log` and for a plugin
   *  that would not start. Absent, as in most tests, lines are dropped. */
  activity?: ActivityWrite
  /**
   * Plugins' work across vaults (`MainPlugin.background`): the vaults this
   * machine has registered, what a background context offers beyond them,
   * and who hears which plugins run in the background now (the tray and the
   * keep-alive). Absent, as in most tests, nothing runs in the background.
   */
  background?: Omit<AppCtx, 'userData' | 'vaults'> & {
    registered(): Promise<LiveVault[]>
    onChange(whys: readonly string[]): void
  }
}

export interface PluginHost {
  /** The plugins the vault at `root` runs. Cached for the open vault. */
  enabled(root: string): Promise<ReadonlySet<string>>
  /**
   * The plugins whose capabilities and events are open in the vault at
   * `root`: what it runs, and a plugin of the open vault until its disposer
   * has finished. Turning a plugin off writes the setting first, so without
   * the second its disposer could neither tell its renderer nor hear back
   * (a meeting's last audio, docs/features/meetings.md).
   */
  serving(root: string, allowDrain?: boolean): Promise<ReadonlySet<string>>
  /** What the scanner claims in the vault at `root`: its enabled plugins'.
   *  Cached for the open vault, like `enabled`. */
  scanClaimsFor(root: string): Promise<ScanClaim[]>
  /** The commit transforms of the plugins the vault at `root` runs, each
   *  with its default from its toggle. */
  transformsFor(root: string): Promise<(Transform & { default: boolean })[]>
  /** Seed the vault at `root`: core's contributions and its enabled plugins'. */
  seed(root: string): Promise<SeedResult>
  /** Every contribution that seeds the vault at `root`, for `holi skills update`. */
  contributions(root: string): Promise<SeedContribution[]>
  /**
   * Reconcile the explicitly supplied vault's plugins and stop what it no
   * longer enables, in dependency order. `why` is what
   * prompted it: an `open` (after `host.open`, which seeded), a `settings`
   * write, or a `snapshot` (any change to the files, a hand edit to the
   * settings among them). A plugin joining on a write or a snapshot is
   * seeded first. One that failed to start is tried again on an open or a
   * write, or when what the vault runs changes, never on a bare snapshot.
   * Calls for one remote are serialized; different remotes proceed independently.
   */
  reconcile(vault: OpenVault, why: 'open' | 'settings' | 'snapshot'): Promise<void>
  /** Stop a remote while its vault remains available to draining disposers. */
  stop(remote: string): Promise<void>
  /** Stop all remote lifetimes, newest first within each vault. */
  stopAll(): Promise<void>
  /** Permanently prevent new vault and background plugin work in this process. */
  preventActivation(): void
  /** The renderer's currently displayed remote; independent of running lifetimes. */
  displayed(): string | null
  setDisplayed(remote: string | null): void
  onDisplayChange(cb: (remote: string | null) => void): () => void
  /** Why each plugin the open vault `remote` runs did not start, by id. */
  failures(remote: string): Record<string, string>
  /** What the renderer reports about the vault `remote`. */
  report(remote: string, report: UiReport): void
  /** A pull brought comments or tasks into the vault `remote` that mention the person. */
  mentioned(remote: string, mentions: readonly Mention[]): void
  /** A fresh scan of the vault `remote`, for the plugins started in it. */
  snapshot(remote: string, snapshot: VaultSnapshot): void
  /** The questions the started plugins' quit guards ask right now. */
  quitQuestions(): QuitQuestion[]
  /** The open vault's settings files may have changed on disk. */
  invalidate(remote?: string): void
  /**
   * Start each plugin's work across vaults that some registered vault runs
   * and stop the rest, then tell `background.onChange` what runs. At launch,
   * and again after anything that may change it: a settings write, an open,
   * a change to what the open vault runs, no vault open, or a vault leaving
   * the registry. Runs one at a time.
   */
  syncBackground(): Promise<void>
  /** Stop every plugin's work across vaults: at quit. */
  stopBackground(): Promise<void>
}

/** One plugin started in the open vault. */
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
  /** Outstanding undos and whether they must be retained on owner failure. */
  undos: Map<() => void, boolean>
  cancel: () => void
}

export function createPluginHost(deps: PluginHostDeps): PluginHost {
  const appFrames = deps.appFrames ?? createAppFrameLeases()
  const infos = deps.plugins.map((p) => p.info)
  const readSettings = deps.readSettings ?? readVaultSettings
  const quitGuards = new Set<() => QuitQuestion | null>()
  /** State and serialization belong to a remote, not the displayed window. */
  type VaultRun = {
    vault: OpenVault
    started: Started[]
    failed: Map<string, string>
    lastWant: string
    queue: Promise<void>
    /** Temporary disposal parking; it does not end a lifetime. */
    parked: boolean
    /** Set by stop, cleared only by a queued explicit open after cleanup. */
    closed: boolean
    generation: number
    /** Supersedes configuration work synchronously, before settings reads. */
    configuration: number
    holds: { reasons: Map<() => void, string> } | null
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
  /** What one plugin's main side tells the plugins that require it
   *  (`publish`/`hear`), by `<from>/<name>`. */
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
  /** A disposer call may temporarily use established providers, only while
   *  the awaited call is active and its owning disposer lease is draining. */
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
  /** Cached plugin settings are keyed by vault root. */
  const cache = new Map<string, ReadonlySet<string>>()
  const cacheVersions = new Map<string, number>()

  /** Read off disk, and cache only if no invalidation raced the read. */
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

  /** The plugins working across vaults now, by id, in start order. */
  const inBackground = new Map<string, { why: string; dispose: Disposer }>()
  let backgroundQueue: Promise<void> = Promise.resolve()
  let activationPrevented = false

  /** The registered vaults that run `plugin`. */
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
        await Promise.resolve()
          .then(running.dispose)
          .catch((err) => console.error(`[plugins] ${id} background stop failed:`, err))
      } else if (wanted && running === undefined) {
        const ctx: AppCtx = {
          userData: deps.userData,
          vaults: () => vaultsRunning(plugin),
          scan: bg.scan,
          open: bg.open,
          viewerLogin: bg.viewerLogin,
          notify: bg.notify,
        }
        try {
          inBackground.set(id, { why: work.why, dispose: await work.start(ctx) })
        } catch (err) {
          console.error(`[plugins] ${id} did not start in the background:`, err)
        }
      }
    }
    bg.onChange([...inBackground.values()].map((b) => b.why))
  }

  function queuedBackground(job: () => Promise<void>): Promise<void> {
    const run = backgroundQueue.then(job, job)
    backgroundQueue = run.catch((err) => console.error('[plugins] background failed:', err))
    return run
  }

  /** What runs in a vault with `enabled` on. */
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

  /** What seeds the vault at `root`, read fresh: a write to its settings
   *  seeds before the watcher has said anything. */
  async function seeding(root: string) {
    const { running: enabled, addingTo } = await read(root)
    // What an owner holds (the agent's `.claude/`) waits for it: core's part
    // there until it runs, a plugin's until it is adding to it (`addsTo`).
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

  /** What runs in the vault, providers before what requires them; otherwise
   *  in list order. */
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

  /** Start `plugin` in `vault`; null when it threw, with what it registered
   *  undone and why kept in `failed`. */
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
        // Cancellation revokes ordinary work once. A later stop must not
        // discard completion output queued by the already draining disposer.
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
    const undos = new Map<() => void, boolean>()
    // Each undo runs once, and leaves the map when it does: a sync hold taken
    // every turn must not pile up for the life of the vault.
    const keep = (undo: () => void, retainOnFailure = false): (() => void) => {
      const once = (): void => {
        if (!undos.delete(once)) return
        undo()
      }
      undos.set(once, retainOnFailure)
      return once
    }
    const holdSync = (reason: string, retainOnFailure?: boolean): (() => void) => {
      const mine = (state.holds ??= { reasons: new Map() })
      const release = keep(() => {
        if (!mine.reasons.delete(release)) return
        if (state.holds !== mine || runsByRemote.get(remote) !== state) return
        const still = [...mine.reasons.values()].at(-1)
        if (still === undefined) vault.resume()
        else vault.pause(still)
      }, retainOnFailure)
      mine.reasons.set(release, reason)
      vault.pause(reason)
      return release
    }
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
      displayed: () => displayed,
      presentationLease: () => {
        const epoch = displayEpoch
        return () => valid() && displayed === remote && displayEpoch === epoch
      },
      onDisplayChange: (cb) => {
        if (!valid()) throw new Error(`${remote} plugin activation was cancelled`)
        return keep(
          // Display changes must still reach presentation owners while stop is
          // queued behind activation/reconcile work. Their callback may detach
          // owned native UI; window access and presentation leases stay revoked
          // by valid() immediately when the run generation changes.
          onDisplayChange(cb),
        )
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
        const guarded = (): QuitQuestion | null => (valid() ? check() : null)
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
      githubToken: deps.githubToken,
      frameOrigin: (origin) => {
        if (!valid()) throw new Error(`${remote} plugin activation was cancelled`)
        return keep(deps.frameOrigin(origin))
      },
      pauseSync: (reason, options) => {
        if (!valid()) throw new Error(`${remote} plugin context is no longer active`)
        return holdSync(reason, options?.retainOnFailure)
      },
      pauseSyncAndDrain: async (reason, options) => {
        if (!valid()) throw new Error(`${remote} plugin context is no longer active`)
        // A pending acquisition cannot have admitted a writer. Protect the
        // hold only once the drain succeeded and the owner can use the release.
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
      commitNow: async () => {
        if (!valid() && !draining() && !finalizing())
          throw new Error(`${remote} plugin context is no longer active`)
        return vault.commitNow()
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
          // The agent's lines are a channel of their own; every other
          // plugin's share one.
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
        // Only what it builds on: a plugin's news is for those that require it.
        if (!(plugin.info.requires ?? []).includes(from)) {
          throw new Error(`${id} hears ${from}, which it does not require`)
        }
        const key = `${remote}/${from}/${name}`
        const set = heard.get(key) ?? new Set()
        heard.set(key, set)
        const guarded = (payload: unknown): void => {
          // Providers remain available to fresh disposer work while their
          // dependants drain, but a stopping listener cannot restart work.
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
      // Display authority is separate from vault lifetime: a retained vault's
      // activation may work on its data but cannot touch Holi's native window.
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
        // Heard after the emitter's own step, never inside it: a listener that
        // emits back must not re-enter.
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
      // Superseded startup is retried by the newest reconciliation. Only an
      // actual startup failure latches the failure shown in plugin settings.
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
      // A protected writer hold still outstanding after failed startup is
      // unproven, not a recoverable configuration failure.
      if (undos.size > 0) throw latchTeardownFailure(state, err)
      if (state.teardownFailure !== null) throw state.teardownFailure
      return null
    }
  }

  /** Call one listener; its throw is logged, never the caller's. */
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

  /** Its disposer, then what it registered. It is served until both are done. */
  async function stopOne(s: Started, state: VaultRun): Promise<void> {
    state.stopping.set(s.id, true)
    s.lease.cancel()
    s.lease.phase = 'draining'
    const failures: unknown[] = []
    let disposerFailed = false
    try {
      try {
        // Join the owner's phase deadlines. An outer race here would latch a
        // generic error before the disposer can report native teardown proof.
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
        // Keep providers alive when a dependent's cleanup cannot be proven.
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
    // The hold stack and release handles belong to this lifetime while a
    // failure is sticky. Only a completed stop can discard the stack.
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
      // This job is behind the prior stop in the remote's queue. Only an
      // explicit open can begin a new lifetime after cleanup is proven.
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
        // Another reconcile may have cancelled established dependencies while
        // this startup yielded. Their disposers still own finalization authority.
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

  /** Revoke ordinary authority even if cleanup already failed. Cancellation
   * is idempotent: providers and an existing disposer's final output remain
   * available through their narrow finalization authority, not ordinary calls. */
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
      // Admission, not the queued read, supersedes old joining work. Pending
      // startups cannot keep ordinary authority while the new read is blocked.
      const configuration = ++state.configuration
      // A superseded read must not overwrite dispatch's current enablement.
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
        // Repeated stops join cleanup, but sticky failure must never leave
        // a retained provider's ordinary activation authority alive.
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
          await Promise.resolve()
            .then(b.dispose)
            .catch((err) => console.error(`[plugins] ${id} background stop failed:`, err))
        }
        deps.background?.onChange([])
      }),

    snapshot(remote, snapshot) {
      const state = runsByRemote.get(remote)
      if (state === undefined || state.parked) return
      snapshots.set(remote, { snapshot, generation: state.generation })
      for (const { remote: at, generation, cb } of [...snapshotListeners]) {
        if (at === remote && generation === state.generation) tell(cb, snapshot, 'snapshot')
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

    quitQuestions: () =>
      [...quitGuards].flatMap((check) => {
        const question = check()
        return question === null ? [] : [question]
      }),
  }
}
