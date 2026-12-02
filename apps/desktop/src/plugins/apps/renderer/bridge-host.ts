/**
 * The renderer's end of an app's bridge: what answers a frame that holds an
 * app's code. `AppFrame` is one such frame, and a slash command's hidden frame
 * (`commands.ts`) is another; both answer through this, so an app's code is
 * told the same things wherever it runs.
 *
 * Identity is the caller's job: it hands over only messages whose
 * `event.source` is the frame it mounted, and it names the bundle it mounted.
 * What a call may reach is decided in main (`apps.call`).
 */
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

/** A string field out of a call's params, or null when there isn't one. */
function fieldOf(params: unknown, key: 'target'): string | null {
  if (params === null || typeof params !== 'object') return null
  const value = (params as Record<string, unknown>)[key]
  return typeof value === 'string' ? value : null
}

/**
 * `holi.open(target)`: a registered view by name wins over a file of the same
 * name; else a vault file, or an app's bundle as that app. `open` is the one
 * call only this process can answer. A file is one a person may be shown
 * (`shownPathOrNull`), as `holi docs open` is held to: never this machine's
 * state or a secret file, whose tab would put them on screen for the app.
 */
export function openTarget(store: PluginStore, params: unknown): { ok: true } {
  const target = fieldOf(params, 'target')
  if (target === null) throw new Error('open needs a path or a view')
  // Mail and Calendar are Google's sidebar apps, not surfaces. `agenda` was the
  // old Calendar entry: kept as an alias for existing vault apps and slash
  // commands, it opens the same Calendar app tab.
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
  // A bare name that is no view and no file at the vault's root is a view
  // this vault does not have, such as one whose plugin is off.
  const snapshot = store.get(snapshotAtom)
  const isFile = [...snapshot.docs, ...snapshot.files].some((f) => f.path === target)
  if (isSurfaceName(target) && !isFile) throw new Error(`no such view: ${target}`)
  const path = shownPathOrNull(target)
  if (path === null) throw new Error(`may not open ${target}`)
  // An app's bundle is a folder: it opens as the app, not as a file.
  store.set(openPathAtom, path, 'preview')
  return { ok: true }
}

/** One bridge call from `bundle`'s code, answered: `open` here, every other
 *  method by main through the app door. */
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

/**
 * A message from `bundle`'s frame: a line for its log, or a bridge call,
 * answered through `reply`. False when it was neither, so the caller can look
 * for messages of its own.
 */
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
  // A line for the app's log: no answer, and a failure to write it is not
  // the app's to hear about. Main checks it again, with the bundle. Never
  // a `load` line, which is `AppFrame`'s own, so an app cannot move where
  // `holi apps console` starts reading.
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
    // Refused as a value rather than dropped: an app that asked for
    // something that does not exist should be able to say so, and a call
    // that never answers is indistinguishable from Holi having hung.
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

/** tRPC's verdict, as `ipcLink` rebuilt it onto `err.data.code`. */
function refusalCodeOf(err: unknown): string | null {
  const data = (err as { data?: { code?: unknown } } | null)?.data
  return typeof data?.code === 'string' ? data.code : null
}
