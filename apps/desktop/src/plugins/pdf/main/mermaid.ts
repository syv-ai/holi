import { fencedBlocks } from '@holi/shared'

export type Diagram = { svg: string } | { error: string }

export type DrawDiagrams = (sources: string[]) => Promise<Diagram[]>

export function commentSafeString(s: string): string {
  const escaped = s
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/\r/g, '\\r')
    .replace(/\n/g, '\\n')
    .replace(/\t/g, '\\t')
    .replace(/>/g, '\\u{3e}')
    .replace(/@/g, '\\u{40}')
  return `"${escaped}"`
}

function diagramMarkdown(svg: string): string {
  return `<!--raw-typst #align(center, image(bytes(${commentSafeString(svg)}), format: "svg", alt: "Diagram"))-->`
}

export async function drawMermaid(
  markdown: string,
  draw: DrawDiagrams,
  prose: (markdown: string) => string = (m) => m,
): Promise<{ markdown: string; warnings: string[] }> {
  const fences = fencedBlocks(markdown).filter((b) => b.lang === 'mermaid')
  if (fences.length === 0) return { markdown: prose(markdown), warnings: [] }

  const diagrams = await draw(fences.map((f) => f.body))
  const warnings: string[] = []
  let out = ''
  let at = 0
  fences.forEach((fence, i) => {
    const diagram = diagrams[i] ?? { error: 'no drawing came back' }
    if ('error' in diagram) {
      const why = diagram.error.split('\n')[0]!.trim()
      warnings.push(`The diagram on line ${fence.line} shows as code: ${why}`)
      return
    }
    const indent = /^ */.exec(markdown.slice(fence.from))![0]
    out += prose(markdown.slice(at, fence.from)) + indent + diagramMarkdown(diagram.svg)
    at = fence.to
  })
  return { markdown: out + prose(markdown.slice(at)), warnings }
}
