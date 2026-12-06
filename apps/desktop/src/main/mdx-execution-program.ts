import { createHash } from 'node:crypto'
import type { MdxArtifactGraph } from '@holi/shared'

export interface MdxExecutionProgram {
  bootstrap: string
  documentUrl: string
  resources: Map<string, { bytes: Buffer; mime: string }>
  csp: string
}

const origin = 'https://mdx-execution.invalid'
const scriptJson = (value: unknown) => JSON.stringify(value).replace(/</g, '\\u003c')

export function createMdxExecutionProgram(
  graph: MdxArtifactGraph,
  runtime: Buffer,
): MdxExecutionProgram {
  const root = `${origin}/${encodeURIComponent(graph.id)}/${graph.generation}/`
  const documentUrl = `${root}index.html`
  const runtimeUrl = `${root}runtime.js`
  const moduleUrl = (path: string) =>
    `${root}module/${path.split('/').map(encodeURIComponent).join('/')}`
  const resources = new Map<string, { bytes: Buffer; mime: string }>()
  const scopes: Record<string, Record<string, string>> = {}
  for (const module of graph.modules) {
    const url = moduleUrl(module.path)
    resources.set(url, { bytes: Buffer.from(module.code), mime: 'text/javascript; charset=utf-8' })
    const mappings = new Map<string, string>()
    for (const [specifier, target] of Object.entries(module.imports)) {
      const key = /^(?:\.\.?\/|\/)/.test(specifier) ? new URL(specifier, url).href : specifier
      const destination = 'path' in target ? moduleUrl(target.path) : runtimeUrl
      if (mappings.has(key) && mappings.get(key) !== destination)
        throw new Error('MDX module imports resolve ambiguously')
      mappings.set(key, destination)
    }
    scopes[url] = Object.fromEntries(mappings)
  }
  resources.set(runtimeUrl, { bytes: Buffer.from(runtime), mime: 'text/javascript; charset=utf-8' })
  const importMap = scriptJson({ imports: { 'holi:runtime': runtimeUrl }, scopes })
  const importMapHash = createHash('sha256').update(importMap).digest('base64')
  const moduleScript = `import Graph from ${scriptJson(moduleUrl(graph.entry))}; import { mount } from 'holi:runtime'; mount(Graph, document.getElementById('root'));`
  const moduleScriptHash = createHash('sha256').update(moduleScript).digest('base64')
  const csp = `sandbox allow-scripts; default-src 'none'; script-src 'sha256-${importMapHash}' 'sha256-${moduleScriptHash}' ${origin}; style-src 'none'; img-src 'none'; connect-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-src 'none'; worker-src 'none'`
  const bootstrap = `<!doctype html><html><head><meta charset="utf-8"><script type="importmap">${importMap}</script></head><body><div id="root"></div><script type="module">${moduleScript}</script></body></html>`
  return { bootstrap, documentUrl, resources, csp }
}
