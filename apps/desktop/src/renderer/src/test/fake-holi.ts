import type { VaultSnapshot } from '@holi/shared'
import type { SyncState } from '../../../main/vault/active-vault'
import type { HeldBackFile } from '../../../main/vault/large-files'
import type { TrpcEnvelope, TrpcOpWire } from '@/lib/ipc-link'

type OpenRequest = {
  remote: string
  path: string
  heading?: string
  kind?: 'directory'
  focus?: boolean
  requestId?: string
  provenance?: 'displayed-only' | 'user'
}

type NavigationRequest = {
  remote: string
  plugin: string
  name: string
  payload: unknown
  provenance?: 'displayed-only' | 'user'
}

export interface FakeHoli {
  calls: { path: string; input: unknown }[]
  pushSnapshot(remote: string, snapshot: VaultSnapshot): void
  pushSyncState(remote: string, state: SyncState): void
  pushHeldBack(remote: string, files: HeldBackFile[]): void
  pushCommitted(remote: string, paths: string[] | null): void
  pushOpen(request: OpenRequest): void
  pushNavigate(request: NavigationRequest): void
  pushLocate(request: { id: string; remote: string; path: string }): void
  opened: { id: string; error?: string }[]
  setOpenAdmission(handler: (id: string) => Promise<boolean>): void
  located: { id: string; error?: string; rect?: unknown }[]
  pushPluginEvent(id: string, event: { remote: string; name: string; payload: unknown }): void
  pluginSent: { id: string; event: unknown }[]
  requestFlush(): Promise<void>
  restore(): void
}

export function installFakeHoli(handle: (op: TrpcOpWire) => unknown = () => undefined): FakeHoli {
  const calls: { path: string; input: unknown }[] = []
  const snapshotSubs = new Set<(s: { remote: string; snapshot: VaultSnapshot }) => void>()
  const syncSubs = new Set<(s: { remote: string; state: SyncState }) => void>()
  const heldBackSubs = new Set<(f: { remote: string; files: HeldBackFile[] }) => void>()
  const committedSubs = new Set<(p: { remote: string; paths: string[] | null }) => void>()
  const flushSubs = new Set<(request: { id: string }) => void>()
  const openSubs = new Set<(p: OpenRequest) => void>()
  const navigateSubs = new Set<(p: NavigationRequest) => void>()
  const locateSubs = new Set<(p: { id: string; remote: string; path: string }) => void>()
  const opened: { id: string; error?: string }[] = []
  const located: { id: string; error?: string; rect?: unknown }[] = []
  const pluginSubs = new Map<string, Set<(e: unknown) => void>>()
  const pluginSent: { id: string; event: unknown }[] = []
  const testOnboardingSubs = new Set<() => void>()
  const menuCommandSubs = new Set<(id: string) => void>()
  let onFlushed: ((id: string, error?: string) => void) | null = null
  let flushSequence = 0
  let openAdmission = async (_id: string) => true

  const subscribe =
    <T>(subs: Set<(v: T) => void>) =>
    (cb: (v: T) => void) => {
      subs.add(cb)
      return () => void subs.delete(cb)
    }

  const holi = {
    async trpc(op: TrpcOpWire): Promise<TrpcEnvelope> {
      calls.push({ path: op.path, input: op.input })
      try {
        return { ok: true, data: await handle(op) }
      } catch (err) {
        return { ok: false, message: err instanceof Error ? err.message : String(err) }
      }
    },
    vault: {
      onSnapshot: subscribe(snapshotSubs),
      onSyncState: subscribe(syncSubs),
      onHeldBack: subscribe(heldBackSubs),
      onCommitted: subscribe(committedSubs),
      onCommitAuthors: subscribe(new Set<(event: { remote: string }) => void>()),
      onSkillsUpdated: subscribe(new Set<(n: unknown) => void>()),
      onFlushRequest: subscribe(flushSubs),
      onFlushCancelled: subscribe(new Set<(request: { id: string }) => void>()),
      flushDone: (id: string, error?: string) => onFlushed?.(id, error),
      onOpen: subscribe(openSubs),
      onNavigate: subscribe(navigateSubs),
      openReady: () => {},
      canOpen: (id: string) => openAdmission(id),
      openDone: (id: string, error?: string) => void opened.push({ id, error }),
      onLocate: subscribe(locateSubs),
      located: (answer: { id: string; error?: string; rect?: unknown }) =>
        void located.push(answer),
    },
    plugin: {
      on: (id: string, cb: (e: unknown) => void) => {
        let subs = pluginSubs.get(id)
        if (subs === undefined) pluginSubs.set(id, (subs = new Set()))
        return subscribe(subs)(cb)
      },
      send: (id: string, event: unknown) => void pluginSent.push({ id, event }),
    },
    dev: {
      onTestOnboarding: subscribe(testOnboardingSubs),
    },
    menu: {
      onCommand: subscribe(menuCommandSubs),
    },
    openExternal: async () => {},
  }

  const priorWindow = (globalThis as Record<string, unknown>).window
  const jsdom = typeof document !== 'undefined' && priorWindow !== undefined
  const priorHoli = jsdom ? (priorWindow as Record<string, unknown>).holi : undefined
  if (jsdom) (priorWindow as Record<string, unknown>).holi = holi
  else
    (globalThis as Record<string, unknown>).window = {
      ...((priorWindow ?? {}) as Record<string, unknown>),
      holi,
    }

  return {
    calls,
    opened,
    setOpenAdmission: (handler) => {
      openAdmission = handler
    },
    located,
    pushLocate: (request) => {
      for (const cb of locateSubs) cb(request)
    },
    pushSnapshot: (remote, snapshot) => {
      for (const cb of snapshotSubs) cb({ remote, snapshot })
    },
    pushSyncState: (remote, state) => {
      for (const cb of syncSubs) cb({ remote, state })
    },
    pushHeldBack: (remote, files) => {
      for (const cb of heldBackSubs) cb({ remote, files })
    },
    pushCommitted: (remote, paths) => {
      for (const cb of committedSubs) cb({ remote, paths })
    },
    pushOpen: (request) => {
      for (const cb of openSubs) cb(request)
    },
    pushNavigate: (request) => {
      for (const cb of navigateSubs) cb(request)
    },
    pushPluginEvent: (id, event) => {
      for (const cb of pluginSubs.get(id) ?? []) cb(event)
    },
    pluginSent,
    requestFlush: () =>
      new Promise<void>((resolve, reject) => {
        const id = `fake-${++flushSequence}`
        onFlushed = (ackId, error) => {
          if (ackId !== id) return
          if (error === undefined) resolve()
          else reject(new Error(error))
        }
        for (const cb of flushSubs) cb({ id })
      }),
    restore() {
      if (jsdom) (priorWindow as Record<string, unknown>).holi = priorHoli
      else if (priorWindow === undefined) delete (globalThis as Record<string, unknown>).window
      else (globalThis as Record<string, unknown>).window = priorWindow
    },
  }
}
