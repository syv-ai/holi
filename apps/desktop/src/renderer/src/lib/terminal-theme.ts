import type { ITheme, Terminal } from '@xterm/xterm'

export function suppressTerminalColorQueries(term: Pick<Terminal, 'parser'>): () => void {
  const handlers = [
    term.parser.registerOscHandler(10, (data) => data === '?'),
    term.parser.registerOscHandler(11, (data) => data === '?'),
    term.parser.registerOscHandler(4, (data) => /^(?:\d+;\?)(?:;\d+;\?)*$/.test(data)),
    term.parser.registerCsiHandler(
      { final: 'c' },
      (params) => params.length === 0 || (params.length === 1 && params[0] === 0),
    ),
  ]
  return () => handlers.forEach((handler) => handler.dispose())
}

const ANSI = [
  'black',
  'red',
  'green',
  'yellow',
  'blue',
  'magenta',
  'cyan',
  'white',
  'brightBlack',
  'brightRed',
  'brightGreen',
  'brightYellow',
  'brightBlue',
  'brightMagenta',
  'brightCyan',
  'brightWhite',
] as const

const tokenOf = (slot: string) =>
  `--terminal-${slot.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`

let probe: CanvasRenderingContext2D | null | undefined

function toHex(color: string, alpha = true): string | null {
  if (color.trim() === '') return null
  if (probe === undefined) {
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = 1
    try {
      probe = canvas.getContext('2d', { willReadFrequently: true })
    } catch {
      probe = null
    }
  }
  if (probe === null) return null
  probe.clearRect(0, 0, 1, 1)
  probe.fillStyle = '#00000000'
  probe.fillStyle = color
  probe.fillRect(0, 0, 1, 1)
  const [r, g, b, a] = probe.getImageData(0, 0, 1, 1).data
  const hex = (n: number | undefined) => (n ?? 0).toString(16).padStart(2, '0')
  return alpha ? `#${hex(r)}${hex(g)}${hex(b)}${hex(a)}` : `#${hex(r)}${hex(g)}${hex(b)}`
}

export function terminalTheme(mount: HTMLElement): ITheme {
  const style = getComputedStyle(mount)
  const token = (name: string) => toHex(style.getPropertyValue(name)) ?? undefined
  const rootStyle = getComputedStyle(document.documentElement)
  const surface =
    toHex(rootStyle.getPropertyValue('--background'), false) ??
    toHex(rootStyle.backgroundColor, false) ??
    '#000000'
  const text = toHex(style.color) ?? undefined
  const theme: ITheme = {
    background: `${surface}00`,
    foreground: text,
    cursor: text,
    cursorAccent: token('--background'),
    selectionBackground: token('--terminal-selection'),
  }
  for (const slot of ANSI) theme[slot] = token(tokenOf(slot))
  return theme
}

export function watchTerminalTheme(
  mount: HTMLElement,
  update: (theme: ITheme) => void,
): () => void {
  const root = document.documentElement
  let frame = 0
  const observer = new MutationObserver(() => {
    cancelAnimationFrame(frame)
    frame = requestAnimationFrame(() => update(terminalTheme(mount)))
  })
  observer.observe(root, { attributes: true, attributeFilter: ['data-theme', 'style'] })
  return () => {
    observer.disconnect()
    cancelAnimationFrame(frame)
  }
}

export function terminalFont(mount: HTMLElement): string {
  const family = getComputedStyle(mount).getPropertyValue('--font-mono').trim()
  return family || 'ui-monospace, SFMono-Regular, Menlo, monospace'
}
