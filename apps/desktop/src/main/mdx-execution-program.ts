import { createHash } from 'node:crypto'
import type { MdxArtifactGraph } from '@holi/shared'

export interface MdxExecutionProgram {
  bootstrap: string
  documentUrl: string
  resources: Map<string, { bytes: Buffer; mime: string }>
  csp: string
}

const origin = 'https://mdx-execution.invalid'
const escapeHtml = (value: string) =>
  value.replace(
    /[&<>"']/g,
    (character) =>
      ({
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        '"': '&quot;',
        "'": '&#39;',
      })[character]!,
  )
const encodedPath = (path: string) =>
  path
    .split('/')
    .map((part) => encodeURIComponent(decodeURIComponent(part)))
    .join('/')

export function createMdxExecutionProgram(
  graph: MdxArtifactGraph,
  runtime: Buffer,
): MdxExecutionProgram {
  const root = `${origin}/${encodeURIComponent(graph.id)}/${graph.generation}/`
  const documentUrl = `${root}index.html`
  const runtimeUrl = `${root}runtime.js`
  const resources = new Map<string, { bytes: Buffer; mime: string }>()
  const scopes: Record<string, Record<string, string>> = {}
  for (const module of graph.modules) {
    const url = `${root}module/${encodedPath(module.path)}`
    resources.set(url, { bytes: Buffer.from(module.code), mime: 'text/javascript; charset=utf-8' })
    const mappings: Record<string, string> = {}
    for (const [specifier, target] of Object.entries(module.imports)) {
      mappings[new URL(specifier, url).href] = target.path
        ? `${root}module/${encodedPath(target.path)}`
        : runtimeUrl
    }
    scopes[url] = mappings
  }
  resources.set(runtimeUrl, { bytes: Buffer.from(runtime), mime: 'text/javascript; charset=utf-8' })
  const entryUrl = `${root}module/${encodedPath(graph.entry)}`
  const importMap = JSON.stringify({ imports: { 'holi:runtime': runtimeUrl }, scopes })
  const safeImportMap = importMap.replace(/</g, '\\u003c')
  const importMapHash = createHash('sha256').update(safeImportMap).digest('base64')
  const moduleScript = `import Graph from '${entryUrl}'; import { mount } from 'holi:runtime'; mount(Graph, document.getElementById('root'));`
  const moduleScriptHash = createHash('sha256').update(moduleScript).digest('base64')
  const csp = `default-src 'none'; script-src 'sha256-${importMapHash}' 'sha256-${moduleScriptHash}' ${origin}; style-src 'none'; img-src 'none'; connect-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-src 'none'; worker-src 'none'`
  const bootstrap = `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${escapeHtml(csp)}"><script type="importmap">${safeImportMap}</script></head><body><div id="root"></div><script type="module">${moduleScript}</script></body></html>`
  return { bootstrap, documentUrl, resources, csp }
}
