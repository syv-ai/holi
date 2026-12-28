import { randomUUID } from 'node:crypto'
import { servedFile } from '@holi/shared'
import { resolveRelative } from '@holi/shared/path-safety-node'
import {
  CapabilityError,
  UnconfirmedOwnedProgramError,
  type CapabilityContext,
} from '../../../main/plugin-api'
import type {
  AttachmentAdmission,
  CommunityDeps,
  ReadPluginEntries,
  listPlugins,
} from './capabilities'
import { assertInstallLaunchable, installIsReserved } from './owner'
import { expandCommand, pluginEnv } from './setup'
import { canonicalJson } from './skill-release'
import { readManifest } from './fetch'
import type { ServerState } from './supervisor'

type ServerContext = Pick<CapabilityContext, 'root' | 'remote' | 'assertCurrent'>

type ServerDeps = Pick<
  CommunityDeps,
  | 'store'
  | 'consent'
  | 'supervisor'
  | 'checks'
  | 'bridgeScript'
  | 'renderBridgeScript'
  | 'delegation'
>

const fileServerKey = (root: string, id: string, path: string) => `${root}\0${id}\0${path}`
const sidebarServerKey = (root: string, id: string) => `${root}\0${id}\0sidebar\0`

export function serverKeyMatchesInstall(key: string, id: string): boolean {
  return key.split('\0')[1] === id
}

export function fileOwner(entries: Awaited<ReturnType<ReadPluginEntries>>, path: string) {
  return entries.find(({ row, enabled }) => enabled && servedFile(row, path) !== null)
}

