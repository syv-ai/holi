import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { exactPath } from '@holi/shared/path-safety-node'
import {
  isAppPrivatePath,
  isAppBundlePath,
  themeBlockToVars,
  vaultRelPath,
  type ThemeBlock,
  type ThemeMode,
} from '@holi/shared'
import { appLeaseFromHost, bundleFromAppHost } from '../shared/bundle'
import { readVaultTheme, webMimeFor, type PluginScheme } from '../../../main/plugin-api'
import { COMMAND_PARAM } from '../shared/commands'
import { COMMAND_NAME } from '../shared/manifest'
import { APP_HINTS_JS, BRIDGE_JS, COMMAND_JS } from './bridge-script'
import { manifestOf } from './grants'
import { appBaseTokens, paletteFor } from './tokens'

/** @public */
export function parseAppUrl(url: string): {
  bundle: string
  token: string | null
  rel: string
  mode: 'light' | 'dark'
  command: string | null
} | null {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return null
  }
  if (parsed.protocol !== 'holi-app:') return null
  const host = appLeaseFromHost(parsed.hostname)
  const bundle = host?.bundle ?? bundleFromAppHost(parsed.hostname)
  if (bundle === null) return null
  const token = host?.token ?? null
  let rel: string
  try {
    rel = decodeURIComponent(parsed.pathname).replace(/^\/+/, '')
  } catch {
    return null
  }
  const mode = parsed.searchParams.get('mode') === 'light' ? 'light' : 'dark'
  const command = rel === '' ? parsed.searchParams.get(COMMAND_PARAM) : null
  return { bundle, token, rel: rel === '' ? 'index.html' : rel, mode, command }
}

/** @public */
export function appFileAbsPath(vaultRoot: string, bundle: string, rel: string): string | null {
  if (!isAppBundlePath(bundle)) return null
  let safe
  try {
    safe = vaultRelPath(rel)
  } catch {
    return null
  }
  if (isAppPrivatePath(safe)) return null
  return join(vaultRoot, bundle, safe)
}

/** @public */
export async function servableAppFile(
  vaultRoot: string,
  bundle: string,
  rel: string,
): Promise<string | null> {
  const abs = appFileAbsPath(vaultRoot, bundle, rel)
  if (abs === null) return null
  return exactPath(vaultRoot, `${bundle}/${vaultRelPath(rel)}`)
}

function cssSafe(value: string): string {
  return String(value).replace(/[<>]/g, '')
}

/** @public */
export function appHeadHtml(block: ThemeBlock, mode: ThemeMode, nonce = ''): string {
  const tokens = { ...appBaseTokens(mode), ...block }
  const vars = Object.entries(themeBlockToVars({ ...paletteFor(tokens), ...tokens }))
    .map(([name, value]) => `${cssSafe(name)}:${cssSafe(value)}`)
    .join(';')
  return `<meta name="holi-app-document-nonce" content="${nonce}"><style>:root{${vars}}</style><script>${BRIDGE_JS}</script><script>${APP_HINTS_JS}</script>`
}

/** @public */
export function injectAppHead(html: string, head: string): string {
  const open = /<head[^>]*>/i.exec(html)
  if (open === null) return `${head}${html}`
  const at = open.index + open[0].length
  return `${html.slice(0, at)}${head}${html.slice(at)}`
}

function commandRunnerHtml(head: string, script: string): string {
  const src = script.split('/').map(encodeURIComponent).join('/')
  return `<!doctype html><html><head><meta charset="utf-8">${head}<script>${COMMAND_JS}</script><script src="${src}"></script></head></html>`
}

export const appScheme: PluginScheme = {
  scheme: 'holi-app',
  privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true },
  frame: true,
  async ownerForRequest(request, ctx) {
    const parsed = parseAppUrl(request.url)
    const win = ctx.windowForRequest?.(request)
    if (
      parsed === null ||
      parsed.token === null ||
      win === null ||
      win === undefined ||
      ctx.appFrames === undefined
    )
      return null
    const frame = ctx.frameForRequest?.(request) ?? null
    if (ctx.frameForRequest !== undefined && frame === null) return null
    const lease = ctx.appFrames.resolve(parsed.token, win, frame)
    if (lease === null || lease.bundle !== parsed.bundle) return null
    ctx.appFrameLease = lease
    return lease
  },
  async handle(request, ctx) {
    const lease = ctx.appFrameLease ?? null
    const win = ctx.windowForRequest?.(request)
    if (lease === null || win === null || win === undefined || !lease.valid(win))
      return new Response(null, { status: 404 })
    const vault = { remote: lease.remote, root: lease.root }
    const parsed = parseAppUrl(request.url)
    if (parsed === null || parsed.token !== lease.token || parsed.bundle !== lease.bundle)
      return new Response(null, { status: 404 })
    const current = (): boolean => lease.valid(win) && ctx.appFrameLease === lease

    if (parsed.command !== null) {
      if (!lease.claimDocument()) return new Response(null, { status: 404 })
      const commands = (await manifestOf(vault.root, parsed.bundle))?.commands
      if (!current()) return new Response(null, { status: 404 })
      const name = parsed.command
      if (commands === undefined || !COMMAND_NAME.test(name) || !Object.hasOwn(commands, name)) {
        return new Response(null, { status: 404 })
      }
      const spec = commands[name]!
      const theme = await readVaultTheme(vault.root)
      if (!current()) return new Response(null, { status: 404 })
      const head = appHeadHtml(theme[parsed.mode], parsed.mode, lease.nonce)
      if (!current()) return new Response(null, { status: 404 })
      return new Response(commandRunnerHtml(head, spec.script), {
        headers: { 'content-type': webMimeFor('runner.html') },
      })
    }
    const abs = await servableAppFile(vault.root, parsed.bundle, parsed.rel)
    if (!current()) return new Response(null, { status: 404 })
    if (abs === null) return new Response(null, { status: 403 })

    if (parsed.rel === 'index.html' || /\.html?$/i.test(parsed.rel)) {
      if (!lease.claimDocument()) return new Response(null, { status: 404 })
      const html = await readFile(abs, 'utf8').catch(() => null)
      if (!current()) return new Response(null, { status: 404 })
      if (html === null) return new Response(null, { status: 404 })
      const theme = await readVaultTheme(vault.root)
      if (!current()) return new Response(null, { status: 404 })
      const block = theme[parsed.mode]
      if (!current()) return new Response(null, { status: 404 })
      const head = appHeadHtml(block, parsed.mode, lease.nonce)
      return new Response(injectAppHead(html, head), {
        headers: { 'content-type': webMimeFor(abs) },
      })
    }

    try {
      const bytes = await readFile(abs)
      if (!current()) return new Response(null, { status: 404 })
      return new Response(bytes, { headers: { 'content-type': webMimeFor(abs) } })
    } catch {
      return new Response(null, { status: 404 })
    }
  },
}
