import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { BrowserWindow } from 'electron'
import { appBundleOf, isAppBundlePath, vaultRelPath } from '@holi/shared'
import { APP_MANIFEST_FILE, parseAppManifest, setManifestArchived } from '../shared/manifest'
import { APP_LOG_LEVELS, appLogEntries, appLogSinceLoad } from '../shared/store'
import {
  cap,
  CapabilityError,
  flagParam,
  noParams,
  paramsObject,
  refuseLinked,
  writeAtomic,
  pathParams,
  stringParam,
  pathUnderRoot,
  type PluginCtx,
  type AppDoor,
  type CapabilityContext,
} from '../../../main/plugin-api'
import {
  bundleAuthorship,
  commitLogin,
  manifestOf,
  type AppGrants,
  type BundleCommit,
} from './grants'
import { readAppLog, writeAppLog } from './log'
import { initAppOp, newAppPromptOp, openAppOp, type NewAppPromptResult } from './ops'
import { bundleStamp, type AppPreviews } from './previews'
import { storeCheck, storeDelete, storeGet, storeList, storePut } from './store'

function bundleOf(ctx: CapabilityContext, named: unknown): string {
  const bundle = ctx.bundle ?? (typeof named === 'string' ? named : '')
  if (!isAppBundlePath(bundle)) throw new CapabilityError('BAD_REQUEST', `not an app: ${bundle}`)
  return bundle
}

function bundleParam(p: Record<string, unknown>): string {
  const bundle = stringParam(p, 'bundle')
  if (!isAppBundlePath(bundle)) throw new CapabilityError('BAD_REQUEST', `not an app: ${bundle}`)
  return bundle
}

function storeParams(raw: unknown) {
  const p = paramsObject(raw)
  return { bundle: p.bundle, collection: stringParam(p, 'collection'), p }
}

function valueParam(value: unknown): unknown {
  if (typeof value !== 'string') return value
  try {
    return JSON.parse(value) as unknown
  } catch {
    throw new CapabilityError('BAD_REQUEST', 'value is not valid JSON')
  }
}

const compact = (value: unknown) => JSON.stringify(value)

export interface AppCapabilitiesDeps {
  events: Pick<PluginCtx, 'emit'>
  appDoor(): AppDoor
  grants: AppGrants
  previews: AppPreviews
  previewPlacements: Map<string, { generation: number; rect: PreviewRect | null }>
  capture(rect: PreviewRect, window: BrowserWindow, current: () => boolean): Promise<Buffer | null>
  issueFrameLease(
    bundle: string,
  ): Pick<import('../../../main/plugin-api').AppFrameLease, 'token' | 'nonce'>
  releaseFrameLease(token: string, bundle: string): boolean
  validateFrameLease?(
    token: string,
    nonce: string,
    bundle: string,
  ): import('../../../main/plugin-api').AppFrameLease | null
}

export interface PreviewRect {
  x: number
  y: number
  width: number
  height: number
}

export function previewRect(raw: unknown): PreviewRect {
  const r = raw !== null && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  const out: Record<string, number> = {}
  for (const key of ['x', 'y', 'width', 'height'] as const) {
    const v = r[key]
    if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > 20_000) {
      throw new CapabilityError('BAD_REQUEST', `rect.${key} must be a size in pixels`)
    }
    out[key] = Math.round(v)
  }
  if (out.width! < 16 || out.height! < 16) {
    throw new CapabilityError('BAD_REQUEST', 'the frame is too small to picture')
  }
  return out as unknown as PreviewRect
}

function finishedApps(files: readonly { path: string }[]): string[] {
  const has = new Set(files.map((f) => f.path))
  const bundles = new Set<string>()
  for (const { path } of files) {
    const bundle = appBundleOf(path)
    if (bundle !== null && path === `${bundle}/${APP_MANIFEST_FILE}`) bundles.add(bundle)
  }
  return [...bundles].filter((b) => has.has(`${b}/index.html`)).sort()
}

const readManifest = (root: string, bundle: string) =>
  readFile(join(root, vaultRelPath(`${bundle}/${APP_MANIFEST_FILE}`)), 'utf8').catch(() => null)

/** @public */
export const bundleArg = (root: string, path: string, platform = process.platform): string =>
  platform === 'win32' ? pathUnderRoot(root, path, platform) : path

