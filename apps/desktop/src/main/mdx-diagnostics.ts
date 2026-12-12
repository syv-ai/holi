import { randomBytes } from 'node:crypto'
import type {
  MdxExecutionHost,
  MdxExecutionPlacement,
  MdxExecutionPresentation,
} from './mdx-execution-contract'
import type { MdxResourceOwner } from './mdx-resources'
import {
  inspectMdxDependencies,
  compileMdxDependencies,
  type MdxDependencyOptions,
} from './mdx-dependencies'
import type { MdxConsentStore } from './mdx-consent'
import { createMdxConsentCoordinator } from './mdx-consent-coordination'
import { canonicalGitHubRemote } from './mdx-trust'
import { fetchMdxExternalResourceData, MdxExternalDataError } from './mdx-external-data'
import { realpathSync, statSync, watch, type FSWatcher } from 'node:fs'
import { realpath, stat } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { exactPath } from '@holi/shared/path-safety-node'
import {
  isAgentSurfacePath,
  isLocalOnlyPath,
  isSecretPath,
  vaultRelPath,
  type MdxDiagnostic,
  type MdxArtifactGraph,
  type MdxArtifactPublication,
  MAX_MDX_ARTIFACT_GRAPH_BYTES,
  type MdxExternalResourceState,
  type MdxExecutionIntent,
  type MdxExecutionRef,
  type MdxExecutionState,
} from '@holi/shared'

const MAX_LEASES = 4
const MAX_SOURCE_BYTES = 256 * 1024

type Identity = {
  accountGeneration: number
  accountId: string
  remote: string
  openRevision: number
  active: object
}
type Lease = {
  id: string
  identity: Identity
  root: string
  path: string
  fingerprint: string
  watcher: FSWatcher
  highGeneration: number
  controller: (AbortController & { emitArtifacts: boolean }) | null
  contextChanged: boolean
  closed: boolean
  resourceOwner: MdxResourceOwner
  consent: ReturnType<ReturnType<typeof createMdxConsentCoordinator>['attach']>
  graphCurrent: (() => boolean) | null
  publication: { graph: MdxArtifactGraph; source: string; current(): boolean } | null
  highExecutionEpoch: number
  execution: Execution | null
}

type Execution = {
  revision: number
  placement: MdxExecutionPlacement | null
  state: MdxExecutionState
  guest?: MdxExecutionPresentation
  drain?: Promise<void>
  watchdog?: ReturnType<typeof setInterval>
}
type Acknowledgement = { ok: true }

type CompileInput = { lease: string; generation: number; source: string }
type CompileResult = { diagnostics: MdxDiagnostic[]; artifact?: MdxArtifactPublication }

export interface MdxDiagnostics {
  acquire(input: { remote: string; path: string; context: string }): Promise<{ lease: string }>
  cancel(input: { lease: string; generation: number }): Acknowledgement | Promise<Acknowledgement>
  compile(input: { lease: string; generation: number; source: string }): Promise<MdxDiagnostic[]>
  compileModules(input: CompileInput): Promise<CompileResult>
  acquireArtifact(input: {
    lease: string
    generation: number
    id: string
  }): Promise<MdxArtifactGraph>
  presentExecution(input: MdxExecutionIntent): Promise<MdxExecutionState>
  executionState(input: MdxExecutionRef): MdxExecutionState
  displayedExecution(input: MdxExecutionRef): {
    source: string
    remote: string
    root: string
    path: string
    current(): boolean
  }
  release(input: { lease: string }): Acknowledgement | Promise<Acknowledgement>
  externalResources(input: { lease: string }): Promise<MdxExternalResourceState>
  approveExternalResource(input: { lease: string; requestId: string }): Promise<{ ok: true }>
  rejectExternalResource(input: { lease: string; requestId: string }): { ok: true }
  revokeExternalResource(input: { lease: string; grantId: string }): Promise<{ ok: true }>
  invalidate(): void
  invalidatePath(remote: string, path: string): void
  close(): void
}

