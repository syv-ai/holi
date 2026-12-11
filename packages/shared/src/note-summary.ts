import { parse as parseYaml } from 'yaml'
import { splitFrontmatter } from './frontmatter'

export interface NoteSummary {
  description: string
  tags: string[]
  words: number
  preview: string
}

const PREVIEW_LINES = 12
const PREVIEW_CHARS = 600
const DESCRIPTION_CHARS = 200

export function summarizeNote(text: string): NoteSummary {
  let yaml: string | null = null
  let body = text
  try {
    ;({ yaml, body } = splitFrontmatter(text))
  } catch {}
  const meta = readMeta(yaml)
  const description = clip(meta.description ?? firstParagraph(body), DESCRIPTION_CHARS)
  return {
    description,
    tags: meta.tags,
    words: body.split(/\s+/).filter((w) => /\w/.test(w)).length,
    preview: body.split('\n').slice(0, PREVIEW_LINES).join('\n').slice(0, PREVIEW_CHARS),
  }
}

function readMeta(yaml: string | null): { description?: string; tags: string[] } {
  if (yaml === null) return { tags: [] }
  let data: unknown
  try {
    data = parseYaml(yaml)
  } catch {
    return { tags: [] }
  }
  if (data === null || typeof data !== 'object') return { tags: [] }
  const record = data as Record<string, unknown>
  const description =
    typeof record.description === 'string' && record.description.trim() !== ''
      ? record.description.trim()
      : undefined
  const raw = record.tags
  const tags = Array.isArray(raw)
    ? raw.filter((t): t is string | number => typeof t === 'string' || typeof t === 'number')
    : typeof raw === 'string'
      ? raw.split(',')
      : []
  return {
    ...(description === undefined ? {} : { description }),
    tags: tags.map((t) => String(t).trim()).filter((t) => t !== ''),
  }
}

function firstParagraph(body: string): string {
  for (const block of body.split(/\n\s*\n/)) {
    const line = block.trim()
    if (line === '' || /^(#|[-*+] |\d+[.)] |>|```|\||<!--)/.test(line)) continue
    return plain(line.replace(/\s*\n\s*/g, ' '))
  }
  return ''
}

function plain(text: string): string {
  return text
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, '$2')
    .replace(/\[\[([^\]]+)\]\]/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/(\*\*|__|\*|_|~~|`)/g, '')
}

function clip(text: string, max: number): string {
  if (text.length <= max) return text
  const cut = text.slice(0, max)
  return `${cut.slice(0, Math.max(cut.lastIndexOf(' '), max - 20)).trimEnd()}…`
}
