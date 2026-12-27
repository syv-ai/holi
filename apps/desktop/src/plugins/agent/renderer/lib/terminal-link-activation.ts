import { pathBelowRoot } from '@holi/shared'
import { windowsIndex } from './terminal-links'

export interface TerminalLinkActions {
  paths: ReadonlySet<string>
  root: string | null
  openDocument: (path: string) => void
  openExternal: (url: string) => void
  revealLocalFile: (path: string) => void
}

export function registeredVaultFileUrl(
  text: string,
  paths: ReadonlySet<string>,
  root: string | null,
): string | null {
  let url: URL
  try {
    url = new URL(text)
  } catch {
    return null
  }
  if (url.protocol !== 'file:' || (url.hostname !== '' && url.hostname !== 'localhost'))
    return null
  let path: string
  try {
    path = decodeURIComponent(url.pathname)
  } catch {
    return null
  }
  if (!path || path.includes('\0')) return null
  const windowsPath = path.replaceAll('\\', '/')
  const isWindows = typeof navigator !== 'undefined' && /Windows/i.test(navigator.userAgent)
  let decodedUrl: string
  try {
    decodedUrl = decodeURIComponent(text)
  } catch {
    return null
  }
  const rawFilePath = decodedUrl.slice(decodedUrl.indexOf('://') + 3).replaceAll('\\', '/')
  if (isWindows && [windowsPath, rawFilePath].some((candidate) => /^\/+[?.]\//.test(candidate)))
    return null
  if (isWindows && windowsPath.startsWith('//')) return null
  if (/^\/[a-zA-Z]:\//.test(path)) path = path.slice(1)
  const index = windowsIndex(paths, root)
  const below = root ? pathBelowRoot(root, path, index ? 'win32' : 'posix') : null
  if (below === null) return null
  const spelled = index?.get(below.toLowerCase()) ?? below
  return paths.has(spelled) ? spelled : null
}

export function activateTerminalLink(text: string, actions: TerminalLinkActions): void {
  let url: URL
  try {
    url = new URL(text)
  } catch {
    return
  }

  if (url.protocol === 'http:' || url.protocol === 'https:') {
    actions.openExternal(url.href)
    return
  }
  if (url.protocol !== 'file:' || (url.hostname !== '' && url.hostname !== 'localhost')) return

  let path: string
  try {
    path = decodeURIComponent(url.pathname)
  } catch {
    return
  }
  if (!path || path.includes('\0')) return
  const windowsPath = path.replaceAll('\\', '/')
  const isWindows = typeof navigator !== 'undefined' && /Windows/i.test(navigator.userAgent)
  let decodedUrl: string
  try {
    decodedUrl = decodeURIComponent(text)
  } catch {
    return
  }
  const rawFilePath = decodedUrl.slice(decodedUrl.indexOf('://') + 3).replaceAll('\\', '/')
  if (isWindows && [windowsPath, rawFilePath].some((candidate) => /^\/+[?.]\//.test(candidate)))
    return
  if (isWindows && windowsPath.startsWith('//')) return
  const registered = registeredVaultFileUrl(text, actions.paths, actions.root)
  if (registered !== null) {
    actions.openDocument(registered)
    return
  }
  actions.revealLocalFile(path)
}

export interface TerminalUrlLink {
  text: string
  start: number
  end: number
}

export function isTerminalLinkActivation(event: MouseEvent): boolean {
  return event.button === 0 && (event.metaKey || event.ctrlKey)
}

export interface TerminalBufferLine {
  isWrapped: boolean
  getCell(index: number): { getChars(): string; getWidth(): number } | undefined
}

export function wrappedTerminalLine(
  row: number,
  columns: number,
  getLine: (row: number) => TerminalBufferLine | undefined,
): { text: string; cellAt: (offset: number) => { x: number; y: number } | undefined } {
  let firstRow = row
  while (firstRow > 0 && getLine(firstRow)?.isWrapped) firstRow--
  let lastRow = row
  while (getLine(lastRow + 1)?.isWrapped) lastRow++

  let text = ''
  const cells: Array<{ x: number; y: number }> = []
  for (let y = firstRow; y <= lastRow; y++) {
    const line = getLine(y)
    if (!line) continue
    for (let x = 0; x < columns; x++) {
      const cell = line.getCell(x)
      if (!cell || cell.getWidth() === 0) continue
      const chars = cell.getChars() || ' '
      text += chars
      for (let offset = 0; offset < chars.length; offset++) cells.push({ x: x + 1, y: y + 1 })
    }
  }
  return { text, cellAt: (offset) => cells[offset] }
}

export function fileUrlLinks(line: string): TerminalUrlLink[] {
  const links: TerminalUrlLink[] = []
  const candidate = /file:\/\/[^\s<>"']+/gi
  for (const match of line.matchAll(candidate)) {
    let text = match[0]
    while (/[),.;!?\]}]$/.test(text)) text = text.slice(0, -1)
    if (text) links.push({ text, start: match.index, end: match.index + text.length })
  }
  return links
}
