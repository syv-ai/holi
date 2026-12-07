import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { WebContents } from 'electron'
import type { VaultSnapshot } from '@holi/shared'
import { afterEach, vi } from 'vitest'
import { createRouter } from '../../src/main/router'
import type {
  MdxExecutionHost,
  MdxExecutionPlacement,
  MdxExecutionPresentation,
} from '../../src/main/mdx-execution-contract'
import { GitHubSession } from '../../src/main/github/session'
import {
  TokenStore,
  type SafeStorageLike,
  type StoredAuth,
} from '../../src/main/github/token-store'
import { createMdxTrustStore, type MdxTrustStore } from '../../src/main/mdx-trust'
import {
  createMdxConsentStore,
  withMdxConsentQuit,
  type MdxConsentStore,
} from '../../src/main/mdx-consent'
import { trackMdxDocument } from '../../src/main/mdx-document-lifetime'
import { MdxExternalDataError, type fetchMdxExternalData } from '../../src/main/mdx-external-data'
import type { MdxResources } from '../../src/main/mdx-resources'
import { VaultRegistry } from '../../src/main/vault/registry'
import type { ActiveVault, VaultHost } from '../../src/main/vault/active-vault'

const storage: SafeStorageLike = {
  isEncryptionAvailable: () => true,
  encryptString: (plain) => Buffer.from(`enc:${Buffer.from(plain).toString('base64')}`),
  decryptString: (buf) => Buffer.from(buf.toString().slice(4), 'base64').toString(),
}

export const auth = (accountId: number, login: string): StoredAuth => ({
  token: `token-${accountId}`,
  accountId,
  login,
  scopes: ['repo'],
})

export const REMOTE = 'syv-ai/notes'

export const gate = <T = void>() => {
  let resolve!: (value: T | PromiseLike<T>) => void
  const promise = new Promise<T>((done) => (resolve = done))
  return { promise, resolve }
}

