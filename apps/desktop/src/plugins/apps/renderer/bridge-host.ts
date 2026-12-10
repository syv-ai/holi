import { isSurfaceName, shownPathOrNull } from '@holi/shared'
import { APP_METHODS, type AppMethod, type AppResponse } from '../shared/bridge'
import {
  openPathAtom,
  openSurfaceAtom,
  openTabAtom,
  snapshotAtom,
  surfacesAtom,
  type PluginStore,
} from '@/plugin-api'
import { APP_LOG_LEVELS } from '../shared/store'
import { appsCap } from './apps-cap'

function isAppMethod(value: unknown): value is AppMethod {
  return typeof value === 'string' && (APP_METHODS as readonly string[]).includes(value)
}

function fieldOf(params: unknown, key: 'target'): string | null {
  if (params === null || typeof params !== 'object') return null
  const value = (params as Record<string, unknown>)[key]
  return typeof value === 'string' ? value : null
}

export function openTarget(store: PluginStore, params: unknown): { ok: true } {
  const target = fieldOf(params, 'target')
  if (target === null) throw new Error('open needs a path or a view')
  if (target === 'mail') {
    store.set(openTabAtom, { kind: 'app', id: 'mail' })
    return { ok: true }
  }
  if (target === 'agenda' || target === 'calendar') {
    store.set(openTabAtom, { kind: 'app', id: 'calendar' })
    return { ok: true }
  }
  if (store.get(surfacesAtom).has(target)) {
    store.set(openSurfaceAtom, target)
    return { ok: true }
  }
  const snapshot = store.get(snapshotAtom)
  const isFile = [...snapshot.docs, ...snapshot.files].some((f) => f.path === target)
  if (isSurfaceName(target) && !isFile) throw new Error(`no such view: ${target}`)
  const path = shownPathOrNull(target)
  if (path === null) throw new Error(`may not open ${target}`)
  store.set(openPathAtom, path, 'preview')
  return { ok: true }
}

async function answerCall(
  store: PluginStore,
  remote: string | null,
  bundle: string,
  method: AppMethod,
  params: unknown,
  token: string,
  nonce: string,
  current: () => boolean,
  authorize: () => Promise<boolean>,
): Promise<unknown> {
  if (remote === null) throw new Error('no vault is open')
  if (!(await authorize()) || !current()) throw new Error('app document lease is no longer valid')
  if (method === 'open') return openTarget(store, params)
  return await appsCap.call(remote, { bundle, method, params, token, nonce })
}

export function hostBridgeMessage(
  data: unknown,
  ctx: {
    store: PluginStore
    remote: string | null
    bundle: string
    token: string
    nonce: string
    current: () => boolean
    authorize: () => Promise<boolean>
    reply: (response: AppResponse) => void
  },
): boolean {
  const { store, remote, bundle, token, nonce, current, reply } = ctx
  if (data === null || typeof data !== 'object') return false
  const msg = data as {
    id?: unknown
    method?: unknown
    params?: unknown
    log?: { level?: unknown; text?: unknown }
    nonce?: unknown
  }
  if (msg.nonce !== nonce || !current()) return false
  if (typeof msg.log === 'object' && msg.log !== null) {
    const { text } = msg.log
    const level = APP_LOG_LEVELS.find((l) => l !== 'load' && l === msg.log?.level)
    if (remote !== null && level !== undefined && typeof text === 'string') {
      appsCap.log(remote, { bundle, level, text, token, nonce }).catch(() => {})
    }
    return true
  }
  if (typeof msg.id !== 'string') return false
  const id = msg.id
  if (!isAppMethod(msg.method)) {
    reply({ nonce, id, ok: false, error: `no such method: ${String(msg.method)}` })
    return true
  }
  answerCall(
    store,
    remote,
    bundle,
    msg.method,
    msg.params,
    token,
    nonce,
    current,
    ctx.authorize,
  ).then(
    async (value) => {
      if (!(await ctx.authorize()) || !current()) return
      reply({ nonce, id, ok: true, value })
    },
    async (err: unknown) => {
      if (!(await ctx.authorize()) || !current()) return
      const code = refusalCodeOf(err)
      reply({ nonce, id, ok: false, error: (err as Error).message, ...(code ? { code } : {}) })
    },
  )
  return true
}

function refusalCodeOf(err: unknown): string | null {
  const data = (err as { data?: { code?: unknown } } | null)?.data
  return typeof data?.code === 'string' ? data.code : null
}
