import { readFile } from 'node:fs/promises'
import {
  isAgentSurfacePath,
  isInIgnoredDir,
  isMachineStatePath,
  isSecretPath,
  vaultRelPath,
} from '@holi/shared'
import type { PluginScheme } from '../plugin-api'
import { exactPath } from '@holi/shared/path-safety-node'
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

export function mimeFor(path: string): string {
  return MIME[extOf(path)] ?? 'application/octet-stream'
}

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

export function webMimeFor(path: string): string {
  return WEB_MIME[extOf(path)] ?? mimeFor(path)
}

function assetRelPath(requestUrl: string) {
  let rel: string
  try {
    rel = decodeURIComponent(new URL(requestUrl).pathname).replace(/^\/+/, '')
  } catch {
    return null
  }
  try {
    const safePath = vaultRelPath(rel)
    if (
      isSecretPath(safePath) ||
      isAgentSurfacePath(safePath) ||
      isMachineStatePath(safePath) ||
      isInIgnoredDir(safePath)
    )
      return null
    return safePath
  } catch {
    return null
  }
}

/** @public */
export function assetAbsPath(root: string, requestUrl: string): string | null {
  const rel = assetRelPath(requestUrl)
  return rel === null ? null : absPathFor(root, rel)
}

export const vaultScheme: PluginScheme = {
  scheme: 'holi-vault',
  privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true },
  async handle(request, ctx) {
    const vault = ctx.active()
    if (vault === null) return new Response(null, { status: 404 })
    const rel = assetRelPath(request.url)
    const abs = rel === null ? null : await exactPath(vault.root, rel)
    if (abs === null) return new Response(null, { status: 403 })
    try {
      const bytes = await readFile(abs)
      return new Response(bytes, {
        headers: {
          'content-type': mimeFor(abs),
          'x-content-type-options': 'nosniff',
        },
      })
    } catch {
      return new Response(null, { status: 404 })
    }
  },
}
