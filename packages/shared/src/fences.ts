export function fenceLanguageId(info: string): string {
  return (
    info
      .trim()
      .split(/[\s,{}]+/)
      .find((w) => w !== '') ?? ''
  )
    .replace(/^\./, '')
    .toLowerCase()
}

export interface FencedBlock {
  from: number
  to: number
  line: number
  lang: string
  body: string
}

const OPEN = /^( {0,3})(`{3,}|~{3,})(.*)$/

export function fencedBlocks(text: string): FencedBlock[] {
  const blocks: FencedBlock[] = []
  const lines = text.split('\n')
  const starts: number[] = []
  let offset = 0
  for (const line of lines) {
    starts.push(offset)
    offset += line.length + 1
  }

  for (let i = 0; i < lines.length; i++) {
    const open = OPEN.exec(stripCr(lines[i]!))
    if (open === null) continue
    const [, indent, marker, info] = open as unknown as [string, string, string, string]
    if (marker[0] === '`' && info.includes('`')) continue
    const close = new RegExp(`^ {0,3}${marker[0] === '`' ? '`' : '~'}{${marker.length},}[ \\t]*$`)
    let j = i + 1
    while (j < lines.length && !close.test(stripCr(lines[j]!))) j++
    if (j >= lines.length) break
    const unindent = new RegExp(`^ {0,${indent.length}}`)
    blocks.push({
      from: starts[i]!,
      to: starts[j]! + lines[j]!.length,
      line: i + 1,
      lang: fenceLanguageId(info),
      body: lines
        .slice(i + 1, j)
        .map((l) => stripCr(l).replace(unindent, ''))
        .join('\n'),
    })
    i = j
  }
  return blocks
}

const stripCr = (line: string): string => (line.endsWith('\r') ? line.slice(0, -1) : line)
