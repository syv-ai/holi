import { createHash } from 'node:crypto'
import type { MdxArtifactGraph } from '@holi/shared'
import { rewriteMdxCssResources } from './mdx-css-resources'

type RequestClass = 'script' | 'stylesheet' | 'image' | 'font' | 'media'
type PublishedResource = { bytes: Buffer; mime: string; requestClass: RequestClass }

export interface MdxExecutionProgram {
  bootstrap: string
  documentUrl: string
  linkExpression: string
  launchExpression: string
  settleExpression: string
  resources: ReadonlyMap<string, PublishedResource>
  csp: string
}

const origin = 'https://mdx-execution.invalid'
const javascriptMime = 'text/javascript; charset=utf-8'
const scriptJson = (value: unknown) => JSON.stringify(value).replace(/</g, '\\u003c')

function binaryClass(mime: string): 'image' | 'font' | 'media' {
  if (/^image\/(?:png|jpeg|gif|webp|avif|svg\+xml)$/.test(mime)) return 'image'
  if (mime.startsWith('font/') || mime === 'application/vnd.ms-fontobject') return 'font'
  if (/^(?:audio\/(?:wav|x-wav|mpeg)|video\/(?:webm|mp4))$/.test(mime)) return 'media'
  throw new Error('Unsupported MDX binary resource type')
}

function resourceShim(url: string) {
  return `export default ${scriptJson(url)};`
}

function stylesheetShim(url: string) {
  return `await new Promise((resolve, reject) => {
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.crossOrigin = 'anonymous';
    link.href = ${scriptJson(url)};
    link.addEventListener('load', (event) => { if (event.isTrusted) resolve(); });
    link.addEventListener('error', (event) => {
      if (event.isTrusted) reject(new Error('MDX stylesheet did not load'));
    });
    document.head.append(link);
  });`
}