async function fixture(
  options: {
    signedIn?: StoredAuth
    fetch?: typeof fetch
    trust?: (store: MdxTrustStore) => MdxTrustStore
    consent?: (store: MdxConsentStore) => MdxConsentStore
    inspect?: MdxResources['inspect']
    externalFetch?: typeof fetchMdxExternalData
    document?: WebContents
    executionHost?: MdxExecutionHost
    onResourceChange?: () => void
    snapshot?: () => VaultSnapshot
    showPath?: (remote: string, path: string, options?: { heading?: string }) => void
    openExternal?: (url: string) => Promise<void>
  } = {},
) {
  const dir = await mkdtemp(join(tmpdir(), 'holi-mdx-router-'))
  let closeDiagnostics = () => {}
  cleanups.push(async () => {
    try {
      closeDiagnostics()
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
  const root = join(dir, 'vault')
  await mkdir(root, { recursive: true })
  const registry = new VaultRegistry(join(dir, 'vaults.json'))
  await registry.add({ remote: REMOTE, path: root, name: 'notes', lastOpenedAt: '2026-01-01' })
  const tokenStore = new TokenStore(join(dir, 'github-auth.enc'), storage)
  if (options.signedIn) await tokenStore.write(options.signedIn)
  const session = await GitHubSession.load({
    store: tokenStore,
    fetch:
      options.fetch ??
      ((() => {
        throw new Error('unexpected network')
      }) as typeof fetch),
  })
  const mdxTrust = createMdxTrustStore(join(dir, 'mdx-trust.json'))
  const compile = vi.fn(async (_source: string) => [
    { message: 'unexpected token', line: 2, column: 4 },
  ])
  let selected: ActiveVault | null = null
  const runtimes = new Map<string, ActiveVault>()
  const makeActive = (remote: string): ActiveVault => {
    const existing = runtimes.get(remote)
    if (existing) return existing
    const runtime = {
      remote,
      root,
      snapshot:
        options.snapshot ??
        (() => ({ docs: [], files: [], claimed: {} }) as unknown as VaultSnapshot),
      refresh: async () => {},
    } as unknown as ActiveVault
    runtimes.set(remote, runtime)
    return runtime
  }
  const host = {
    active: () => selected,
    get: (remote: string) => runtimes.get(remote) ?? null,
    prepare: async () => {},
    open: async (remote: string) => (selected = makeActive(remote)),
    getOrOpen: async (remote: string) => makeActive(remote),
    close: async (remote = selected?.remote) => {
      if (remote === undefined) return
      runtimes.delete(remote)
      if (selected?.remote === remote) selected = null
    },
    remove: async (remote: string, afterClose?: () => Promise<void>) => {
      await host.close(remote)
      await afterClose?.()
      await registry.remove(remote)
    },
    closeAll: async () => {
      runtimes.clear()
      selected = null
    },
  } as unknown as VaultHost
  const plugins = {
    reconcile: async () => {},
    invalidate: () => {},
    setDisplayed: () => {},
    syncBackground: async () => {},
    failures: () => ({}),
    scanClaimsFor: async () => [],
  }
  const consentFile = join(dir, 'mdx-consent.json')
  const consent = createMdxConsentStore(consentFile)
  const changed: string[] = []
  let retireDocument = (_retireDocument?: boolean) => {}
  let shuttingDown = false
  const documentReady = options.document
    ? trackMdxDocument(options.document, (retire) => retireDocument(retire))
    : () => true
  const caller = createRouter({
    registry,
    session,
    mdxTrust: options.trust?.(mdxTrust) ?? mdxTrust,
    mdxConsent: options.consent?.(consent) ?? consent,
    mdxExternalFetch: options.externalFetch,
    mdxApplicationReady: () => !shuttingDown && documentReady(),
    onMdxDiagnosticsInvalidate: (invalidate) => {
      retireDocument = invalidate
    },
    onMdxDiagnosticsClose: (close) => {
      closeDiagnostics = close
    },
    onMdxResourcesChanged: (remote) => {
      changed.push(remote)
      options.onResourceChange?.()
    },
    mdxExecutionHost: options.executionHost,
    mdxCompiler: {
      createOwner: () => ({}),
      retireOwner: vi.fn(),
      compile: vi.fn((_owner, source) => compile(source)),
      inspect:
        options.inspect ??
        (async (_owner, source) => ({
          diagnostics: await compile(source),
          dependencies: [],
        })),
      invalidate: vi.fn(),
      close: vi.fn(),
    },
    host,
    vaultRoot: join(dir, 'clones'),
    seed: async () => ({ written: [], merged: [], unchanged: [] }),
    plugins,
    prepareClone: async () => {},
    openExternal: options.openExternal ?? (async () => {}),
    showPath: options.showPath,
    trashItem: async () => {},
    showItemInFolder: () => {},
  }).createCaller({})
  await caller.vaults.open({ remote: REMOTE })
  return {
    dir,
    root,
    registry,
    session,
    mdxTrust,
    caller,
    host,
    selected: () => selected,
    compile,
    consentFile,
    changed,
    retireDocument,
    closeDiagnostics,
    shutdown: (
      proceed: () => Promise<boolean> = async () => {
        retireDocument(false)
        return true
      },
      reportBlocked: (error: unknown) => Promise<void> = async () => {},
    ) =>
      withMdxConsentQuit({
        consent,
        pauseAdmission: () => (shuttingDown = true),
        resumeAdmission: () => (shuttingDown = false),
        proceed,
        reportBlocked,
      }),
  }
}

const cleanups: (() => Promise<void>)[] = []

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup()
})

export async function rig(options: Parameters<typeof fixture>[0] = {}) {
  return fixture(options)
}

// Use the real guest message interface and parser without launching Electron.
export async function resourceRig(
  useProductionFetcher = false,
  {
    holdInspection,
    ...options
  }: Pick<
    NonNullable<Parameters<typeof fixture>[0]>,
    | 'onResourceChange'
    | 'consent'
    | 'executionHost'
    | 'snapshot'
    | 'showPath'
    | 'openExternal'
    | 'trust'
  > & {
    holdInspection?: (signal: AbortSignal) => Promise<void>
  } = {},
) {
  await import('../../src/mdx-compiler/guest')
  type Result = Awaited<ReturnType<MdxResources['inspect']>>
  const guest = globalThis as typeof globalThis & {
    __holiMdxReceive(encoded: string): void
    __holiMdxTakeResult(): (Result & { id: string }) | null
  }
  let id = 0
  const contacts: string[] = []
  const routes = new Map<string, { redirect: string } | { text: string }>()
  const externalFetch: typeof fetchMdxExternalData = async ({ url, signal, assertAccess }) => {
    let target = new URL(url)
    for (let redirects = 0; redirects <= 3; redirects++) {
      signal.throwIfAborted()
      if (!(await assertAccess(target.origin, signal)))
        throw new MdxExternalDataError('consent-needed', target.origin)
      signal.throwIfAborted()
      contacts.push(target.href)
      const response = routes.get(target.href)
      if (!response) throw new MdxExternalDataError('response')
      if ('redirect' in response) target = new URL(response.redirect, target)
      else return { url: target.href, text: response.text }
    }
    throw new MdxExternalDataError('redirect')
  }
  const fixture = await rig({
    signedIn: auth(42, 'alice'),
    inspect: async (_owner, source, signal, format, settings) => {
      const requestId = String(++id)
      guest.__holiMdxReceive(
        Buffer.from(
          JSON.stringify({ id: requestId, source, format, emitArtifact: settings?.emitArtifact }),
        ).toString('base64'),
      )
      for (;;) {
        signal?.throwIfAborted()
        const result = guest.__holiMdxTakeResult()
        if (result?.id === requestId) {
          if (holdInspection) await holdInspection(signal!)
          return result
        }
        await new Promise<void>((resolve) => setImmediate(resolve))
      }
    },
    externalFetch: useProductionFetcher ? undefined : externalFetch,
    ...options,
  })
  const mdx = fixture.caller.mdxTrust
  await writeFile(join(fixture.root, 'page.mdx'), '# source')
  const status = await mdx.status({ remote: REMOTE })
  await mdx.approve({ remote: REMOTE, context: status.context! })
  const acquire = async () => {
    const { context } = await mdx.status({ remote: REMOTE })
    return mdx.acquireDiagnosticsLease({ remote: REMOTE, path: 'page.mdx', context: context! })
  }
  return { ...fixture, mdx, acquire, contacts, routes }
}

export async function executionRig(options: Parameters<typeof resourceRig>[1] = {}) {
  const { host: executionHost, ...native } = executionHostAdapter()
  const app = await resourceRig(false, { ...options, executionHost })
  let shutdown: Promise<void> | undefined
  cleanups.push(async () => {
    if (!shutdown) await executionHost.close()
  })
  return { ...app, native: { ...native, close: () => (shutdown ??= executionHost.close()) } }
}

function executionHostAdapter() {
  type View = ReturnType<typeof openView>['view']
  const attached = new Set<View>()
  const attachments: MdxExecutionPlacement[] = []
  const active = new Set<MdxExecutionPresentation>()
  const failures: unknown[] = []
  const holds = new Set<() => void>()
  let closing = false
  let shutdown: Promise<void> | undefined
  let nextStartup:
    { started: ReturnType<typeof gate<View>>; pause: ReturnType<typeof hold> } | undefined

  function hold() {
    const paused = gate<Error | undefined>()
    const resume = (error?: Error) => {
      holds.delete(resume)
      paused.resolve(error)
    }
    holds.add(resume)
    return { resume, ready: paused.promise }
  }

  function openView(input: Parameters<MdxExecutionHost['start']>[0], startup: typeof nextStartup) {
    const stopped = gate()
    let closeDelay: ReturnType<typeof hold> | undefined
    let cleanupError: Error | undefined
    let live = true
    let actual: MdxExecutionPlacement | undefined
    const retire = () => {
      if (!live) return
      live = false
      attached.delete(view)
      stopped.resolve()
    }
    const expired = () => new Error('MDX execution is no longer current')
    const setup = Promise.resolve().then(async () => {
      startup?.started.resolve(view)
      const startupError = await startup?.pause.ready
      if (startupError) throw startupError
      const next = live && !closing ? input.placement() : null
      if (!next) throw expired()
      actual = next
      attached.add(view)
      attachments.push(next)
    })
    const ready = Promise.race([
      setup,
      stopped.promise.then(() => {
        throw expired()
      }),
    ]).catch((error: unknown) => {
      retire()
      throw error
    })
    const closed = stopped.promise.then(async () => {
      await closeDelay?.ready
      await setup.catch(() => {})
      if (cleanupError) throw cleanupError
    })
    const view = {
      graph: input.graph,
      activateLink: (href: string) => input.activateLink?.(href) ?? Promise.resolve(null),
      get placement() {
        return actual
      },
      retiring: stopped.promise,
      closed,
      crash: retire,
      holdClose(error?: Error) {
        cleanupError = error
        closeDelay = hold()
        return closeDelay.resume
      },
    }
    const presentation: MdxExecutionPresentation = {
      place() {
        const next = live && !closing ? input.placement() : null
        if (!next) retire()
        else if (attached.has(view)) actual = next
      },
      retire,
      ready,
      retired: stopped.promise,
      closed,
    }
    return { view, presentation }
  }

  const host: MdxExecutionHost = {
    start(input) {
      if (closing || !input.placement()) throw new Error('MDX execution is no longer current')
      if (active.size + failures.length >= 2) throw new Error('MDX execution capacity is exhausted')
      const { presentation } = openView(input, nextStartup)
      nextStartup = undefined
      active.add(presentation)
      void presentation.closed.then(
        () => {
          active.delete(presentation)
        },
        (error) => {
          active.delete(presentation)
          failures.push(error)
        },
      )
      return presentation
    },
    close() {
      if (shutdown) return shutdown
      closing = true
      const pending = [...active]
      for (const { retire } of pending) retire()
      for (const resume of holds) resume()
      shutdown = Promise.allSettled(pending.map(({ closed }) => closed)).then(() => {
        if (failures.length) throw new AggregateError(failures, 'MDX execution shutdown failed')
      })
      return shutdown
    },
  }
  return {
    host,
    attached: attached as ReadonlySet<View>,
    attachments: attachments as readonly MdxExecutionPlacement[],
    holdNextStartup() {
      const started = gate<View>()
      const pause = hold()
      nextStartup = { started, pause }
      return { started: started.promise, finish: pause.resume }
    },
  }
}
