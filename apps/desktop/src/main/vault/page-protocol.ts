import { readFile } from 'node:fs/promises'
import {
  isAgentSurfacePath,
  isInIgnoredDir,
  isMachineStatePath,
  isSecretPath,
  vaultRelPath,
  type VaultRelPath,
} from '@holi/shared'
import { exactPath } from '@holi/shared/path-safety-node'
import type { PluginScheme } from '../plugin-api'
import { webMimeFor } from './asset-protocol'

function pageRelPath(requestUrl: string): VaultRelPath | null {
  let rel: VaultRelPath
  try {
    rel = vaultRelPath(decodeURIComponent(new URL(requestUrl).pathname).replace(/^\/+/, ''))
  } catch {
    return null
  }
  if (
    isSecretPath(rel) ||
    isAgentSurfacePath(rel) ||
    isMachineStatePath(rel) ||
    isInIgnoredDir(rel)
  )
    return null
  return rel
}

export function createPageScheme(
  onServed?: (input: { request: Request; nonce: string; bytes: Uint8Array }) => void,
): PluginScheme {
  return {
    scheme: 'holi-page',
    privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true },
    frame: true,
    async handle(request, ctx) {
      const vault = ctx.active()
      if (vault === null) return new Response(null, { status: 404 })
      const rel = pageRelPath(request.url)
      const abs = rel === null ? null : await exactPath(vault.root, rel)
      if (abs === null) return new Response(null, { status: 403 })
      try {
        const bytes = await readFile(abs)
        const nonce = new URL(request.url).searchParams.get('publication')
        if (nonce !== null) onServed?.({ request, nonce, bytes })
        return new Response(bytes, {
          headers: {
            'content-type': webMimeFor(abs),
            'x-content-type-options': 'nosniff',
            'cache-control': 'no-store',
          },
        })
      } catch {
        return new Response(null, { status: 404 })
      }
    },
  }
}
