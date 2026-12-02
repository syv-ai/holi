/**
 * A `window.holi` that a node-environment test can drive.
 *
 * The renderer's state layer is worth testing and its components are not — the
 * suite has no DOM, and every renderer test in this repo is logic extracted out
 * of a component into a module. What those modules all touch is the one seam,
 * so faking the seam is what makes them reachable.
 *
 * Deliberately NOT a mock of tRPC. The real `lib/trpc.ts` client and the real
 * `ipcLink` run on top of this: the envelope contract between them
 * (`{ok:true,data}` / `{ok:false,message}`) is exactly the kind of thing that a
 * mocked client would paper over, and it crosses a process boundary in
 * production where nobody can see it fail.
 */
import type { VaultSnapshot } from '@holi/shared'
import type { SyncState } from '../../../main/vault/active-vault'
import type { HeldBackFile } from '../../../main/vault/large-files'
import type { TrpcEnvelope, TrpcOpWire } from '@/lib/ipc-link'

export interface FakeHoli {
  /** Every op that reached the seam, in order. */
  calls: { path: string; input: unknown }[]
  pushSnapshot(remote: string, snapshot: VaultSnapshot): void
  pushSyncState(remote: string, state: SyncState): void
  pushHeldBack(remote: string, files: HeldBackFile[]): void
  pushCommitted(remote: string, paths: string[] | null): void
  pushUnread(remote: string, paths: string[]): void
  pushOpen(request: { remote: string; path: string; heading?: string; kind?: 'directory' }): void
  pushNavigate(request: { remote: string; plugin: string; name: string; payload: unknown }): void
  /** Main emitting `name` for the plugin `id`. */
  pushPluginEvent(id: string, event: { remote: string; name: string; payload: unknown }): void
  /** What the renderer sent each plugin's main side, in order. */
  pluginSent: { id: string; event: unknown }[]
  /** Fire `onFlushRequest` and resolve once the renderer calls `flushDone()`. */
  requestFlush(): Promise<void>
  restore(): void
}

/**
 * `handle` returns the `data` half of a successful envelope, or throws to
 * produce a failed one — which is how a procedure refuses in production, so a
 * test that wants a NOT_FOUND writes a throw rather than assembling a wire
 * shape by hand.
 */
export function installFakeHoli(handle: (op: TrpcOpWire) => unknown = () => undefined): FakeHoli {
  const calls: { path: string; input: unknown }[] = []
  const snapshotSubs = new Set<(s: { remote: string; snapshot: VaultSnapshot }) => void>()
  const syncSubs = new Set<(s: { remote: string; state: SyncState }) => void>()
  const heldBackSubs = new Set<(f: { remote: string; files: HeldBackFile[] }) => void>()
  const committedSubs = new Set<(p: { remote: string; paths: string[] | null }) => void>()
  const unreadSubs = new Set<(e: { remote: string; paths: string[] }) => void>()
  const flushSubs = new Set<(request: { id: string }) => void>()
  const openSubs = new Set<
    (p: {
      remote: string
      path: string
      heading?: string
      focus?: boolean
      kind?: 'directory'
    }) => void
  >()
  const navigateSubs = new Set<
    (p: { remote: string; plugin: string; name: string; payload: unknown }) => void
  >()
  const pluginSubs = new Map<string, Set<(e: unknown) => void>>()
  const pluginSent: { id: string; event: unknown }[] = []
  const testOnboardingSubs = new Set<() => void>()
  const menuCommandSubs = new Set<(id: string) => void>()
  let onFlushed: ((id: string, error?: string) => void) | null = null
  let flushSequence = 0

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
      onUnread: subscribe(unreadSubs),
      // Never fires here: present for the activity feed, which subscribes.
      onCommitAuthors: subscribe(new Set<(event: { remote: string }) => void>()),
      // Never fires here: present for the skills watch, which subscribes.
      onSkillsUpdated: subscribe(new Set<(n: unknown) => void>()),
      onFlushRequest: subscribe(flushSubs),
      onFlushCancelled: subscribe(new Set<(request: { id: string }) => void>()),
      flushDone: (id: string, error?: string) => onFlushed?.(id, error),
      onOpen: subscribe(openSubs),
      onNavigate: subscribe(navigateSubs),
      openReady: () => {},
      onLocate: subscribe(new Set<(r: { id: string; path: string }) => void>()),
      located: () => {},
    },
    plugin: {
      on: (id: string, cb: (e: unknown) => void) => {
        let subs = pluginSubs.get(id)
        if (subs === undefined) pluginSubs.set(id, (subs = new Set()))
        return subscribe(subs)(cb)
      },
      send: (id: string, event: unknown) => void pluginSent.push({ id, event }),
    },
    // Dev-menu channel. Never fires here; present so anything that subscribes
    // (App does, unconditionally) does not trip over an absent namespace —
    // typecheck cannot catch that, because this fake is not typed to
    // `window.holi`.
    dev: {
      onTestOnboarding: subscribe(testOnboardingSubs),
    },
    // The menu's command ids. Same story: the shell subscribes unconditionally.
    menu: {
      onCommand: subscribe(menuCommandSubs),
    },
    openExternal: async () => {},
  }

  // There is no `window` in `environment: 'node'` — this creates one rather
  // than decorating one. jsdom's is decorated, so a rendered component keeps
  // its document.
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
    pushUnread: (remote, paths) => {
      for (const cb of unreadSubs) cb({ remote, paths })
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
      // Actually removed, not left behind. A leaked fake makes the NEXT test
      // file talk to a seam that is not there, and the failure surfaces
      // somewhere unrelated.
      if (jsdom) (priorWindow as Record<string, unknown>).holi = priorHoli
      else if (priorWindow === undefined) delete (globalThis as Record<string, unknown>).window
      else (globalThis as Record<string, unknown>).window = priorWindow
    },
  }
}
