import type { VaultSnapshot } from '@holi/shared'
import { scanVault, type ScanClaim } from '../vault/vault-store'
import { CapabilityError } from './error'
import type { Admit, CapabilityRegistry, CapabilityResult, CommandCaller, Door } from './registry'
import type { CoreServices } from './services'

export interface CapabilityHostDeps {
  registry: CapabilityRegistry
  rootFor(remote: string): Promise<string | null>
  get(remote: string): {
    remote: string
    root: string
    snapshot(): VaultSnapshot
    refresh(): Promise<unknown>
  } | null
  core(remote: string, root: string): CoreServices
  pluginEnabled(plugin: string, root: string, allowDrain?: boolean): Promise<boolean>
  claims(root: string): Promise<readonly ScanClaim[]>
  scan?(root: string, claims: readonly ScanClaim[]): Promise<VaultSnapshot>
}

interface CapabilityCall {
  door: Exclude<Door, 'app'>
  caller?: CommandCaller
  remote: string
  name: string
  params: unknown
  beforeInvoke?: (target: { remote: string; root: string }) => Promise<void>
}

export type Dispatch = (
  call: CapabilityCall,
  finalization?: CapabilityCall['beforeInvoke'],
) => Promise<CapabilityResult>

export interface AppDoorOpener {
  admit: Admit
}

export interface AppDoor {
  call(
    remote: string,
    bundle: string,
    name: string,
    params: unknown,
    isCurrent?: () => boolean,
  ): Promise<CapabilityResult>
  close(): void
}

export interface CapabilityHost {
  dispatch: Dispatch
  names(remote: string, door: Door): Promise<string[]>
  openAppDoor(opener: AppDoorOpener, remote: string): AppDoor
}

export function createCapabilityHost(deps: CapabilityHostDeps): CapabilityHost {
  async function rootOf(remote: string): Promise<string> {
    const root = await deps.rootFor(remote)
    if (root === null) throw new CapabilityError('NOT_FOUND', `no such vault: ${remote}`)
    return root
  }

  async function enabled(
    name: string,
    root: string,
    remote: string,
    allowDrain = false,
  ): Promise<boolean> {
    const plugin = deps.registry.pluginOf(name, remote)
    return plugin === null || (await deps.pluginEnabled(plugin, root, allowDrain))
  }

  async function run(
    door: Door,
    remote: string,
    bundle: string | null,
    name: string,
    params: unknown,
    admit?: Admit,
    isCurrent?: () => boolean,
    beforeInvoke?: CapabilityCall['beforeInvoke'],
    finalization?: CapabilityCall['beforeInvoke'],
    caller?: CommandCaller,
  ): Promise<CapabilityResult> {
    const root = await rootOf(remote)
    if (isCurrent && !isCurrent()) throw new Error('the app door is closed')
    const mayDrain = () =>
      finalization !== undefined || deps.registry.allowsDrain(name, remote, door)
    const validate = async (): Promise<void> => {
      await finalization?.({ remote, root })
      if (!(await enabled(name, root, remote, mayDrain())))
        throw new CapabilityError('BAD_REQUEST', `no such method: ${name}`)
    }
    await finalization?.({ remote, root })
    const isEnabled = await enabled(name, root, remote, mayDrain())
    if (isCurrent && !isCurrent()) throw new Error('the app door is closed')
    if (!isEnabled) throw new CapabilityError('BAD_REQUEST', `no such method: ${name}`)
    if (isCurrent && !isCurrent()) throw new Error('the app door is closed')
    const result = await deps.registry.run(
      name,
      door,
      {
        ...(caller === undefined ? {} : { caller }),
        remote,
        root,
        bundle,
        snapshot: async () => {
          const active = deps.get(remote)
          const snapshot =
            active?.remote === remote && active.root === root
              ? active.snapshot()
              : await (deps.scan ?? scanVault)(root, await deps.claims(root))
          if (isCurrent && !isCurrent()) throw new Error('the app door is closed')
          return snapshot
        },
        claims: async () => {
          const claims = await deps.claims(root)
          if (isCurrent && !isCurrent()) throw new Error('the app door is closed')
          return claims
        },
        core: deps.core(remote, root),
      },
      params,
      admit,
      isCurrent,
      async (target) => {
        await beforeInvoke?.(target)
        await validate()
      },
    )
    if (isCurrent && !isCurrent()) throw new Error('the app door is closed')
    if (result.run !== undefined) {
      if (!(await enabled(name, root, remote, mayDrain()))) {
        throw new CapabilityError('BAD_REQUEST', `no such method: ${name}`)
      }
      if (isCurrent && !isCurrent()) throw new Error('the app door is closed')
      result.validateRun?.()
    }
    if (result.writes) {
      if (isCurrent && !isCurrent()) throw new Error('the app door is closed')
      const active = deps.get(remote)
      if (active?.remote === remote && active.root === root) {
        await active.refresh().catch((e) => console.error('[capabilities] post-write rescan:', e))
      }
    }
    return result
  }

  const docQueues = new Map<string, Promise<void>>()
  const docCommands = new Set(['docs.create', 'docs.update', 'docs.delete', 'docs.settle'])

  const openedDoors = new Map<string, object>()
  return {
    dispatch: async ({ door, caller, remote, name, params, beforeInvoke }, finalization) => {
      if (door !== 'cli' || !docCommands.has(name)) {
        return run(
          door,
          remote,
          null,
          name,
          params,
          undefined,
          undefined,
          beforeInvoke,
          finalization,
          caller,
        )
      }
      const previous = docQueues.get(remote) ?? Promise.resolve()
      let release!: () => void
      const pending = new Promise<void>((resolve) => {
        release = resolve
      })
      docQueues.set(remote, pending)
      await previous
      try {
        return await run(
          door,
          remote,
          null,
          name,
          params,
          undefined,
          undefined,
          beforeInvoke,
          finalization,
          caller,
        )
      } finally {
        release()
        if (docQueues.get(remote) === pending) docQueues.delete(remote)
      }
    },

    async names(remote, door) {
      const root = await rootOf(remote)
      const names = deps.registry.names(door, remote)
      const on = await Promise.all(names.map((name) => enabled(name, root, remote)))
      return names.filter((_, i) => on[i])
    },

    openAppDoor({ admit }, remote) {
      if (openedDoors.has(remote)) throw new Error('the app door is already open')
      const lease = {}
      openedDoors.set(remote, lease)
      let shut = false
      const isCurrent = () => !shut && openedDoors.get(remote) === lease
      return {
        call: async (target, bundle, name, params, authorityCurrent = () => true) => {
          if (target !== remote) throw new Error(`app door belongs to ${remote}`)
          const current = () => isCurrent() && authorityCurrent()
          if (!current()) throw new Error('the app door is closed')
          return run('app', remote, bundle, name, params, admit, current)
        },
        close: () => {
          if (shut) return
          shut = true
          if (openedDoors.get(remote) === lease) openedDoors.delete(remote)
        },
      }
    },
  }
}
