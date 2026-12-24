import type { SnapshotClaim, VaultSnapshot } from '@holi/shared'
import { CapabilityError } from './error'
import type { CoreServices } from './services'

export type Door = 'app' | 'cli' | 'ui'

export type SendConsent = 'hook' | 'answered' | 'none'

export interface CommandCaller {
  consent: SendConsent
  inHoliSession: boolean
  cwd: string | null
}

export interface CapabilityContext {
  door?: Door
  caller?: CommandCaller
  remote: string
  root: string
  bundle: string | null
  assertCurrent?(): void
  snapshot(): Promise<VaultSnapshot>
  claims(): Promise<readonly SnapshotClaim[]>
  core: CoreServices
}

/** @public */
export interface CliSpec {
  args: readonly string[]
  summary: string
  flags?: readonly string[]
  values?: readonly string[]
  standalone?: true
  many?: readonly string[]
  stdin?: string
  positionalOnly?: true
  stdinUnless?: string
  stdinOnDash?: true
  job?: string
  rest?: true
}

export interface CliRun {
  cwd: string
  argv: string[]
  env: Record<string, string>
}

export interface Capability<P = unknown, R = unknown> {
  doors: readonly Door[]
  drain?: true
  cli?: CliSpec
  writes?: true
  appGrant?: string
  params(raw: unknown): P
  run(ctx: CapabilityContext, params: P): Promise<R>
  cliValue?(result: R): R
  text?(result: R): string
  cliSucceeded?(result: R): boolean
  cliRun?(result: R): CliRun | null
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
/** @public */
export type AnyCapability = Capability<any, any>

export type CapabilityTable = Readonly<Record<string, AnyCapability>>

export function cap<P, R, const D extends readonly Door[]>(
  c: Capability<P, R> & { doors: D },
): Capability<P, R> & { doors: D } {
  return c
}

export interface CapabilityResult {
  value: unknown
  text: string
  writes: boolean
  run?: CliRun
  validateRun?: () => void
}

export interface CliCommand {
  name: string
  cli: CliSpec
  succeeded?(result: unknown): boolean
}

export interface CapabilityRegistry {
  register(
    namespaces: readonly string[],
    table: CapabilityTable,
    plugin?: string,
    remote?: string,
    lifetime?: {
      active(): boolean
      draining(): boolean
      finalizing(): boolean
    },
  ): () => void
  allowsDrain(name: string, remote: string, door: Door): boolean
  has(name: string, remote?: string): boolean
  names(door: Door, remote?: string): string[]
  pluginOf(name: string, remote?: string): string | null
  commands(remote?: string): CliCommand[]
  run(
    name: string,
    door: Door,
    ctx: CapabilityContext,
    rawParams: unknown,
    admit?: Admit,
    isCurrent?: () => boolean,
    beforeInvoke?: (target: { remote: string; root: string }) => Promise<void>,
  ): Promise<CapabilityResult>
}

export type Admit = (ctx: CapabilityContext, grant: string) => Promise<void>

const namespaceOf = (name: string): string | null => {
  const dot = name.indexOf('.')
  return dot <= 0 || dot === name.length - 1 ? null : name.slice(0, dot)
}

export function createCapabilityRegistry(): CapabilityRegistry {
  type Lease = {
    entry: AnyCapability
    plugin?: string
    lifetime?: Parameters<CapabilityRegistry['register']>[4]
  }
  const globals = new Map<string, Lease>()
  const scoped = new Map<string, Map<string, Lease>>()
  const namespacePlugins = new Map<string, string | null>()
  const globalsNamespaceClaims = new Set<string>()
  const namespaceScopes = new Map<string, Map<string, object>>()

  const leaseFor = (name: string, remote?: string): Lease | undefined =>
    (remote === undefined ? undefined : scoped.get(remote)?.get(name)) ?? globals.get(name)

  return {
    register(namespaces, table, plugin, remote, lifetime) {
      if (plugin !== undefined && remote === undefined)
        throw new Error(`plugin capability registrations must be scoped to a remote`)
      if (plugin === undefined && remote !== undefined)
        throw new Error(`only plugin capability registrations may be scoped to a remote`)
      const uniqueNamespaces = [...new Set(namespaces)]
      const scopedClaims =
        remote === undefined ? undefined : (namespaceScopes.get(remote) ?? new Map())
      for (const ns of uniqueNamespaces) {
        const owner = namespacePlugins.get(ns)
        if (owner !== undefined && owner !== (plugin ?? null))
          throw new Error(`capability namespace ${ns} is already registered`)
        if (remote === undefined && globalsNamespaceClaims.has(ns))
          throw new Error(`capability namespace ${ns} is already registered`)
        if (
          (remote === undefined &&
            [...namespaceScopes.values()].some((claims) => claims.has(ns))) ||
          (remote !== undefined && globalsNamespaceClaims.has(ns)) ||
          scopedClaims?.has(ns)
        )
          throw new Error(`capability namespace ${ns} is already registered`)
      }
      for (const [name, entry] of Object.entries(table)) {
        const ns = namespaceOf(name)
        if (ns === null || !uniqueNamespaces.includes(ns))
          throw new Error(`capability ${name} is outside its owner's namespaces`)
        if (
          globals.has(name) ||
          (remote === undefined
            ? [...scoped.values()].some((entries) => entries.has(name))
            : scoped.get(remote)?.has(name))
        )
          throw new Error(`capability namespace ${ns} is already registered`)
        if (entry.doors.includes('cli') !== (entry.cli !== undefined))
          throw new Error(
            `capability ${name} must say how it reads at the CLI door, and only there`,
          )
        if (
          entry.cli?.rest === true &&
          (entry.cli.args.length > 0 ||
            Object.entries(table).some(
              ([other, e]) => other !== name && e.cli !== undefined && namespaceOf(other) === ns,
            ))
        ) {
          throw new Error(`capability ${name} takes every word, so it is ${ns}'s one command`)
        }
        const optional = entry.cli?.args.findIndex((a) => a.endsWith('?')) ?? -1
        if (optional >= 0 && entry.cli!.args.slice(optional).some((a) => !a.endsWith('?')))
          throw new Error(`capability ${name} has a required argument after an optional one`)
      }
      const namespaceLeases = new Map<string, object>()
      for (const ns of uniqueNamespaces) {
        if (!namespacePlugins.has(ns)) namespacePlugins.set(ns, plugin ?? null)
        if (remote === undefined) globalsNamespaceClaims.add(ns)
        const claim = {}
        namespaceLeases.set(ns, claim)
        if (remote !== undefined) scopedClaims!.set(ns, claim)
      }
      if (remote !== undefined) namespaceScopes.set(remote, scopedClaims!)

      const scope = remote === undefined ? globals : (scoped.get(remote) ?? new Map())
      const installed = new Map<string, Lease>()
      for (const [name, entry] of Object.entries(table)) {
        const installedLease: Lease = { entry, lifetime, ...(plugin ? { plugin } : {}) }
        scope.set(name, installedLease)
        installed.set(name, installedLease)
      }
      if (remote !== undefined) scoped.set(remote, scope)
      let disposed = false
      return () => {
        if (disposed) return
        disposed = true
        for (const [name, installedLease] of installed)
          if (scope.get(name) === installedLease) scope.delete(name)
        for (const [ns, claim] of namespaceLeases) {
          if (remote === undefined) globalsNamespaceClaims.delete(ns)
          else if (scopedClaims?.get(ns) === claim) scopedClaims.delete(ns)
          if (
            !globalsNamespaceClaims.has(ns) &&
            ![...namespaceScopes.values()].some((claims) => claims.has(ns))
          )
            namespacePlugins.delete(ns)
        }
        if (
          remote !== undefined &&
          scopedClaims?.size === 0 &&
          namespaceScopes.get(remote) === scopedClaims
        )
          namespaceScopes.delete(remote)
        if (remote !== undefined && scope.size === 0 && scoped.get(remote) === scope)
          scoped.delete(remote)
      }
    },

    allowsDrain(name, remote, door) {
      const lease = leaseFor(name, remote)
      return door === 'ui' && lease?.entry.drain === true && lease.lifetime?.draining() === true
    },

    has: (name, remote) => leaseFor(name, remote) !== undefined,

    names: (door, remote) => {
      const entries = new Map<string, AnyCapability>()
      for (const [name, lease] of globals) entries.set(name, lease.entry)
      if (remote !== undefined)
        for (const [name, lease] of scoped.get(remote) ?? []) entries.set(name, lease.entry)
      return [...entries].filter(([, entry]) => entry.doors.includes(door)).map(([name]) => name)
    },

    pluginOf(name, remote) {
      return leaseFor(name, remote)?.plugin ?? null
    },

    commands(remote) {
      const entries = new Map<string, AnyCapability>()
      for (const [name, lease] of globals) entries.set(name, lease.entry)
      if (remote !== undefined)
        for (const [name, lease] of scoped.get(remote) ?? []) entries.set(name, lease.entry)
      return [...entries]
        .flatMap(([name, entry]) =>
          entry.cli === undefined ? [] : [{ name, cli: entry.cli, succeeded: entry.cliSucceeded }],
        )
        .sort((a, b) => a.name.localeCompare(b.name))
    },

    async run(name, door, ctx, rawParams, admit, isCurrent = () => true, beforeInvoke) {
      const lease = leaseFor(name, ctx.remote)
      const entry = lease?.entry
      const current = () =>
        lease !== undefined &&
        leaseFor(name, ctx.remote) === lease &&
        isCurrent() &&
        (lease.lifetime === undefined ||
          lease.lifetime.active() ||
          lease.lifetime.finalizing() ||
          (door === 'ui' && lease.entry.drain === true && lease.lifetime.draining()))
      if (entry === undefined || !entry.doors.includes(door)) {
        throw new CapabilityError('BAD_REQUEST', `no such method: ${name}`)
      }
      const params = entry.params(rawParams)
      if (!current()) throw new CapabilityError('BAD_REQUEST', `no such method: ${name}`)
      if (door === 'app' && entry.appGrant !== undefined) {
        if (admit === undefined) throw new CapabilityError('BAD_REQUEST', `no such method: ${name}`)
        await admit(ctx, entry.appGrant)
      }
      if (!current()) throw new CapabilityError('BAD_REQUEST', `no such method: ${name}`)
      if (beforeInvoke !== undefined) await beforeInvoke({ remote: ctx.remote, root: ctx.root })
      if (!current()) throw new CapabilityError('BAD_REQUEST', `no such method: ${name}`)
      const runContext: CapabilityContext =
        door === 'app'
          ? {
              ...ctx,
              door,
              assertCurrent: () => {
                if (!current()) throw new CapabilityError('BAD_REQUEST', `no such method: ${name}`)
              },
            }
          : { ...ctx, door }
      const result = await entry.run(runContext, params)
      const value = door === 'cli' && entry.cliValue !== undefined ? entry.cliValue(result) : result
      const run = door === 'cli' ? (entry.cliRun?.(value) ?? null) : null
      if (run !== null && !current())
        throw new CapabilityError('BAD_REQUEST', `no such method: ${name}`)
      return {
        value,
        text:
          run !== null
            ? ''
            : entry.text !== undefined
              ? entry.text(value)
              : JSON.stringify(value, null, 2),
        writes: entry.writes === true,
        ...(run === null
          ? {}
          : {
              run,
              validateRun: () => {
                if (!current()) throw new CapabilityError('BAD_REQUEST', `no such method: ${name}`)
              },
            }),
      }
    },
  }
}
