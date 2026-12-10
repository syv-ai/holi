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
import { assertInstallLaunchable } from './owner'
import { expandCommand, pluginEnv } from './setup'
import { canonicalJson } from './skill-release'
import type { ServerState } from './supervisor'

type ServerDeps = Pick<
  CommunityDeps,
  'store' | 'consent' | 'supervisor' | 'checks' | 'bridgeScript' | 'delegation'
>

const fileServerKey = (root: string, id: string, path: string) => `${root}\0${id}\0${path}`
const sidebarServerKey = (root: string, id: string) => `${root}\0${id}\0sidebar\0`

export function serverKeyMatchesInstall(key: string, id: string): boolean {
  return key.split('\0')[1] === id
}

export function serverAuthorization(
  deps: ServerDeps,
  { admit, ensureContext, signal }: AttachmentAdmission,
  catalog: { pluginEntries: ReadPluginEntries; listPlugins: typeof listPlugins },
) {
  const leases = new Map<string, () => Promise<void>>()

  const acquireServer = async (
    ctx: CapabilityContext,
    id: string,
    kind: 'file' | 'sidebar',
    path?: string,
  ) => {
    const changed = () =>
      new CapabilityError('FORBIDDEN', 'community installation changed while starting')
    const authorize = async () => {
      ensureContext(ctx)
      const entries = await catalog.pluginEntries(ctx.root, deps)
      const entry = entries.find(({ row, enabled }) =>
        kind === 'sidebar'
          ? row.id === id && enabled && row.sidebar !== undefined
          : enabled && path !== undefined && servedFile(row, path) !== null,
      )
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
      const cwd = deps.store.codeDir(install)
      const command = kind === 'sidebar' ? row.sidebar!.serve : install.manifest.serve!
      return {
        id: row.id,
        spec: {
          cwd,
          signal,
          fingerprint: canonicalJson({ install, pin, cwd, kind, file, bridge }),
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
            }),
        },
      }
    }
    const assertAdmission = (serverId: string) => {
      ensureContext(ctx)
      assertInstallLaunchable(deps.store, serverId)
    }
    const admitted = await admit(async () => {
      const { id: serverId, spec } = await authorize()
      assertAdmission(serverId)
      const key =
        kind === 'sidebar'
          ? sidebarServerKey(ctx.root, serverId)
          : fileServerKey(ctx.root, serverId, path!)
      const assertSameGrant = (current: Awaited<ReturnType<typeof authorize>>) => {
        assertAdmission(serverId)
        if (current.id !== serverId || current.spec.fingerprint !== spec.fingerprint)
          throw changed()
      }
      const launchSpec = {
        ...spec,
        authorizeSpawn: <T>(runSpawn: () => T) =>
          admit(async () => {
            assertSameGrant(await authorize())
            return runSpawn()
          }),
      }
      const ready = deps.supervisor.acquire(key, launchSpec, async (resume, retrySignal) => {
        const attempt = await admit(async () => {
          retrySignal.throwIfAborted()
          assertSameGrant(await authorize())
          return resume(launchSpec)
        })
        return attempt.ready
      })
      return { id: serverId, assertSameGrant, ready }
    })
    const acquired = await admitted.ready
    try {
      return await admit(async () => {
        admitted.assertSameGrant(await authorize())
        if (!acquired.isCurrentAndRunning()) throw changed()
        const lease = randomUUID()
        leases.set(lease, acquired.release)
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

  const acquire = (ctx: CapabilityContext, path: string) => acquireServer(ctx, '', 'file', path)
  const sidebarAcquire = (ctx: CapabilityContext, id: string) => acquireServer(ctx, id, 'sidebar')
  const release = async (lease: string) => {
    const release = leases.get(lease)
    if (release === undefined) return
    await release()
    leases.delete(lease)
  }
  const state = async (ctx: CapabilityContext, path: string): Promise<ServerState | null> => {
    const rows = await catalog.listPlugins(ctx.root, deps)
    for (const row of rows.filter((r) => servedFile(r, path) !== null)) {
      const current = deps.supervisor.state(fileServerKey(ctx.root, row.id, path))
      if (current !== null) return current
    }
    return null
  }
  const sidebarServer = async (ctx: CapabilityContext, id: string): Promise<ServerState | null> => {
    ensureContext(ctx)
    const row = (await catalog.listPlugins(ctx.root, deps)).find((candidate) => candidate.id === id)
    if (!row?.sidebar) return null
    return deps.supervisor.state(sidebarServerKey(ctx.root, id))
  }

  return { acquire, sidebarAcquire, sidebarServer, release, state }
}
