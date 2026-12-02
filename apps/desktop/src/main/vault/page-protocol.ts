/**
 * `holi-page://vault/<vaultRelPath>`: an `.html` file in the vault, rendered,
 * with the files it names beside it (its css, its scripts, its images).
 *
 * The page is someone's code and it runs, so it is never shown on an origin
 * Holi trusts. The renderer frames it `sandbox="allow-scripts allow-popups"`
 * with no `allow-same-origin` (`features/files/html-page.tsx`): its origin is
 * opaque, so it has no reach into the renderer's document, no preload, no
 * Node, no storage, and no way to read a response this scheme sends, since it
 * sends no CORS header. What it can do is what any web page can do with a
 * file it cannot read: embed it. Three rules keep that harmless:
 *
 *  - **`nosniff` on every response**, so a file runs as a script only when it
 *    is one (`.js`) and applies as a stylesheet only when it is one (`.css`).
 *    Without it a `.env` named in a `<script src>` would run, and its
 *    `KEY=value` lines would become globals the page could read.
 *  - **Never this machine's state, a secret or the agent surface**, and
 *    nothing in `.git`: the paths a vault app may not reach either. The
 *    parallel `holi-vault:` asset scheme enforces these same path fences and
 *    `nosniff`, since an opaque frame can still embed from another scheme.
 *  - **The name is the file** (`exactPath`): nothing through a symlink or a
 *    case alias, so the lexical refusals above hold for what is opened.
 *
 * `frame`, so a link out of the page opens in the browser and a link to
 * another page in the vault stays in the frame (`window-guard.ts`). Resolved
 * against the open vault, as `holi-vault:` is. No `Content-Security-Policy`
 * yet: a page may reach the network, like a vault app.
 */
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

/**
 * The vault path a `holi-page:` request names, or null when it is malformed or
 * one a page may never load. The URL parser has already clamped any `../` to
 * the host root, and `vaultRelPath` rejects the residue.
 */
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

export const pageScheme: PluginScheme = {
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
      return new Response(bytes, {
        headers: {
          'content-type': webMimeFor(abs),
          'x-content-type-options': 'nosniff',
          // A page saved in Source shows its new text when it is shown again.
          'cache-control': 'no-store',
        },
      })
    } catch {
      return new Response(null, { status: 404 })
    }
  },
}
