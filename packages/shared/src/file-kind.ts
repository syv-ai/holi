export type FileKind = 'markdown' | 'text' | 'image' | 'pdf' | 'doc'

const IMAGE = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'ico', 'avif', 'svg'])
const DOC = new Set([
  'doc',
  'docx',
  'odt',
  'rtf',
  'xls',
  'xlsx',
  'ods',
  'ppt',
  'pptx',
  'odp',
  'epub',
  'pages',
  'numbers',
  'key',
])

function extensionOf(path: string): string {
  const base = path.slice(path.lastIndexOf('/') + 1)
  const dot = base.lastIndexOf('.')
  return dot > 0 ? base.slice(dot + 1).toLowerCase() : ''
}

export type ReadableDoc = 'docx' | 'pptx' | 'epub'

const READABLE: ReadonlySet<string> = new Set<ReadableDoc>(['docx', 'pptx', 'epub'])

export function readableDoc(path: string): ReadableDoc | null {
  const ext = extensionOf(path)
  return READABLE.has(ext) ? (ext as ReadableDoc) : null
}

export function fileKind(path: string): FileKind {
  const ext = extensionOf(path)
  if (ext === 'md' || ext === 'markdown') return 'markdown'
  if (ext === 'pdf') return 'pdf'
  if (IMAGE.has(ext)) return 'image'
  if (DOC.has(ext)) return 'doc'
  return 'text'
}