export function createMdxExecutionProgram(
  graph: MdxArtifactGraph,
  runtime: Buffer,
): MdxExecutionProgram {
  const root = `${origin}/publication-${encodeURIComponent(graph.id)}/${graph.generation}/`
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
  const resources = new Map<string, PublishedResource>()
  const publish = (url: string, value: PublishedResource) => {
    if (new URL(url).href !== url || resources.has(url))
      throw new Error('MDX resource publication URL is ambiguous')
    resources.set(url, value)
  }
  const publishScript = (url: string, bytes: Buffer) =>
    publish(url, { bytes, mime: javascriptMime, requestClass: 'script' })
  const paths = new Map<string, { url: string; requestClass: RequestClass; shim?: string }>()
  const addPath = (path: string, value: { url: string; requestClass: RequestClass }) => {
    if (paths.has(path)) throw new Error('MDX resource identity is ambiguous')
    paths.set(path, value)
  }
  const graphResources = graph.resources ?? []
  for (const [index, resource] of graphResources.entries()) {
    const requestClass = resource.kind === 'stylesheet' ? 'stylesheet' : binaryClass(resource.mime)
    addPath(resource.path, { url: `${root}resource/${requestClass}/${index}`, requestClass })
  }
  for (const module of graph.modules) {
    const url = moduleUrl(module.path)
    addPath(module.path, { url, requestClass: 'script' })
    publishScript(url, Buffer.from(module.code))
  }
  for (const resource of graphResources) {
    const { url, requestClass } = paths.get(resource.path)!
    if (resource.kind === 'binary') {
      publish(url, {
        bytes: Buffer.from(resource.base64, 'base64'),
        mime: resource.mime,
        requestClass,
      })
      continue
    }
    const replacements = new Map<string, string>()
    for (const [specifier, { path }] of Object.entries(resource.imports)) {
      const target = paths.get(path)
      if (!target || target.requestClass === 'script')
        throw new Error('MDX stylesheet target is unavailable')
      replacements.set(specifier, target.url)
    }
    const rewritten = rewriteMdxCssResources(resource.source, replacements)
    if (
      rewritten.diagnostics.length ||
      new Set(rewritten.dependencies.map(({ specifier }) => specifier)).size !==
        replacements.size ||
      rewritten.dependencies.some(
        ({ specifier, kind }) =>
          (kind === 'css') !==
          (paths.get(resource.imports[specifier]!.path)?.requestClass === 'stylesheet'),
      )
    )
      throw new Error('MDX stylesheet mappings are incomplete or invalid')
    publish(url, {
      bytes: Buffer.from(rewritten.source),
      mime: 'text/css; charset=utf-8',
      requestClass,
    })
  }
  const scopes: Record<string, Record<string, string>> = {}
  let shimCount = 0
  const resourceShims = new Map<string, string>()
  for (const module of graph.modules) {
    const { url } = paths.get(module.path)!
    const mappings = new Map<string, string>()
    for (const [specifier, target] of Object.entries(module.imports)) {
      const key = /^(?:\.\.?\/|\/|https:\/\/)/i.test(specifier)
        ? new URL(specifier, url).href
        : specifier
      let destination = runtimeUrl
      if ('resource' in target) {
        if (typeof target.resource !== 'string')
          throw new Error('MDX module resource identity is invalid')
        const resolved = paths.get(target.resource)
        if (resolved?.requestClass !== 'image' && resolved?.requestClass !== 'media')
          throw new Error('MDX module resource target is unavailable')
        let shim = resourceShims.get(target.resource)
        if (!shim) {
          shim = `${root}resource-module/${shimCount++}.js`
          resourceShims.set(target.resource, shim)
          publishScript(shim, Buffer.from(resourceShim(resolved.url)))
        }
        destination = shim
      } else if ('path' in target) {
        const resolved = paths.get(target.path)
        if (resolved?.requestClass === 'stylesheet') {
          if (!resolved.shim) {
            resolved.shim = `${root}stylesheet-module/${shimCount++}.js`
            publishScript(resolved.shim, Buffer.from(stylesheetShim(resolved.url)))
          }
          destination = resolved.shim
        } else if (resolved?.requestClass === 'script') destination = resolved.url
        else throw new Error('MDX module target is unavailable')
      }
      if (mappings.has(key) && mappings.get(key) !== destination)
        throw new Error('MDX module imports resolve ambiguously')
      mappings.set(key, destination)
    }
    scopes[url] = Object.fromEntries(mappings)
  }
  const entry = paths.get(graph.entry)
  if (entry?.requestClass !== 'script') throw new Error('MDX entry module is unavailable')
  publishScript(runtimeUrl, Buffer.from(runtime))
  publishScript(
    launcherUrl,
    Buffer.from(`import { mount } from 'holi:runtime';
import Graph from ${scriptJson(entry.url)};
export const launch = (root) => mount(Graph, root);`),
  )
  const importMap = scriptJson({ imports: { 'holi:runtime': runtimeUrl }, scopes })
  const importMapHash = createHash('sha256').update(importMap).digest('base64')
  const sourceList = (requestClass: RequestClass) =>
    [...resources]
      .flatMap(([url, resource]) => (resource.requestClass === requestClass ? [url] : []))
      .join(' ') || "'none'"
  const csp = `sandbox allow-scripts; default-src 'none'; script-src 'sha256-${importMapHash}' ${sourceList('script')}; style-src ${sourceList('stylesheet')}; img-src ${sourceList('image')}; media-src ${sourceList('media')}; font-src ${sourceList('font')}; connect-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-src 'none'; worker-src 'none'`
  const bootstrap = `<!doctype html><html><head><meta charset="utf-8"><script type="importmap">${importMap}</script></head><body><div id="root"></div></body></html>`
  const linkExpression = `(async () => {
    if (location.href !== ${scriptJson(documentUrl)} || self.origin !== 'null' ||
        typeof RTCPeerConnection !== 'undefined' || typeof webkitRTCPeerConnection !== 'undefined') return false;
    await import(${scriptJson(launcherUrl)});
    return true;
  })()`
  const settleExpression = `(async () => {
    if (location.href !== ${scriptJson(documentUrl)} || self.origin !== 'null' ||
        typeof RTCPeerConnection !== 'undefined' || typeof webkitRTCPeerConnection !== 'undefined') return false;
    const { settle } = await import('holi:runtime');
    return settle();
  })()`
  const launchExpression = `(async () => {
    if (location.href !== ${scriptJson(documentUrl)} || self.origin !== 'null' ||
        typeof RTCPeerConnection !== 'undefined' || typeof webkitRTCPeerConnection !== 'undefined') return false;
    const root = document.getElementById('root');
    if (!root) return false;
    const { launch } = await import(${scriptJson(launcherUrl)});
    return launch(root);
  })()`
  return {
    bootstrap,
    documentUrl,
    linkExpression,
    launchExpression,
    settleExpression,
    resources,
    csp,
  }
}