export const appsCapabilities = (deps: AppCapabilitiesDeps) => ({
  'apps.frameLease': cap({
    doors: ['ui'],
    params: (raw) => ({ bundle: bundleParam(paramsObject(raw)) }),
    run: async (_ctx, { bundle }) => deps.issueFrameLease(bundle),
  }),
  'apps.frameLeaseValid': cap({
    doors: ['ui'],
    params: (raw) => {
      const p = paramsObject(raw)
      return {
        bundle: bundleParam(p),
        token: stringParam(p, 'token'),
        nonce: stringParam(p, 'nonce'),
      }
    },
    run: async (ctx, { bundle, token, nonce }) => {
      const lease = deps.validateFrameLease?.(token, nonce, bundle) ?? null
      return lease !== null && lease.remote === ctx.remote && lease.root === ctx.root
    },
  }),
  'apps.releaseFrameLease': cap({
    doors: ['ui'],
    params: (raw) => {
      const p = paramsObject(raw)
      return { bundle: bundleParam(p), token: stringParam(p, 'token') }
    },
    run: async (_ctx, { bundle, token }) => deps.releaseFrameLease(token, bundle),
  }),
  'apps.call': cap({
    doors: ['ui'],
    params: (raw) => {
      const p = paramsObject(raw)
      return {
        bundle: bundleParam(p),
        method: stringParam(p, 'method'),
        params: p.params,
        token: stringParam(p, 'token'),
        nonce: stringParam(p, 'nonce'),
      }
    },
    run: async (ctx, { bundle, method, params, token, nonce }) => {
      const lease = deps.validateFrameLease?.(token, nonce, bundle) ?? null
      if (lease === null || lease.remote !== ctx.remote || lease.root !== ctx.root) {
        throw new CapabilityError('FORBIDDEN', 'app document lease is no longer valid')
      }
      const valid = () => lease.valid(lease.window)
      if (!valid()) throw new CapabilityError('FORBIDDEN', 'app document lease is no longer valid')
      return (await deps.appDoor().call(ctx.remote, bundle, method, params, valid)).value
    },
  }),

  'apps.grants': cap({
    doors: ['ui'],
    params: (raw) => ({ bundle: bundleParam(paramsObject(raw)) }),
    run: async (ctx, { bundle }) => {
      const status = await deps.grants.status(ctx.remote, ctx.root, bundle)
      if (!status.affordances.some((a) => !a.granted)) {
        return { ...status, reasons: {}, added: null, lastChange: null }
      }
      const reasons = (await manifestOf(ctx.root, bundle))?.allowReasons ?? {}
      const { added, last } = await bundleAuthorship(ctx.root, bundle)
      const logins = (await ctx.core.members().catch(() => [])).map((m) => m.login)
      const withLogin = (c: BundleCommit | null) =>
        c === null ? null : { ...c, login: commitLogin(c, logins) }
      return { ...status, reasons, added: withLogin(added), lastChange: withLogin(last) }
    },
  }),

  'apps.describe': cap({
    doors: ['ui'],
    params: (raw) => ({ bundle: bundleParam(paramsObject(raw)) }),
    run: async (ctx, { bundle }) => ({
      description: (await manifestOf(ctx.root, bundle))?.description ?? null,
    }),
  }),

  'apps.archived': cap({
    doors: ['ui'],
    params: noParams,
    run: async (ctx) => {
      const bundles = finishedApps((await ctx.snapshot()).files)
      const archived = await Promise.all(
        bundles.map(async (bundle) => {
          const text = await readManifest(ctx.root, bundle)
          return text !== null && parseAppManifest(text)?.archived === true
        }),
      )
      return { bundles: bundles.filter((_, i) => archived[i]) }
    },
  }),

  'apps.archive': cap({
    doors: ['ui'],
    writes: true,
    params: (raw) => {
      const p = paramsObject(raw)
      return { bundle: bundleParam(p), archived: flagParam(p, 'archived') }
    },
    run: async (ctx, { bundle, archived }) => {
      await refuseLinked(ctx.root, vaultRelPath(`${bundle}/${APP_MANIFEST_FILE}`))
      const text = await readManifest(ctx.root, bundle)
      if (text === null)
        throw new CapabilityError('NOT_FOUND', `${bundle} has no ${APP_MANIFEST_FILE}`)
      const next = setManifestArchived(text, archived)
      if (next === null) {
        throw new CapabilityError('BAD_REQUEST', `${bundle}/${APP_MANIFEST_FILE} is not a mapping`)
      }
      if (next !== text) {
        await writeAtomic(ctx.root, vaultRelPath(`${bundle}/${APP_MANIFEST_FILE}`), next)
      }
      return { archived }
    },
  }),

  'apps.preview': cap({
    doors: ['ui'],
    params: (raw) => ({ bundle: bundleParam(paramsObject(raw)) }),
    run: async (ctx, { bundle }) => ({
      dataUrl: await deps.previews.read(ctx.remote, ctx.root, bundle),
    }),
  }),

  'apps.capturePreview': cap({
    doors: ['ui'],
    params: (raw) => {
      const p = paramsObject(raw)
      return {
        bundle: bundleParam(p),
        rect: previewRect(p.rect),
        token: stringParam(p, 'token'),
        nonce: stringParam(p, 'nonce'),
        generation:
          typeof p.generation === 'number' &&
          Number.isSafeInteger(p.generation) &&
          p.generation >= 0
            ? p.generation
            : 0,
      }
    },
    run: async (ctx, { bundle, rect, token, nonce, generation }) => {
      const lease = deps.validateFrameLease?.(token, nonce, bundle) ?? null
      if (lease === null || lease.remote !== ctx.remote || lease.root !== ctx.root) {
        return { saved: false }
      }
      const placementKey = `${ctx.remote}\0${bundle}\0${token}`
      const matches = () => {
        const placement = deps.previewPlacements.get(placementKey)
        return (
          placement !== undefined &&
          placement.generation === generation &&
          placement.rect !== null &&
          JSON.stringify(placement.rect) === JSON.stringify(rect)
        )
      }
      const current = () => lease.valid(lease.window) && matches()
      if (!current()) return { saved: false }
      const revision = deps.previews.revision(ctx.remote, bundle)
      const expectedStamp = await bundleStamp(ctx.root, bundle)
      if (!current()) return { saved: false }
      const jpeg = await deps.capture(rect, lease.window, current)
      if (!current() || jpeg === null) return { saved: false }
      const saved = await deps.previews.save(
        ctx.remote,
        ctx.root,
        bundle,
        jpeg,
        current,
        revision,
        expectedStamp,
      )
      return { saved: saved && current() }
    },
  }),

  'apps.forgetPreview': cap({
    doors: ['ui'],
    params: (raw) => ({ bundle: bundleParam(paramsObject(raw)) }),
    run: async (ctx, { bundle }) => {
      await deps.previews.forget(ctx.remote, bundle)
      return true
    },
  }),

  'apps.grant': cap({
    doors: ['ui'],
    params: (raw) => {
      const p = paramsObject(raw)
      const affordances = p.affordances
      if (!Array.isArray(affordances) || !affordances.every((a) => typeof a === 'string')) {
        throw new CapabilityError('BAD_REQUEST', 'affordances must be strings')
      }
      return {
        bundle: bundleParam(p),
        codeHash: stringParam(p, 'codeHash'),
        affordances: affordances as string[],
      }
    },
    run: (ctx, { bundle, affordances, codeHash }) =>
      deps.grants.grant(ctx.remote, ctx.root, bundle, affordances, codeHash),
  }),

  'apps.log': cap({
    doors: ['ui'],
    params: (raw) => {
      const p = paramsObject(raw)
      const level = APP_LOG_LEVELS.find((l) => l === p.level)
      if (level === undefined) throw new CapabilityError('BAD_REQUEST', 'not a log entry')
      return {
        bundle: bundleParam(p),
        level,
        text: typeof p.text === 'string' ? p.text : '',
        token: stringParam(p, 'token'),
        nonce: stringParam(p, 'nonce'),
      }
    },
    run: async (ctx, { bundle, level, text, token, nonce }) => {
      const lease = deps.validateFrameLease?.(token, nonce, bundle) ?? null
      if (lease === null || lease.remote !== ctx.remote || lease.root !== ctx.root) return false
      const current = () => lease.valid(lease.window)
      if (!current()) return false
      await writeAppLog(ctx.root, bundle, { level, text }, undefined, current)
      return current()
    },
  }),

  'apps.commands': cap({
    doors: ['ui'],
    params: (raw) => {
      const bundles = paramsObject(raw).bundles
      if (!Array.isArray(bundles) || !bundles.every((b) => typeof b === 'string')) {
        throw new CapabilityError('BAD_REQUEST', 'bundles must be strings')
      }
      return { bundles: (bundles as string[]).filter(isAppBundlePath) }
    },
    run: async (ctx, { bundles }) => {
      const each = await Promise.all(
        bundles.map(async (bundle) => {
          const commands = (await manifestOf(ctx.root, bundle))?.commands ?? {}
          return Object.entries(commands).map(([name, spec]) => ({
            bundle,
            name,
            ...(spec.description === undefined ? {} : { description: spec.description }),
          }))
        }),
      )
      return each.flat()
    },
  }),

  'apps.open': cap({
    doors: ['cli'],
    cli: {
      args: ['path'],
      summary: 'open a finished app in a tab, or reload it if it is already open',
    },
    params: pathParams,
    run: async (ctx, { path }) => {
      const result = await openAppOp(ctx.root, bundleArg(ctx.root, path))
      if (!result.ok) throw new CapabilityError('BAD_REQUEST', result.error)
      deps.events.emit(ctx.remote, 'open', { bundle: result.bundle })
      return { bundle: result.bundle }
    },
    text: ({ bundle }) => `opened ${bundle}`,
  }),

  'apps.console': cap({
    doors: ['cli'],
    cli: {
      args: ['path'],
      flags: ['all'],
      summary: "an app's console and errors since it last loaded (--all: the last day)",
    },
    params: (raw) => {
      const p = paramsObject(raw)
      const named = stringParam(p, 'path').replace(/\/+$/, '')
      let path: string
      try {
        path = vaultRelPath(named)
      } catch (err) {
        throw new CapabilityError('BAD_REQUEST', (err as Error).message)
      }
      if (!isAppBundlePath(path)) throw new CapabilityError('BAD_REQUEST', `not an app: ${path}`)
      return { bundle: path, all: p.all === true || p.all === 'true' }
    },
    run: async (ctx, { bundle, all }) => {
      const log = await readAppLog(ctx.root, bundle)
      return { bundle, entries: all ? appLogEntries(log) : appLogSinceLoad(log) }
    },
    text: ({ bundle, entries }) =>
      entries.length === 0 ? `nothing in ${bundle}'s log` : entries.join('\n'),
  }),

  'apps.newPrompt': cap({
    doors: ['ui'],
    params: (raw) => {
      const p = paramsObject(raw)
      const text = (key: string): string => {
        const value = p[key]
        if (typeof value !== 'string') throw new CapabilityError('BAD_REQUEST', `${key} is text`)
        return value
      }
      return { parent: text('parent'), ask: text('ask') }
    },
    run: (ctx, args): Promise<NewAppPromptResult> => newAppPromptOp(ctx.root, args),
  }),

  'apps.init': cap({
    doors: ['ui', 'cli'],
    cli: { args: ['path'], summary: 'scaffold <path>, a folder ending in .app' },
    writes: true,
    params: pathParams,
    run: async (ctx, { path }) => {
      const result = await initAppOp(ctx.root, bundleArg(ctx.root, path))
      if (!result.ok) throw new CapabilityError('BAD_REQUEST', result.error)
      return { created: result.created }
    },
    text: ({ created }) =>
      created.length === 0 ? 'nothing to create' : created.map((p) => `created ${p}`).join('\n'),
  }),
})

