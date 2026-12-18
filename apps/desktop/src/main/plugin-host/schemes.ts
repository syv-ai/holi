import type { AppFrameLeases, LiveVault, MainPlugin, PluginScheme } from '../plugin-api'
import type { BrowserWindow } from 'electron'

export interface SchemeEntry {
  owner: string | null
  scheme: PluginScheme
}

export function schemeEntries(
  core: readonly PluginScheme[],
  plugins: readonly MainPlugin[],
): SchemeEntry[] {
  const entries: SchemeEntry[] = [
    ...core.map((scheme) => ({ owner: null, scheme })),
    ...plugins.flatMap((p) => (p.schemes ?? []).map((scheme) => ({ owner: p.info.id, scheme }))),
  ]
  const seen = new Set<string>()
  for (const { scheme } of entries) {
    if (seen.has(scheme.scheme)) throw new Error(`scheme ${scheme.scheme} is served twice`)
    seen.add(scheme.scheme)
  }
  return entries
}

export const frameSchemes = (entries: readonly SchemeEntry[]): ReadonlySet<string> =>
  new Set(entries.filter((e) => e.scheme.frame === true).map((e) => e.scheme.scheme))

export interface ServeDeps {
  active(): LiveVault | null
  runs(owner: string, root: string): Promise<boolean>
  appFrames?: AppFrameLeases
  windowForRequest?(request: Request): BrowserWindow | null
  frameForRequest?(request: Request): string | null
}

export function serveScheme(
  entry: SchemeEntry,
  deps: ServeDeps,
): (request: Request) => Promise<Response> {
  return async (request) => {
    const ctx = {
      active: deps.active,
      appFrames: deps.appFrames,
      windowForRequest: deps.windowForRequest,
      frameForRequest: deps.frameForRequest,
      appFrameLease: null as import('../plugin-api').AppFrameLease | null,
    }
    const owner = entry.scheme.ownerForRequest
      ? await entry.scheme.ownerForRequest(request, ctx)
      : null
    if (entry.scheme.ownerForRequest !== undefined && owner === null) {
      return new Response(null, { status: 404 })
    }
    if (entry.owner !== null) {
      const vault = owner ?? deps.active()
      if (vault === null || !(await deps.runs(entry.owner, vault.root))) {
        return new Response(null, { status: 404 })
      }
    }
    return entry.scheme.handle(request, { ...ctx, appFrameLease: ctx.appFrameLease })
  }
}