export function createMdxDiagnostics(options: {
  authorize(identity: Identity, remote: string): boolean
  context(token: string, remote: string): Identity | null
  root(remote: string, identity: Identity): Promise<string>
  rootCurrent?(identity: Identity, root: string): boolean
  external?: {
    consent: MdxConsentStore
    fetch?: (
      input: Parameters<typeof fetchMdxExternalResourceData>[0],
    ) => Promise<{ url: string; text?: string; bytes?: Uint8Array }>
    changed?(remote: string): void
  }
  trusted(identity: Identity): Promise<boolean>
  createResourceOwner(isCurrent: () => Promise<boolean>): MdxResourceOwner
  retireResourceOwner(owner: MdxResourceOwner): void
  executionHost?: MdxExecutionHost
  navigation?(
    identity: Identity,
    root: string,
    sourcePath: string,
    href: string,
    live: () => boolean,
  ): Promise<{ heading: string } | null>
  focused?(remote: string, reference: MdxExecutionRef): void
  inspect(
    owner: MdxResourceOwner,
    source: string,
    signal: AbortSignal,
    format: 'mdx' | 'jsx' | 'js',
    options?: { emitArtifact?: boolean },
  ): Promise<import('./mdx-resources').MdxInspectResult>
}): MdxDiagnostics {
  const leases = new Map<string, Lease>()
  const retiring = new Map<string, Set<Promise<void>>>()
  const failedRetirements = new Set<string>()
  const coordinator = createMdxConsentCoordinator(options.external)
  let pending = 0
  let epoch = 0
  let closed = false
  const pendingAcquisitions = new Set<{
    remote: string
    path: string
    invalidated: boolean
  }>()
  const sameOrDescendant = (candidate: string, path: string) =>
    candidate === path || candidate.startsWith(`${path}/`)
  const fail = (message: string): never => {
    throw new Error(message)
  }
  const current = (lease: Lease) =>
    !closed &&
    !lease.closed &&
    leases.get(lease.id) === lease &&
    options.authorize(lease.identity, lease.identity.remote)
  const retireExecution = (lease: Lease, execution = lease.execution) => {
    if (!execution) return
    clearInterval(execution.watchdog)
    const guest = execution.guest
    if (!guest) return
    execution.guest = undefined
    const drain = guest.closed
    execution.drain = drain
    const records = retiring.get(lease.id) ?? new Set<Promise<void>>()
    retiring.set(lease.id, records)
    records.add(drain)
    const forget = () => {
      records.delete(drain)
      if (records.size === 0) retiring.delete(lease.id)
    }
    void drain.then(forget, () => {
      execution.state = { kind: 'error', reason: 'cleanup' }
      failedRetirements.add(lease.id)
      forget()
    })
    guest.retire()
  }
  const drainExecutions = (id: string) => {
    const records = retiring.get(id)
    if (!records?.size) return
    return Promise.allSettled([...records]).then((results) => {
      for (const result of results) if (result.status === 'rejected') throw result.reason
    })
  }
  const acknowledge = (): Acknowledgement => ({ ok: true })
  const abortCompile = (lease: Lease) => {
    lease.publication = null
    const execution = lease.execution
    lease.execution = null
    retireExecution(lease, execution)
    lease.controller?.abort()
    lease.controller = null
  }
  const retireSource = (lease: Lease) => {
    const offers = lease.consent.newSource()
    lease.graphCurrent = null
    abortCompile(lease)
    return offers
  }
  const drop = (lease: Lease) => {
    if (lease.closed) return
    lease.closed = true
    lease.consent.close()
    lease.graphCurrent = null
    abortCompile(lease)
    options.retireResourceOwner(lease.resourceOwner)
    lease.watcher?.close()
    leases.delete(lease.id)
  }
  const scopeFor = (root: string, { remote, accountId }: Identity) => ({ root, remote, accountId })
  const fingerprint = (info: {
    dev: number
    ino: number
    size: number
    mtimeMs: number
    ctimeMs: number
  }) => `${info.dev}:${info.ino}:${info.size}:${info.mtimeMs}:${info.ctimeMs}`
  const fileCurrent = (lease: Lease) => {
    try {
      const path = join(lease.root, lease.path)
      if (
        realpathSync(lease.root) !== lease.root ||
        realpathSync(path) !== path ||
        options.rootCurrent?.(lease.identity, lease.root) === false
      )
        return false
      const info = statSync(path)
      return info.isFile() && fingerprint(info) === lease.fingerprint
    } catch {
      return false
    }
  }
  const consentFor = (id: string) => {
    const lease = leases.get(id)
    if (!lease) throw new Error('MDX lease unavailable')
    return lease.consent
  }
  const pathState = async (lease: Lease) => {
    if (!current(lease) || !(await options.trusted(lease.identity)) || !current(lease)) return null
    const root = await realpath(lease.root).catch(() => null)
    if (
      !current(lease) ||
      !(await options.trusted(lease.identity)) ||
      !current(lease) ||
      root === null ||
      root !== lease.root
    )
      return null
    const canonical = await exactPath(root, lease.path).catch(() => null)
    if (
      !current(lease) ||
      !(await options.trusted(lease.identity)) ||
      !current(lease) ||
      canonical === null ||
      canonical !== join(root, vaultRelPath(lease.path))
    )
      return null
    const info = await stat(canonical).catch(() => null)
    if (
      !current(lease) ||
      !(await options.trusted(lease.identity)) ||
      !current(lease) ||
      info === null ||
      !info.isFile()
    )
      return null
    return {
      canonical,
      fingerprint: fingerprint(info),
    }
  }
  async function compileSource(
    input: CompileInput,
    emitArtifacts: boolean,
  ): Promise<CompileResult> {
    const lease = leases.get(input.lease)
    if (lease === undefined) throw new Error('MDX lease unavailable')
    if (
      !Number.isSafeInteger(input.generation) ||
      input.generation <= 0 ||
      typeof input.source !== 'string' ||
      Buffer.byteLength(input.source, 'utf8') > MAX_SOURCE_BYTES
    )
      fail('MDX lease unavailable')
    if (input.generation < lease.highGeneration || !current(lease)) fail('MDX compile cancelled')
    lease.highGeneration = input.generation
    const offers = retireSource(lease)
    const controller = Object.assign(new AbortController(), { emitArtifacts })
    lease.controller = controller
    const running = () =>
      current(lease) &&
      lease.controller === controller &&
      lease.highGeneration === input.generation &&
      !controller.signal.aborted
    const snapshot: { current: (() => boolean) | null } = { current: null }
    const external = options.external
    const scope = scopeFor(lease.root, lease.identity)
    try {
      const drain = drainExecutions(lease.id)
      if (drain) await drain
      const state = await pathState(lease)
      if (lease.contextChanged) fail('MDX context changed')
      if (
        lease.controller !== controller ||
        input.generation !== lease.highGeneration ||
        controller.signal.aborted
      )
        fail('MDX compile superseded')
      if (!state || state.fingerprint !== lease.fingerprint || !current(lease)) {
        drop(lease)
        fail('MDX context changed')
      }
      if (!running()) fail('MDX compile superseded')
      const graphOptions: MdxDependencyOptions = {
        root: lease.root,
        path: lease.path,
        source: input.source,
        signal: controller.signal,
        owner: lease.resourceOwner,
        assertCurrent: async () => {
          if (!running()) fail('MDX compile superseded')
          if (!(await options.trusted(lease.identity)) || !running()) fail('MDX context changed')
        },
        external: external && {
          async fetch(url, signal, localTreeCurrent, discoveryOrigins, kind = 'module') {
            try {
              const fetch = external.fetch ?? fetchMdxExternalResourceData
              return await fetch({
                url,
                signal,
                async assertAccess(origin, accessSignal) {
                  const assertOwned = () => {
                    if (
                      !running() ||
                      accessSignal.aborted ||
                      !fileCurrent(lease) ||
                      !localTreeCurrent()
                    )
                      throw new MdxExternalDataError('access-changed')
                  }
                  assertOwned()
                  if (!(await options.trusted(lease.identity)))
                    throw new MdxExternalDataError('access-changed')
                  assertOwned()
                  const allowed = await external.consent.allows({ ...scope, origin })
                  assertOwned()
                  if (allowed) discoveryOrigins.add(origin)
                  return allowed
                },
                kind,
              })
            } catch (error) {
              if (
                running() &&
                error instanceof MdxExternalDataError &&
                error.code === 'consent-needed' &&
                error.origin
              ) {
                offers.discover(error.origin, discoveryOrigins)
              }
              throw error
            }
          },
          retainSnapshot(localTreeCurrent) {
            snapshot.current = localTreeCurrent
          },
        },
        inspect: (owner, source, signal, format, settings) =>
          options.inspect(owner, source, signal, format, settings),
      }
      const compiled = emitArtifacts ? await compileMdxDependencies(graphOptions) : null
      const diagnostics = compiled
        ? compiled.diagnostics
        : await inspectMdxDependencies(graphOptions)
      if (
        lease.controller !== controller ||
        input.generation !== lease.highGeneration ||
        controller.signal.aborted
      )
        fail('MDX compile superseded')
      const after = await pathState(lease)
      if (
        lease.controller !== controller ||
        input.generation !== lease.highGeneration ||
        controller.signal.aborted
      )
        fail('MDX compile superseded')
      if (!after || after.fingerprint !== lease.fingerprint || !current(lease)) {
        drop(lease)
        fail('MDX context changed')
      }
      if (snapshot.current && !snapshot.current()) fail('MDX context changed')
      lease.graphCurrent = snapshot.current
      offers.publish()
      if (!running()) fail('MDX compile superseded')
      if (compiled && diagnostics.length === 0) {
        if (!compiled.current() || !fileCurrent(lease)) fail('MDX dependency graph changed')
        const graph: MdxArtifactGraph = {
          id: randomBytes(32).toString('hex'),
          generation: input.generation,
          entry: lease.path,
          modules: compiled.modules,
          resources: compiled.resources,
        }
        if (Buffer.byteLength(JSON.stringify(graph), 'utf8') > MAX_MDX_ARTIFACT_GRAPH_BYTES)
          fail('MDX artifact graph exceeds its transport limit')
        lease.graphCurrent = compiled.current
        lease.publication = { graph, source: input.source, current: compiled.current }
        return { diagnostics, artifact: { id: graph.id, generation: graph.generation } }
      }
      return { diagnostics }
    } finally {
      if (lease.controller === controller) lease.controller = null
    }
  }

  const idle: MdxExecutionState = { kind: 'idle' }
  function executionPublication(input: MdxExecutionRef) {
    const lease = leases.get(input.lease)
    const published = lease?.publication
    if (
      !lease ||
      !published ||
      published.graph.generation !== input.generation ||
      published.graph.id !== input.id
    )
      throw new Error('MDX execution unavailable')
    const valid = () =>
      current(lease) &&
      lease.publication === published &&
      lease.highGeneration === input.generation &&
      fileCurrent(lease) &&
      published.current()
    if (!valid()) {
      abortCompile(lease)
      throw new Error('MDX execution unavailable')
    }
    return { lease, published, valid }
  }

  function failExecution(lease: Lease, execution: Execution, reason: 'guest' | 'cleanup') {
    execution.state = { kind: 'error', reason }
    retireExecution(lease, execution)
  }

  async function startExecution(
    { lease, published, valid }: ReturnType<typeof executionPublication>,
    execution: Execution,
    host: MdxExecutionHost,
  ) {
    const wanted = () =>
      lease.execution === execution &&
      execution.placement !== null &&
      (execution.state.kind === 'loading' || execution.state.kind === 'ready')
    const placement = () => (wanted() && valid() ? execution.placement : null)
    const predecessor = drainExecutions(lease.id)
    try {
      await predecessor
    } catch {
      if (wanted()) {
        execution.drain = predecessor
        failExecution(lease, execution, 'cleanup')
      }
      return
    }
    if (!wanted()) return
    try {
      const state = await pathState(lease)
      if (!wanted()) return
      if (!state || state.fingerprint !== lease.fingerprint || !valid()) {
        abortCompile(lease)
        return
      }
      const reference = {
        lease: lease.id,
        generation: published.graph.generation,
        id: published.graph.id,
        epoch: lease.highExecutionEpoch,
      }
      const guest = host.start({
        graph: published.graph,
        reference,
        focused: () => {
          if (
            wanted() &&
            execution.placement !== null &&
            execution.state.kind === 'ready' &&
            valid()
          )
            options.focused?.(lease.identity.remote, reference)
        },
        placement,
        activateLink: async (href) => {
          const live = () =>
            wanted() &&
            execution.state.kind === 'ready' &&
            valid() &&
            lease.publication === published &&
            lease.highGeneration === reference.generation &&
            lease.highExecutionEpoch === reference.epoch &&
            execution.revision === revision &&
            execution.placement !== null
          const revision = execution.revision
          if (!live() || !options.navigation) return null
          const result = await options.navigation(
            lease.identity,
            lease.root,
            lease.path,
            href,
            live,
          )
          return live() && result ? { heading: result.heading, current: live } : null
        },
      })
      execution.guest = guest
      const failed = () => {
        if (wanted()) failExecution(lease, execution, 'guest')
      }
      let checking = false
      execution.watchdog = setInterval(() => {
        if (checking) return
        checking = true
        void options
          .trusted(lease.identity)
          .then(
            (trusted) => {
              if (wanted() && (!trusted || !valid())) abortCompile(lease)
            },
            () => {
              if (wanted()) abortCompile(lease)
            },
          )
          .finally(() => {
            checking = false
          })
      }, 500)
      execution.watchdog.unref?.()
      void guest.retired.then(failed)
      await guest.ready
      if (wanted()) {
        if (valid()) execution.state = { kind: 'ready' }
        else abortCompile(lease)
      }
    } catch {
      if (wanted()) failExecution(lease, execution, 'guest')
    }
  }
  return {
    async acquire(input) {
      const path = vaultRelPath(input.path)
      if (closed || leases.size + pending >= MAX_LEASES) fail('MDX diagnostics lease limit reached')
      const acquisitionEpoch = epoch
      const pendingAcquisition = {
        remote: canonicalGitHubRemote(input.remote),
        path: path.toLowerCase(),
        invalidated: false,
      }
      pending += 1
      pendingAcquisitions.add(pendingAcquisition)
      const valid = () => !closed && acquisitionEpoch === epoch && !pendingAcquisition.invalidated
      let unpublishedLease: Lease | null = null
      try {
        const identity = options.context(input.context, input.remote)
        if (identity === null) throw new Error('MDX context unavailable')
        if (!options.authorize(identity, input.remote)) fail('MDX context unavailable')
        const initiallyTrusted = await options.trusted(identity)
        if (!valid()) fail('MDX context changed')
        if (!initiallyTrusted || !options.authorize(identity, input.remote))
          fail('MDX context unavailable')
        if (
          !/\.mdx$/i.test(path) ||
          isSecretPath(path) ||
          isLocalOnlyPath(path) ||
          isAgentSurfacePath(path)
        )
          fail('MDX path unavailable')
        const root = await options.root(identity.remote, identity)
        if (!valid()) fail('MDX context changed')
        if (!options.authorize(identity, input.remote)) fail('MDX context changed')
        const trustedAfterRoot = await options.trusted(identity)
        if (!valid()) fail('MDX context changed')
        if (!trustedAfterRoot || !options.authorize(identity, input.remote))
          fail('MDX context changed')
        const canonicalRoot = await realpath(root)
        if (!valid()) fail('MDX context changed')
        if (!options.authorize(identity, input.remote)) fail('MDX context changed')
        const trustedAfterRealpath = await options.trusted(identity)
        if (!valid()) fail('MDX context changed')
        if (!trustedAfterRealpath || !options.authorize(identity, input.remote))
          fail('MDX context changed')
        const canonical = await exactPath(canonicalRoot, path)
        if (!valid()) fail('MDX context changed')
        if (!options.authorize(identity, input.remote)) fail('MDX context changed')
        const trustedAfterExactPath = await options.trusted(identity)
        if (!valid()) fail('MDX context changed')
        if (
          !trustedAfterExactPath ||
          !options.authorize(identity, input.remote) ||
          canonical === null ||
          canonical !== join(canonicalRoot, path)
        )
          throw new Error('MDX file unavailable')
        const info = await stat(canonical).catch(() => null)
        if (!valid()) fail('MDX context changed')
        if (!options.authorize(identity, input.remote)) fail('MDX context changed')
        const trustedAfterStat = await options.trusted(identity)
        if (!valid()) fail('MDX context changed')
        if (
          !trustedAfterStat ||
          !options.authorize(identity, input.remote) ||
          info === null ||
          !info.isFile()
        )
          throw new Error('MDX file unavailable')
        const id = randomBytes(32).toString('hex')
        const lease: Lease = {
          id,
          identity,
          root: canonicalRoot,
          path,
          fingerprint: fingerprint(info),
          watcher: null as unknown as FSWatcher,
          highGeneration: 0,
          controller: null,
          contextChanged: false,
          closed: false,
          resourceOwner: null as unknown as MdxResourceOwner,
          consent: coordinator.attach(scopeFor(canonicalRoot, identity), {
            current: () => current(lease) && fileCurrent(lease),
            recheck: async () => (await pathState(lease))?.fingerprint === lease.fingerprint,
            generation: () => lease.highGeneration,
            graphCurrent: () => lease.graphCurrent?.() === true,
            abortCompile: () => abortCompile(lease),
          }),
          graphCurrent: null,
          publication: null,
          highExecutionEpoch: 0,
          execution: null,
        }
        try {
          lease.resourceOwner = options.createResourceOwner(async () => {
            if (!current(lease)) return false
            const state = await pathState(lease)
            return current(lease) && state !== null && state.fingerprint === lease.fingerprint
          })
        } catch (error) {
          lease.consent.close()
          throw error
        }
        unpublishedLease = lease
        try {
          lease.watcher = watch(dirname(canonical), { persistent: false }, (_event, name) => {
            if (name !== null && name.toString() !== basename(canonical)) return
            try {
              if (!fileCurrent(lease)) {
                lease.contextChanged = true
                drop(lease)
              }
            } catch {
              lease.contextChanged = true
              drop(lease)
            }
          })
          lease.watcher.on('error', () => drop(lease))
        } catch {
          lease.watcher?.close()
          fail('MDX file watcher unavailable')
        }
        if (!valid() || lease.closed) {
          drop(lease)
          fail('MDX context changed')
        }
        const isTrusted = await options.trusted(identity)
        if (
          !valid() ||
          lease.closed ||
          !options.authorize(identity, input.remote) ||
          !isTrusted ||
          !options.authorize(identity, input.remote) ||
          leases.size >= MAX_LEASES
        ) {
          drop(lease)
          fail('MDX context changed')
        }
        leases.set(id, lease)
        unpublishedLease = null
        return { lease: id }
      } catch (error) {
        if (unpublishedLease !== null) drop(unpublishedLease)
        throw error
      } finally {
        pendingAcquisitions.delete(pendingAcquisition)
        pending -= 1
      }
    },
    cancel(input) {
      const lease = leases.get(input.lease)
      if (lease === undefined) throw new Error('MDX lease unavailable')
      if (!Number.isSafeInteger(input.generation) || input.generation <= 0)
        fail('MDX lease unavailable')
      if (input.generation >= lease.highGeneration) {
        const execution = lease.execution
        lease.highGeneration = input.generation
        retireSource(lease)
        const drain = drainExecutions(lease.id) ?? execution?.drain
        return drain?.then(acknowledge) ?? acknowledge()
      }
      return acknowledge()
    },
    async compile(input) {
      return (await compileSource(input, false)).diagnostics
    },
    async compileModules(input) {
      try {
        return await compileSource(input, true)
      } catch (error) {
        throw new Error('MDX module compilation unavailable', { cause: error })
      }
    },
    async acquireArtifact(input) {
      const lease = leases.get(input.lease)
      const published = lease?.publication
      const valid = () =>
        lease &&
        published &&
        current(lease) &&
        lease.publication === published &&
        lease.highGeneration === input.generation &&
        published.graph.generation === input.generation &&
        published.graph.id === input.id
      if (
        !Number.isSafeInteger(input.generation) ||
        input.generation <= 0 ||
        typeof input.id !== 'string' ||
        !/^[a-f0-9]{64}$/.test(input.id) ||
        !valid()
      )
        throw new Error('MDX artifact unavailable')
      try {
        const state = await pathState(lease!)
        if (
          !valid() ||
          !state ||
          state.fingerprint !== lease!.fingerprint ||
          !fileCurrent(lease!) ||
          !published!.current()
        ) {
          if (lease!.publication === published) {
            abortCompile(lease!)
            await drainExecutions(lease!.id)
          }
          throw new Error('MDX artifact unavailable')
        }
        return structuredClone(published!.graph)
      } catch {
        throw new Error('MDX artifact unavailable')
      }
    },
    async presentExecution(input) {
      const publication = executionPublication(input)
      const { lease } = publication
      const host = options.executionHost
      if (!host) throw new Error('MDX execution unavailable')
      const { epoch, revision, bounds, theme } = input
      const placement = bounds === null ? null : { bounds, theme }
      if (epoch < lease.highExecutionEpoch) return idle
      let execution = lease.execution
      if (epoch > lease.highExecutionEpoch) {
        lease.highExecutionEpoch = epoch
        retireExecution(lease)
        execution = { revision, placement, state: placement ? { kind: 'loading' } : idle }
        lease.execution = execution
        if (placement) {
          void startExecution(publication, execution, host)
        } else {
          execution.drain = drainExecutions(lease.id)
        }
      } else if (execution && revision > execution.revision) {
        execution.revision = revision
        if (execution.placement) {
          execution.placement = placement
          if (!placement) {
            if (execution.state.kind !== 'error') execution.state = idle
            retireExecution(lease)
            execution.drain = drainExecutions(lease.id) ?? execution.drain
          } else if (execution.state.kind === 'ready' || execution.state.kind === 'loading') {
            try {
              execution.guest?.place()
            } catch {
              failExecution(lease, execution, 'guest')
            }
          }
        }
      }
      if (!execution) return idle
      if (!placement && !execution.placement) {
        try {
          await execution.drain
        } catch {
          execution.state = { kind: 'error', reason: 'cleanup' }
          throw new Error('MDX execution cleanup failed')
        }
      }
      return lease.execution === execution ? execution.state : idle
    },
    executionState(input) {
      const { lease } = executionPublication(input)
      return lease.highExecutionEpoch === input.epoch ? (lease.execution?.state ?? idle) : idle
    },
    displayedExecution(input) {
      const { lease, published, valid } = executionPublication(input)
      const execution = lease.execution
      const current = () => {
        try {
          return (
            valid() &&
            lease.execution === execution &&
            lease.highExecutionEpoch === input.epoch &&
            execution?.state.kind === 'ready' &&
            execution.placement !== null &&
            execution.guest !== undefined
          )
        } catch {
          return false
        }
      }
      if (!current()) throw new Error('MDX presentation is not ready')
      return {
        source: published.source,
        remote: lease.identity.remote,
        root: lease.root,
        path: lease.path,
        current,
      }
    },
    async release(input) {
      const lease = leases.get(input.lease)
      const execution = lease?.execution
      if (lease) drop(lease)
      await (drainExecutions(input.lease) ?? execution?.drain)
      if (failedRetirements.has(input.lease)) fail('MDX execution cleanup failed')
      return acknowledge()
    },
    async externalResources(input) {
      return consentFor(input.lease).list()
    },
    async approveExternalResource(input) {
      return consentFor(input.lease).approve(input.requestId)
    },
    rejectExternalResource(input) {
      return consentFor(input.lease).reject(input.requestId)
    },
    async revokeExternalResource(input) {
      return consentFor(input.lease).revoke(input.grantId)
    },
    invalidate() {
      epoch += 1
      for (const lease of [...leases.values()]) drop(lease)
    },
    invalidatePath(remote, path) {
      const normalized = vaultRelPath(path).toLowerCase()
      const canonicalRemote = canonicalGitHubRemote(remote)
      for (const acquisition of pendingAcquisitions) {
        if (
          acquisition.remote === canonicalRemote &&
          sameOrDescendant(acquisition.path, normalized)
        )
          acquisition.invalidated = true
      }
      const localDependencyChanged = ({ path }: { path: string }) =>
        !/^https:\/\//i.test(path) && sameOrDescendant(path.toLowerCase(), normalized)
      for (const lease of [...leases.values()]) {
        if (
          lease.identity.remote === canonicalRemote &&
          (sameOrDescendant(lease.path.toLowerCase(), normalized) ||
            lease.controller?.emitArtifacts === true ||
            lease.publication?.graph.modules.some(localDependencyChanged) ||
            lease.publication?.graph.resources?.some(localDependencyChanged))
        )
          drop(lease)
      }
    },
    close() {
      epoch += 1
      closed = true
      for (const lease of [...leases.values()]) drop(lease)
      coordinator.close()
    },
  }
}