export type AppsCapabilities = ReturnType<typeof appsCapabilities>

export const storeCapabilities = () => ({
  'store.list': cap({
    doors: ['app', 'cli'],
    cli: { args: ['bundle', 'collection'], summary: "an app's records, one per line" },
    params: storeParams,
    run: (ctx, { bundle, collection }) => storeList(ctx.root, bundleOf(ctx, bundle), collection),
    text: ({ records, skipped }) =>
      [
        ...records.map((r) => `${r.id}  ${compact(r.value)}`),
        ...skipped.map((name) => `skipped: ${name}`),
      ].join('\n'),
  }),

  'store.get': cap({
    doors: ['app', 'cli'],
    cli: { args: ['bundle', 'collection', 'id'], summary: 'one record' },
    params: (raw) => {
      const base = storeParams(raw)
      return { ...base, id: stringParam(base.p, 'id') }
    },
    run: (ctx, { bundle, collection, id }) =>
      storeGet(ctx.root, bundleOf(ctx, bundle), collection, id),
  }),

  'store.put': cap({
    doors: ['app', 'cli'],
    cli: {
      args: ['bundle', 'collection', 'value', 'id?'],
      summary: 'write a record, checked against its schema; prints its id',
    },
    writes: true,
    params: (raw) => {
      const base = storeParams(raw)
      const id = base.p.id
      if (id !== undefined && typeof id !== 'string') {
        throw new CapabilityError('BAD_REQUEST', 'id must be a string')
      }
      return { ...base, id: id === '' ? undefined : id, value: valueParam(base.p.value) }
    },
    run: (ctx, { bundle, collection, id, value }) =>
      storePut(ctx.root, bundleOf(ctx, bundle), collection, id, value, ctx.assertCurrent),
    text: (id) => id,
  }),

  'store.delete': cap({
    doors: ['app', 'cli'],
    cli: { args: ['bundle', 'collection', 'id'], summary: 'delete a record' },
    writes: true,
    params: (raw) => {
      const base = storeParams(raw)
      return { ...base, id: stringParam(base.p, 'id') }
    },
    run: (ctx, { bundle, collection, id }) =>
      storeDelete(ctx.root, bundleOf(ctx, bundle), collection, id, ctx.assertCurrent),
    text: (deleted) => (deleted ? 'deleted' : 'no such record'),
  }),

  'store.check': cap({
    doors: ['cli'],
    cli: { args: ['path'], summary: 'problems with a data file you wrote by hand' },
    params: pathParams,
    run: async (ctx, { path }) => {
      const rel = pathUnderRoot(ctx.root, path)
      const bundle = appBundleOf(rel)
      if (bundle === null) throw new CapabilityError('BAD_REQUEST', `not inside an app: ${path}`)
      return storeCheck(ctx.root, bundle, rel.slice(bundle.length + 1))
    },
    text: (problems) => problems.join('\n'),
  }),
})
