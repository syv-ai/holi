import { readFile } from 'node:fs/promises'
import { fileKind, parseWikiLinks, wikiLinksToText } from '@holi/shared'
import { listFiles } from './vault-files'

const isNote = (path: string): boolean => path.endsWith('.md')

async function* markdownFiles(
  root: string,
  skip: (path: string) => boolean = () => false,
  paths?: readonly string[],
): AsyncGenerator<{ path: string; text: string }> {
  for (const path of paths ?? (await listFiles(root))) {
    if (!isNote(path) || skip(path)) continue
    const text = await readFile(`${root}/${path}`, 'utf8').catch(() => null)
    if (text !== null) yield { path, text }
  }
}

export async function scanBackrefs(
  root: string,
  target: string,
): Promise<{ path: string; count: number }[]> {
  return scanBackrefsMany(root, [target])
}

export async function scanBackrefsMany(
  root: string,
  targets: string[],
): Promise<{ path: string; count: number }[]> {
  const set = new Set(targets)
  const out: { path: string; count: number }[] = []
  for await (const { path, text } of markdownFiles(root, (p) => set.has(p))) {
    const count = parseWikiLinks(text).filter((link) => set.has(link.target)).length
    if (count > 0) out.push({ path, count })
  }
  return out.sort((a, b) => a.path.localeCompare(b.path))
}

export interface OutgoingLink {
  target: string
  label?: string
  count: number
  exists: boolean
}

export interface Backlink {
  path: string
  line: number
  snippet: string
}

const SNIPPET_MAX = 160

const isAsset = (path: string): boolean => {
  const kind = fileKind(path)
  return kind === 'image' || kind === 'pdf' || kind === 'doc'
}

export async function scanLinks(
  root: string,
  path: string,
): Promise<{ outgoing: OutgoingLink[]; backlinks: Backlink[] }> {
  const paths = await listFiles(root)
  const outgoing = new Map<string, OutgoingLink>()
  const backlinks: Backlink[] = []
  for await (const file of markdownFiles(root, undefined, paths)) {
    if (file.path === path) {
      for (const link of parseWikiLinks(file.text)) {
        if (isAsset(link.target)) continue
        const seen = outgoing.get(link.target)
        if (seen) seen.count++
        else
          outgoing.set(link.target, {
            target: link.target,
            ...(link.label !== undefined && { label: link.label }),
            count: 1,
            exists: false,
          })
      }
      continue
    }
    if (!file.text.includes(path)) continue
    file.text.split('\n').forEach((text, i) => {
      if (!parseWikiLinks(text).some((link) => link.target === path)) return
      const plain = wikiLinksToText(text).trim()
      backlinks.push({
        path: file.path,
        line: i + 1,
        snippet: plain.length > SNIPPET_MAX ? `${plain.slice(0, SNIPPET_MAX - 1)}…` : plain,
      })
    })
  }
  const files = new Set(paths)
  for (const link of outgoing.values()) link.exists = files.has(link.target)
  backlinks.sort((a, b) => a.path.localeCompare(b.path) || a.line - b.line)
  return { outgoing: [...outgoing.values()], backlinks }
}

const GRAPH_NODE_CAP = 1500

export interface LinkGraph {
  nodes: string[]
  edges: [number, number][]
  total: number
}

export async function buildLinkGraph(
  root: string,
  include: (path: string) => boolean = () => true,
): Promise<LinkGraph> {
  const targets = new Map<string, string[]>()
  for await (const { path, text } of markdownFiles(root, (p) => !include(p))) {
    targets.set(
      path,
      parseWikiLinks(text).map((link) => link.target),
    )
  }
  const seen = new Set<string>()
  const pairs: [string, string][] = []
  const degree = new Map<string, number>()
  for (const [from, tos] of targets) {
    for (const to of tos) {
      if (to === from || !targets.has(to)) continue
      const key = from < to ? `${from}\n${to}` : `${to}\n${from}`
      if (seen.has(key)) continue
      seen.add(key)
      pairs.push([from, to])
      degree.set(from, (degree.get(from) ?? 0) + 1)
      degree.set(to, (degree.get(to) ?? 0) + 1)
    }
  }
  let nodes = [...targets.keys()]
  if (nodes.length > GRAPH_NODE_CAP) {
    nodes = nodes
      .sort((a, b) => (degree.get(b) ?? 0) - (degree.get(a) ?? 0) || a.localeCompare(b))
      .slice(0, GRAPH_NODE_CAP)
  }
  nodes.sort((a, b) => a.localeCompare(b))
  const index = new Map(nodes.map((n, i) => [n, i]))
  const edges: [number, number][] = []
  for (const [a, b] of pairs) {
    const i = index.get(a)
    const j = index.get(b)
    if (i !== undefined && j !== undefined) edges.push([i, j])
  }
  return { nodes, edges, total: targets.size }
}