export function serverAuthorization(
  deps: ServerDeps,
  { admit, ensureContext, signal }: AttachmentAdmission,
  catalog: { pluginEntries: ReadPluginEntries; listPlugins: typeof listPlugins },
) {
  const leases = new Map<
    string,
    {
      release: () => Promise<void>
      active: boolean
      current: () => boolean
      entry: string | null
      root: string
      remote: string
      authorize: () => Promise<unknown>
    }
  >()
  const sidebars = new Set<string>()

  const authorize = async (
    ctx: ServerContext,
    id: string,
    kind: 'file' | 'sidebar',
    path?: string,
    inspect = false,
  ) => {
    ensureContext(ctx)
    const entries = await catalog.pluginEntries(ctx.root, deps)
    const entry =
      kind === 'sidebar'
        ? entries.find(({ row, enabled }) => row.id === id && enabled && row.sidebar !== undefined)
        : path === undefined
          ? undefined
          : fileOwner(entries, path)
    if (entry === undefined)
      throw new CapabilityError(
        'NOT_FOUND',
        kind === 'sidebar' ? `${id} has no sidebar server` : `no plugin opens ${path}`,
      )
    if (!entry.row.running)
      throw new CapabilityError(
        'FORBIDDEN',
        `${entry.row.name} is not ready on this machine (${entry.row.status})`,
      )
    if (entry.install === null)
      throw new CapabilityError('NOT_FOUND', `${entry.row.id} is not installed here`)
    const { row, install, pin } = entry
    const file = kind === 'file' ? await resolveRelative(ctx.root, servedFile(row, path!)!) : null
    const bridge = deps.bridgeScript()
    const renderBridge = deps.renderBridgeScript?.() ?? null
    const agentAuthorization =
      kind === 'sidebar' && row.sidebar?.background === true
        ? await deps.delegation?.authorizationKey(row.id)
        : undefined
    const cwd = deps.store.codeDir(install)
    let manifestError: string | undefined
    if (kind === 'sidebar') {
      try {
        const manifest = await readManifest(cwd)
        if (canonicalJson(manifest) !== canonicalJson(install.manifest))
          throw new CapabilityError('FORBIDDEN', 'community manifest changed; reinstall the plugin')
      } catch (error) {
        if (!inspect) throw error
        manifestError = error instanceof Error ? error.message : String(error)
      }
    }
    const command = kind === 'sidebar' ? row.sidebar!.serve : install.manifest.serve!
    return {
      id: row.id,
      entry: kind === 'file' ? servedFile(row, path!) : null,
      background: row.sidebar?.background === true,
      ...(manifestError === undefined ? {} : { error: manifestError }),
      spec: {
        cwd,
        signal,
        fingerprint: canonicalJson({
          install,
          pin,
          cwd,
          kind,
          file,
          bridge,
          renderBridge,
          ...(agentAuthorization === undefined ? {} : { agentAuthorization }),
          ...(manifestError === undefined ? {} : { manifestError }),
        }),
        argv: (port: number) =>
          expandCommand(command, { ...(file ? { file } : {}), vault: ctx.root, port }),
        prepare: deps.delegation?.environment
          ? () => deps.delegation!.environment!(row.id)
          : undefined,
        env: (port: number) =>
          pluginEnv({
            HOLI_VAULT_ROOT: ctx.root,
            ...(file === null ? {} : { HOLI_FILE: file }),
            HOLI_PORT: String(port),
            ...(bridge === null ? {} : { HOLI_BRIDGE_SCRIPT: bridge }),
            ...(renderBridge === null ? {} : { HOLI_RENDER_BRIDGE_SCRIPT: renderBridge }),
          }),
      },
    }
  }

  const acquireServer = async (
    ctx: ServerContext,
    id: string,
    kind: 'file' | 'sidebar',
    path?: string,
    background = false,
    lifetime?: AbortSignal,
  ) => {
    const changed = () =>
      new CapabilityError('FORBIDDEN', 'community installation changed while starting')
    const authorizeCurrent = async () => {
      lifetime?.throwIfAborted()
      const current = await authorize(ctx, id, kind, path)
      if (background && !current.background) throw changed()
      lifetime?.throwIfAborted()
      return current
    }
    const assertAdmission = (serverId: string) => {
      ensureContext(ctx)
      assertInstallLaunchable(deps.store, serverId)
    }
    const admitted = await admit(async () => {
      const { id: serverId, spec, entry } = await authorizeCurrent()
      assertAdmission(serverId)
      const key =
        kind === 'sidebar'
          ? sidebarServerKey(ctx.root, serverId)
          : fileServerKey(ctx.root, serverId, path!)
      const assertSameGrant = (current: Awaited<ReturnType<typeof authorizeCurrent>>) => {
        assertAdmission(serverId)
        if (current.id !== serverId || current.spec.fingerprint !== spec.fingerprint)
          throw changed()
      }
      const launchSpec = {
        ...spec,
        signal: lifetime && signal ? AbortSignal.any([lifetime, signal]) : (lifetime ?? signal),
        authorizeSpawn: <T>(runSpawn: () => T) =>
          admit(async () => {
            assertSameGrant(await authorizeCurrent())
            return runSpawn()
          }),
      }
      if (kind === 'sidebar') sidebars.add(serverId)
      const ready = deps.supervisor.acquire(key, launchSpec, async (resume, retrySignal) => {
        const attempt = await admit(async () => {
          retrySignal.throwIfAborted()
          assertSameGrant(await authorizeCurrent())
          return resume(launchSpec)
        })
        return attempt.ready
      })
      return { id: serverId, entry, assertSameGrant, ready }
    })
    const acquired = await admitted.ready
    try {
      return await admit(async () => {
        admitted.assertSameGrant(await authorizeCurrent())
        if (!acquired.isCurrentAndRunning()) throw changed()
        const lease = randomUUID()
        const metadata = {
          release: acquired.release,
          active: true,
          current: () =>
            leases.get(lease) === metadata &&
            metadata.active &&
            !signal?.aborted &&
            !installIsReserved(deps.store, admitted.id) &&
            acquired.isCurrentAndRunning(),
          entry: admitted.entry,
          root: ctx.root,
          remote: ctx.remote,
          authorize: async () => admitted.assertSameGrant(await authorizeCurrent()),
        }
        leases.set(lease, metadata)
        return { id: admitted.id, port: acquired.port, lease }
      })
    } catch (error) {
      try {
        await acquired.release()
      } catch (cleanupError) {
        if (
          cleanupError instanceof UnconfirmedOwnedProgramError &&
          error instanceof Error &&
          !(error instanceof UnconfirmedOwnedProgramError)
        )
          throw new UnconfirmedOwnedProgramError(cleanupError.cause, cleanupError.lease, error)
        if (cleanupError !== error) console.error('[community] server release:', cleanupError)
      }
      throw error
    }
  }

  const acquire = (ctx: ServerContext, path: string) => acquireServer(ctx, '', 'file', path)
  const sidebarAcquire = (ctx: ServerContext, id: string) => acquireServer(ctx, id, 'sidebar')
  const release = async (lease: string) => {
    const release = leases.get(lease)
    if (release === undefined) return
    release.active = false
    await release.release()
    if (leases.get(lease) === release) leases.delete(lease)
  }
  const displayEntry = (ctx: ServerContext, lease: string) =>
    admit(async () => {
      ensureContext(ctx)
      const metadata = leases.get(lease)
      if (
        !metadata ||
        !metadata.entry ||
        metadata.root !== ctx.root ||
        metadata.remote !== ctx.remote ||
        !metadata.current()
      )
        throw new CapabilityError('FORBIDDEN', 'file server lease is no longer current')
      await metadata.authorize()
      ensureContext(ctx)
      if (!metadata.current())
        throw new CapabilityError('FORBIDDEN', 'file server lease is no longer current')
      return { path: metadata.entry, valid: metadata.current }
    })
  const state = async (ctx: ServerContext, path: string): Promise<ServerState | null> => {
    const rows = await catalog.listPlugins(ctx.root, deps)
    for (const row of rows.filter((r) => servedFile(r, path) !== null)) {
      const current = deps.supervisor.state(fileServerKey(ctx.root, row.id, path))
      if (current !== null) return current
    }
    return null
  }
  const sidebarServer = async (ctx: ServerContext, id: string): Promise<ServerState | null> => {
    ensureContext(ctx)
    const row = (await catalog.listPlugins(ctx.root, deps)).find((candidate) => candidate.id === id)
    if (!row?.sidebar) return null
    return deps.supervisor.state(sidebarServerKey(ctx.root, id))
  }

  const reconcileSidebars = async (ctx: ServerContext) => {
    const { current, stopped } = await admit(async () => {
      ensureContext(ctx)
      const entries = await catalog.pluginEntries(ctx.root, deps)
      const intents: { id: string; fingerprint: string; background: boolean; error?: string }[] = []
      for (const { row } of entries) {
        if (!row.running || !row.sidebar || installIsReserved(deps.store, row.id)) continue
        try {
          const authorized = await authorize(ctx, row.id, 'sidebar', undefined, true)
          intents.push({
            id: row.id,
            fingerprint: authorized.spec.fingerprint,
            background: authorized.background,
            ...(authorized.error === undefined ? {} : { error: authorized.error }),
          })
        } catch {
          ensureContext(ctx)
        }
      }
      ensureContext(ctx)
      for (const intent of intents) sidebars.add(intent.id)
      const stopped = Promise.all(
        [...sidebars].map(async (id) => {
          const valid = intents.find((intent) => intent.id === id && !intent.error)
          try {
            await deps.supervisor.stopObsolete(sidebarServerKey(ctx.root, id), valid?.fingerprint)
            return null
          } catch (error) {
            return { id, error }
          }
        }),
      )
      return { current: intents, stopped }
    })
    const failures = (await stopped).filter((failure) => failure !== null)
    return { intents: current.filter((intent) => intent.background), failures }
  }
  const stopSidebar = (ctx: ServerContext, id: string) =>
    deps.supervisor.stopAll((key) => key === sidebarServerKey(ctx.root, id))
  const backgroundAcquire = (ctx: ServerContext, id: string, lifetime: AbortSignal) =>
    acquireServer(ctx, id, 'sidebar', undefined, true, lifetime)

  return {
    acquire,
    displayEntry,
    sidebarAcquire,
    sidebarServer,
    release,
    state,
    reconcileSidebars,
    backgroundAcquire,
    stopSidebar,
  }
}
