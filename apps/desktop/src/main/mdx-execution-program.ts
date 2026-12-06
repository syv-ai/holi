import type { MdxArtifactGraph } from '@holi/shared'

export interface MdxExecutionProgram {
  bootstrap: string
  resources: Map<string, { bytes: Buffer; mime: string }>
}

/** Build immutable, opaque HTTPS resources for one already-validated artifact graph. */
export function createMdxExecutionProgram(
  graph: MdxArtifactGraph,
  runtime: { react: Buffer; reactDom: Buffer },
): MdxExecutionProgram {
  const resources = new Map<string, { bytes: Buffer; mime: string }>()
  const root = `https://mdx-execution.invalid/${encodeURIComponent(graph.id)}/${graph.generation}/`
  const imports: Record<string, string> = {}
  for (const module of graph.modules) {
    const url = `${root}module/${encodeURIComponent(module.path)}`
    resources.set(url, { bytes: Buffer.from(module.code), mime: 'text/javascript; charset=utf-8' })
    for (const [specifier, target] of Object.entries(module.imports)) {
      imports[specifier] = target.path
        ? `${root}module/${encodeURIComponent(target.path)}`
        : target.runtime === 'react'
          ? `${root}react.js`
          : `${root}react-jsx-runtime.js`
    }
  }
  resources.set(`${root}react.js`, { bytes: runtime.react, mime: 'text/javascript; charset=utf-8' })
  resources.set(`${root}react-jsx-runtime.js`, {
    bytes: runtime.reactDom,
    mime: 'text/javascript; charset=utf-8',
  })
  const entry = `${root}module/${encodeURIComponent(graph.entry)}`
  const map = JSON.stringify({ imports })
  const bootstrap = `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src https://mdx-execution.invalid; style-src 'unsafe-inline'; img-src 'none'; connect-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-src 'none'; worker-src 'none'"><script type="importmap">${map.replace(/</g, '\\u003c')}</script></head><body><div id="root"></div><script type="module" src="${entry.replace(/[&<>"']/g, '')}"></script></body></html>`
  return { bootstrap, resources }
}
