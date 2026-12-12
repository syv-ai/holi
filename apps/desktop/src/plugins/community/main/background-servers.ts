import { UnconfirmedOwnedProgramError } from '../../../main/plugin-api'
import type { PluginRow } from './capabilities'
import type { serverAuthorization } from './server-authorization'
import type { ServerState } from './supervisor'

type Servers = ReturnType<typeof serverAuthorization>
type Intent = {
  fingerprint: string
  controller: AbortController
  lease?: string
  failure?: string
  pending?: Promise<unknown>
}

export function createBackgroundServers(deps: {
  servers: Servers
  context: Parameters<Servers['sidebarAcquire']>[0]
  changed(): void
}) {
  const intents = new Map<string, Intent>()
  const cleanupFailures = new Map<string, UnconfirmedOwnedProgramError>()
  const cleanupFailure = (id: string, error: unknown) => {
    if (error instanceof UnconfirmedOwnedProgramError) {
      cleanupFailures.set(id, error)
      deps.changed()
    }
  }
  const pending = new Set<Promise<unknown>>()
  let closed = false
  let revision = 0
  let disposal: Promise<void> | undefined
  const track = <T>(task: Promise<T>): Promise<T> => {
    pending.add(task)
    void task.finally(() => pending.delete(task)).catch(() => {})
    return task
  }
  const release = async (id: string, intent: Intent) => {
    if (!intent.lease) return
    const lease = intent.lease
    try {
      await deps.servers.release(lease)
      if (intent.lease === lease) intent.lease = undefined
    } catch (error) {
      cleanupFailure(id, error)
      throw error
    }
  }
  const retire = (id: string, intent: Intent) => {
    if (intents.get(id) === intent) intents.delete(id)
    intent.controller.abort()
    return track(Promise.resolve().then(() => release(id, intent)))
  }
  const start = (id: string, intent: Intent) => {
    intents.set(id, intent)
    intent.pending = track(
      (async () => {
        try {
          const acquired = await deps.servers.backgroundAcquire(
            deps.context,
            id,
            intent.controller.signal,
          )
          intent.lease = acquired.lease
          if (closed || intent.controller.signal.aborted || intents.get(id) !== intent)
            await release(id, intent)
          else {
            intent.failure = undefined
            deps.changed()
          }
        } catch (error) {
          cleanupFailure(id, error)
          if (!closed && !intent.controller.signal.aborted && intents.get(id) === intent) {
            intent.failure = `Background sidebar server: ${error instanceof Error ? error.message : String(error)}`
            deps.changed()
          }
        }
      })(),
    )
  }
  const reconcile = async (options: { retry?: string; admit?: boolean } = {}) => {
    const generation = ++revision
    if (closed) return
    const { intents: desired, failures } = await deps.servers.reconcileSidebars(deps.context)
    for (const { id, error } of failures) cleanupFailure(id, error)
    if (closed || generation !== revision) return
    const retiring = []
    for (const [id, intent] of intents) {
      if (
        !desired.some((next) => next.id === id && next.fingerprint === intent.fingerprint) ||
        (id === options.retry && intent.failure)
      )
        retiring.push(retire(id, intent))
    }
    await Promise.all(retiring)
    if (closed || generation !== revision || options.admit === false) return
    for (const next of desired) {
      if (intents.has(next.id) || failures.some((failure) => failure.id === next.id)) continue
      const intent = { fingerprint: next.fingerprint, controller: new AbortController() }
      if (next.error) {
        intents.set(next.id, { ...intent, failure: `Background sidebar server: ${next.error}` })
        deps.changed()
      } else start(next.id, intent)
    }
  }
  return {
    reconcile,
    async retry(id: string) {
      await reconcile({ retry: id })
      await intents.get(id)?.pending
    },
    project(row: PluginRow): PluginRow {
      const failure = cleanupFailures.get(row.id)?.message ?? intents.get(row.id)?.failure
      return failure && row.check?.ok !== false
        ? { ...row, check: { ok: false, hint: failure } }
        : row
    },
    observe(id: string, state: ServerState) {
      const intent = intents.get(id)
      if (!intent || closed) return
      if (state.state !== 'failed' && state.state !== 'exited') return
      if (state.message === 'server stopped because its installation changed') {
        void retire(id, intent).catch((error) => cleanupFailure(id, error))
        return
      }
      intent.failure = `Background sidebar server: ${state.message}`
      void track(release(id, intent)).catch(() => {})
      deps.changed()
    },
    dispose() {
      if (disposal) return disposal
      closed = true
      revision++
      const stops = []
      for (const [id, intent] of intents) {
        intent.controller.abort()
        stops.push(deps.servers.stopSidebar(deps.context, id))
        stops.push(retire(id, intent))
      }
      disposal = (async () => {
        const results = await Promise.allSettled([...stops, ...pending])
        for (const result of results) if (result.status === 'rejected') throw result.reason
        for (const failure of cleanupFailures.values()) throw failure
      })()
      return disposal
    },
  }
}
