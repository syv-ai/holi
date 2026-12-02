import { readFile } from 'node:fs/promises'
import { vaultRelPath } from '@holi/shared'
import type { PluginScheme } from '../plugin-api'
import { absPathFor } from './vault-files'

const MIME: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  bmp: 'image/bmp',
  ico: 'image/x-icon',
  avif: 'image/avif',
  svg: 'image/svg+xml',
  pdf: 'application/pdf',
}

const extOf = (path: string): string => path.split('.').pop()?.toLowerCase() ?? ''

/** Content-type from a path's extension; octet-stream when unknown. */
export function mimeFor(path: string): string {
  return MIME[extOf(path)] ?? 'application/octet-stream'
}

/**
 * The types a web page is made of, for the schemes that serve pages into
 * sandboxed frames (a vault app's `holi-app:`, an html file's `holi-page:`).
 * Never `holi-vault:`'s: widening `mimeFor` would make every `.html` in the
 * vault renderable on the trusted `holi-vault://` origin.
 */
const WEB_MIME: Record<string, string> = {
  html: 'text/html; charset=utf-8',
  htm: 'text/html; charset=utf-8',
  js: 'text/javascript; charset=utf-8',
  mjs: 'text/javascript; charset=utf-8',
  css: 'text/css; charset=utf-8',
  json: 'application/json; charset=utf-8',
  txt: 'text/plain; charset=utf-8',
  map: 'application/json; charset=utf-8',
  woff: 'font/woff',
  woff2: 'font/woff2',
  ttf: 'font/ttf',
}

/** `mimeFor`, plus a web page's own types. */
export function webMimeFor(path: string): string {
  return WEB_MIME[extOf(path)] ?? mimeFor(path)
}

/**
 * Absolute file path for a `holi-vault://vault/<vaultRelPath>` request, or null
 * when the path is malformed or escapes the vault. Two guards compose: the URL
 * parser normalizes raw `../` (clamped to the host root), and `vaultRelPath`
 * rejects any residual `..` / absolute / empty path — the same boundary
 * `notes.read` enforces. `root` is the ACTIVE vault's root.
 * @public exported for its test
 */
export function assetAbsPath(root: string, requestUrl: string): string | null {
  let rel: string
  try {
    rel = decodeURIComponent(new URL(requestUrl).pathname).replace(/^\/+/, '')
  } catch {
    return null
  }
  try {
    return absPathFor(root, vaultRelPath(rel))
  } catch {
    return null
  }
}

/**
 * `holi-vault://vault/<vaultRelPath>`: the open vault's files, read-only, for
 * the renderer's `<img>`. `standard` so URLs parse with a host and a path;
 * `secure`, `supportFetchAPI` and `stream` so `<img>` and fetch treat it like
 * https and can stream large files.
 *
 * Resolving against the open vault (not a remote in the URL) is safe: there
 * is exactly one, and a vault switch resets the workspace, so the open note is
 * always in it.
 */
export const vaultScheme: PluginScheme = {
  scheme: 'holi-vault',
  privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true },
  async handle(request, ctx) {
    const vault = ctx.active()
    if (vault === null) return new Response(null, { status: 404 })
    const abs = assetAbsPath(vault.root, request.url)
    if (abs === null) return new Response(null, { status: 403 })
    try {
      const bytes = await readFile(abs)
      return new Response(bytes, { headers: { 'content-type': mimeFor(abs) } })
    } catch {
      return new Response(null, { status: 404 })
    }
  },
}
