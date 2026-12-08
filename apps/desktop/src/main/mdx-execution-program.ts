import { createHash } from 'node:crypto'
import type { MdxArtifactGraph } from '@holi/shared'

export interface MdxExecutionProgram {
  bootstrap: string
  documentUrl: string
  launchExpression: string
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
  const launcherUrl = `${root}launch.js`
  const moduleUrl = (path: string) => {
    const external = path.startsWith('https://')
    const queryStart = external ? path.indexOf('?') : -1
    const modulePath = queryStart === -1 ? path : path.slice(0, queryStart)
    const query = queryStart === -1 ? '' : encodeURIComponent(path.slice(queryStart))
    const encodedPath = modulePath.split('/').map(encodeURIComponent).join('/')
    return `${root}${external ? 'external' : 'module'}/${encodedPath}${query}`
  }
  const resources = new Map<string, { bytes: Buffer; mime: string }>()
  const scopes: Record<string, Record<string, string>> = {}
  for (const resource of graph.resources ?? []) {
    const url = `${root}resource/${resource.kind}/${resource.path.split('/').map(encodeURIComponent).join('/')}`
    const bytes = Buffer.from(resource.base64, 'base64')
    resources.set(url, { bytes, mime: resource.mime })
  }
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
  resources.set(launcherUrl, {
    bytes: Buffer.from(`import { mount } from 'holi:runtime';
import Graph from ${scriptJson(moduleUrl(graph.entry))};
export const launch = (root) => mount(Graph, root);`),
    mime: 'text/javascript; charset=utf-8',
  })
  const importMap = scriptJson({ imports: { 'holi:runtime': runtimeUrl }, scopes })
  const importMapHash = createHash('sha256').update(importMap).digest('base64')
  const csp = `sandbox allow-scripts; default-src 'none'; script-src 'sha256-${importMapHash}' ${origin}; style-src ${origin}; img-src ${origin}; font-src ${origin}; connect-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-src 'none'; worker-src 'none'`
  const bootstrap = `<!doctype html><html><head><meta charset="utf-8"><script type="importmap">${importMap}</script></head><body><div id="root"></div></body></html>`
  const launchExpression = `(async () => {
    if (location.href !== ${scriptJson(documentUrl)} || self.origin !== 'null' ||
        typeof RTCPeerConnection !== 'undefined' || typeof webkitRTCPeerConnection !== 'undefined') return false;
    const root = document.getElementById('root');
    if (!root) return false;
    const { launch } = await import(${scriptJson(launcherUrl)});
    return launch(root);
  })()`
  return { bootstrap, documentUrl, launchExpression, resources, csp }
}
