import { Lock, LockOpen, Sparkles, type IconNode } from 'lucide'
import { DRAWER_WIDTH } from '@/plugin-api'
import { ASK_AGENT_PDF, ASK_AGENT_THREAD } from './pdf-comments'
import { MAKE_EDITABLE, MAKE_READ_ONLY } from './pdf-read-only'

export const PDF_DISABLED_CATEGORIES: readonly string[] = [
  'document-open',
  'document-print',
  'document-close',
  'capture',
  'document-export',
  'document-protect',
  'document-capture',
  'document-fullscreen',
  'document-menu',
  'redaction',
  'stamp',
  'form',
  'security',
  'insert-rubber-stamp',
  'insert-image',
  'insert-attachment',
  'mode-insert',
]

const v = (slug: string): string => `var(--${slug})`

export function pdfViewerTheme(mode: 'light' | 'dark') {
  const colors = {
    background: {
      app: v('background'),
      surface: v('background'),
      surfaceAlt: v('background'),
      elevated: v('popover'),
      input: v('input'),
    },
    foreground: {
      primary: v('foreground'),
      secondary: v('muted-foreground'),
      muted: v('muted-foreground'),
      disabled: v('muted-foreground'),
      onAccent: v('primary-foreground'),
    },
    border: {
      default: v('border'),
      subtle: v('divider'),
      strong: v('border'),
    },
    accent: {
      primary: v('primary'),
      primaryHover: v('primary'),
      primaryActive: v('primary'),
      primaryLight: v('selection'),
      primaryForeground: v('primary-foreground'),
    },
    interactive: {
      hover: v('accent'),
      active: v('accent'),
      selected: v('selection'),
      focus: v('ring'),
      focusRing: v('ring'),
    },
    state: {
      error: v('destructive'),
      errorLight: v('destructive'),
    },
    tooltip: {
      background: v('popover'),
      foreground: v('popover-foreground'),
    },
    scrollbar: {
      track: v('background'),
      thumb: v('scrollbar-thumb'),
      thumbHover: v('scrollbar-thumb-hover'),
    },
  }
  return { preference: mode, light: colors, dark: colors }
}

/** @public */
export const PDF_PAGE_PLACEHOLDER_CSS = `[style*="background-color: rgb(255, 255, 255)"] { background-color: ${v('muted')} !important; }`

/** @public */
export const PDF_VIEWPORT_CSS = `.bg-bg-app[style*="overflow: auto"] { scrollbar-gutter: stable; }`

/** @public */
export const PDF_BORDERLESS_CSS = [
  ':is(.border-border-default, .border-border-subtle):not(.bg-bg-input) { border-color: transparent; }',
  ':is(.w-px, .h-px).bg-border-default { background-color: transparent; }',
  '.ring-border-default { --tw-ring-color: transparent; }',
  `.bg-bg-input.border-border-default:not(:focus) { border-color: ${v('divider')}; }`,
  'button:is(.ring-accent, .hover\\:ring-accent:hover) { --tw-ring-color: transparent; }',
  'button.ring-accent { box-shadow: none; }',
  `button.bg-interactive-selected.text-accent { color: ${v('foreground')}; }`,
  'div.bg-interactive-hover { background-color: transparent; }',
  '.outline-border-default { outline-color: transparent; }',
  `[data-sidebar-id], [data-sidebar-id] .bg-bg-surface { background-color: ${v('background')}; }`,
  '[data-sidebar-id] :not(input, textarea) { border-color: transparent !important; }',
  '[data-sidebar-id] :not(.bg-bg-elevated) { box-shadow: none !important; }',
  `[data-sidebar-id] .ring-interactive-focus-ring { background-color: ${v('accent')}; }`,
  `[data-sidebar-id] :is(input, textarea) { border-color: ${v('divider')} !important; }`,
  '[data-sidebar-id="comment-panel"] .rounded-full:is(.bg-bg-surface-alt, .text-white) { display: none; }',
  '[data-sidebar-id="comment-panel"] .sticky.top-0:has(h3) { padding-inline-start: calc(0.25rem + 1px + 1rem); }',
].join('\n')

/** @public */
export const PDF_SCROLLBAR_CSS = [
  ':host *::-webkit-scrollbar { width: 10px; height: 10px; }',
  ':host *::-webkit-scrollbar-track { background: transparent; }',
  ':host *::-webkit-scrollbar-thumb { background: transparent; border-radius: 9999px; border: 3px solid transparent; background-clip: content-box; transition: background-color var(--motion-respond) var(--ease-settle); }',
  `:host *:hover::-webkit-scrollbar-thumb { background: ${v('scrollbar-thumb')}; background-clip: content-box; }`,
  `:host *::-webkit-scrollbar-thumb:hover { background: ${v('scrollbar-thumb-hover')}; background-clip: content-box; }`,
].join('\n')

const SIGNATURE_HEADER = '[data-sidebar-id="signature-panel"] .border-b.p-3:has(> h2)'
/** @public */
export const PDF_SIGNATURE_DIALOG_CSS = [
  `.bg-bg-overlay > .bg-bg-surface { background-color: ${v('popover')}; }`,
  `.bg-bg-overlay :is(canvas.border-border-default, .border-dashed.border-border-default, .border-border-default:has(> input[type="text"])) { background-color: light-dark(${v('muted')}, white); }`,
  `.bg-bg-overlay .border-dashed.border-border-default.border-accent { background-color: ${v('selection')}; }`,
  `${SIGNATURE_HEADER} { display: flex; align-items: center; justify-content: space-between; gap: 8px; }`,
  `${SIGNATURE_HEADER} > button { flex: none; width: 32px; height: 32px; margin: 0; padding: 0; border-radius: 6px; font-size: 0; background-color: transparent; background-image: linear-gradient(${v('foreground')}, ${v('foreground')}), linear-gradient(${v('foreground')}, ${v('foreground')}); background-size: 12px 1.5px, 1.5px 12px; background-position: center; background-repeat: no-repeat; }`,
  `${SIGNATURE_HEADER} > button:hover { background-color: ${v('accent')}; }`,
  `[data-signature-note] { margin: 0; padding: 12px 16px; font-size: 12px; line-height: 1.5; color: ${v('muted-foreground')}; }`,
].join('\n')

export const PDF_FONTS = {
  ui: { family: 'var(--font-sans)', stylesheetUrl: null },
  signature: { stylesheetUrl: null },
}

export const PDF_SIGNATURE_FONT_FAMILIES: readonly string[] = [
  'Caveat',
  'Dancing Script',
  'Great Vibes',
  'Pacifico',
]

export interface PdfToolbarItem {
  type: string
  id: string
  commandId?: string
  items?: PdfToolbarItem[]
  [key: string]: unknown
}

export const ADD_COMMENT = 'holi:add-comment'

export function commentToolActive(state: unknown, documentId: string): boolean {
  const documents = (
    state as {
      plugins?: { annotation?: { documents?: Record<string, { activeToolId?: string | null }> } }
    }
  ).plugins?.annotation?.documents
  return documents?.[documentId]?.activeToolId === 'textComment'
}

const HOLI_BUTTONS: readonly PdfToolbarItem[] = [
  {
    type: 'command-button',
    id: 'signature-button',
    commandId: 'insert:add-signature',
    variant: 'icon',
  },
  {
    type: 'command-button',
    id: 'add-comment-button',
    commandId: ADD_COMMENT,
    variant: 'icon',
  },
  {
    type: 'command-button',
    id: 'make-read-only-button',
    commandId: MAKE_READ_ONLY,
    variant: 'icon',
  },
  {
    type: 'command-button',
    id: 'make-editable-button',
    commandId: MAKE_EDITABLE,
    variant: 'icon',
  },
]

const ASK_BUTTONS: readonly PdfToolbarItem[] = [
  {
    type: 'command-button',
    id: 'ask-agent-thread-button',
    commandId: ASK_AGENT_THREAD,
    variant: 'icon',
  },
  {
    type: 'command-button',
    id: 'ask-agent-pdf-button',
    commandId: ASK_AGENT_PDF,
    variant: 'icon',
  },
]

const COMMENTS_BUTTON = 'comment-button'

export function withHoliButtons(items: readonly PdfToolbarItem[]): PdfToolbarItem[] {
  return items.map((item) => {
    if (item.id !== 'right-group' || item.items === undefined) return item
    const present = new Set(item.items.map((child) => child.id))
    const missing = HOLI_BUTTONS.filter((button) => !present.has(button.id))
    const asks = ASK_BUTTONS.filter((button) => !present.has(button.id))
    if (missing.length === 0 && asks.length === 0) return item
    const children = [...missing, ...item.items]
    const comments = children.findIndex((child) => child.id === COMMENTS_BUTTON)
    const at = comments === -1 ? children.length : comments + 1
    return { ...item, items: [...children.slice(0, at), ...asks, ...children.slice(at)] }
  })
}

const MOVED_TOOLS: ReadonlySet<string> = new Set(['add-comment'])

export function withoutMovedTools(items: readonly PdfToolbarItem[]): PdfToolbarItem[] {
  return items.flatMap((item) => {
    if (MOVED_TOOLS.has(item.id)) return []
    if (item.items === undefined) return [item]
    const kept = withoutMovedTools(item.items)
    return [kept.length === item.items.length ? item : { ...item, items: kept }]
  })
}

const TOOLBAR = '[data-epdf-i$="-toolbar"]'
/** @public */
export const PDF_TOOLBAR_CSS = [
  `:is(${[...HOLI_BUTTONS, ...ASK_BUTTONS].map((b) => `[data-epdf-i="${b.id}"]`).join(', ')}):empty { display: none; }`,
  `${TOOLBAR} { justify-content: center; }`,
  `${TOOLBAR} > [data-epdf-i^="spacer-"] { flex: 0 0 0.5rem; }`,
  `${TOOLBAR} button svg:is(.h-5, .h-4) { width: var(--icon-md); height: var(--icon-md); stroke-width: var(--icon-stroke); }`,
  `${TOOLBAR} button svg { color: ${v('muted-foreground')}; }`,
  `${TOOLBAR} button.bg-interactive-selected { background-color: ${v('accent')}; }`,
  `${TOOLBAR} button:is(:hover, .bg-interactive-selected, [aria-pressed="true"], [data-state="open"]) svg { color: ${v('foreground')}; }`,
].join('\n')

const PDF_SIDEBAR_IDS = [
  'sidebar-panel',
  'annotation-panel',
  'rubber-stamp-panel',
  'signature-panel',
  'search-panel',
  'widget-edit-panel',
  'comment-panel',
  'redaction-panel',
] as const

export const PDF_SIDEBAR_WIDTHS: Readonly<Record<string, { width: string }>> = Object.fromEntries(
  PDF_SIDEBAR_IDS.map((id) => [id, { width: `${DRAWER_WIDTH.default}px` }]),
)

export const PDF_SIDEBAR_LEAVING = 'holi-sidebar-leaving'

const VIEWER_SIDEBAR_WIDTH = `${DRAWER_WIDTH.default}px`

const PDF_SIDEBAR_HEADER = ':is(.border-b.p-3, .border-b.p-4):has(> h2, > .flex > h2)'
/** @public */
export const PDF_SIDEBAR_FORM_CSS = [
  `[data-sidebar-id] ${PDF_SIDEBAR_HEADER} { display: flex; align-items: center; min-height: 44px; padding-block: 0; padding-inline: 12px; border-bottom-color: ${v('drawer-edge')} !important; }`,
  `[data-sidebar-id] ${PDF_SIDEBAR_HEADER} > .flex { flex: 1; min-width: 0; }`,
  `[data-sidebar-id] ${PDF_SIDEBAR_HEADER} h2 { margin: 0; font-size: 12px; line-height: 16px; font-weight: 500; color: ${v('foreground')}; }`,
  `[data-sidebar-id].border-r.border-r { border-right-color: ${v('drawer-edge')} !important; }`,
  `[data-sidebar-id].border-l.border-l { border-left-color: ${v('drawer-edge')} !important; }`,
].join('\n')

/** @public */
export const PDF_SIDEBAR_MOTION_CSS = [
  `[data-sidebar-id] { --holi-sidebar-width: ${VIEWER_SIDEBAR_WIDTH}; }`,
  ...Object.entries(PDF_SIDEBAR_WIDTHS).map(
    ([id, { width }]) => `[data-sidebar-id="${id}"] { --holi-sidebar-width: ${width}; }`,
  ),
  '@keyframes holi-sidebar-in-left { from { margin-inline-start: calc(-1 * var(--holi-sidebar-width)); } }',
  '@keyframes holi-sidebar-in-right { from { margin-inline-end: calc(-1 * var(--holi-sidebar-width)); } }',
  '@keyframes holi-sidebar-out-left { to { margin-inline-start: calc(-1 * var(--holi-sidebar-width)); } }',
  '@keyframes holi-sidebar-out-right { to { margin-inline-end: calc(-1 * var(--holi-sidebar-width)); } }',
  '[data-sidebar-id].border-r { animation: holi-sidebar-in-left var(--motion-slide) var(--ease-slide); }',
  '[data-sidebar-id].border-l { animation: holi-sidebar-in-right var(--motion-slide) var(--ease-slide); }',
  `[data-sidebar-id].border-r.${PDF_SIDEBAR_LEAVING} { animation: holi-sidebar-out-left var(--motion-slide) var(--ease-slide) forwards; }`,
  `[data-sidebar-id].border-l.${PDF_SIDEBAR_LEAVING} { animation: holi-sidebar-out-right var(--motion-slide) var(--ease-slide) forwards; }`,
].join('\n')

const COMMENT_ROW = '[data-sidebar-id="comment-panel"] div:has(> [data-comment-field])'
/** @public */
export const PDF_COMMENT_FIELD_CSS = [
  `${COMMENT_ROW} { gap: 8px; }`,
  `${COMMENT_ROW} > * { margin: 0; }`,
  `${COMMENT_ROW} > input[type="text"] { position: absolute; width: 1px; height: 1px; opacity: 0; pointer-events: none; }`,
  `textarea[data-comment-field] { order: -1; flex: 1; min-width: 0; min-height: 36px; max-height: 176px; field-sizing: content; resize: none; box-sizing: border-box; padding: 7px 12px; border: 1px solid ${v('divider')}; border-radius: 8px; background-color: ${v('input')}; color: ${v('foreground')}; font: inherit; font-size: 14px; line-height: 20px; outline: none; box-shadow: none; }`,
  `textarea[data-comment-field]::placeholder { color: ${v('muted-foreground')}; }`,
].join('\n')

export function singleLine(text: string): string {
  return text.replace(/\r?\n/g, ' ')
}

export const PDF_SHADOW_CSS = [
  PDF_PAGE_PLACEHOLDER_CSS,
  PDF_VIEWPORT_CSS,
  PDF_BORDERLESS_CSS,
  PDF_SCROLLBAR_CSS,
  PDF_SIGNATURE_DIALOG_CSS,
  PDF_TOOLBAR_CSS,
  PDF_SIDEBAR_MOTION_CSS,
  PDF_SIDEBAR_FORM_CSS,
  PDF_COMMENT_FIELD_CSS,
].join('\n')

function iconPaths(node: IconNode): string[] {
  return node.map(([tag, attrs]) => {
    const n = (key: string) => Number(attrs[key] ?? 0)
    if (tag === 'path') return String(attrs.d)
    if (tag === 'circle') {
      const [cx, cy, r] = [n('cx'), n('cy'), n('r')]
      return `M${cx - r} ${cy}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0`
    }
    if (tag === 'rect') {
      const [x, y, w, h] = [n('x'), n('y'), n('width'), n('height')]
      const r = Math.min(n('rx'), w / 2, h / 2)
      const arc = (dx: number, dy: number) => (r === 0 ? '' : `a${r} ${r} 0 0 1 ${dx} ${dy}`)
      return (
        `M${x + r} ${y}h${w - 2 * r}${arc(r, r)}v${h - 2 * r}${arc(-r, r)}` +
        `h${2 * r - w}${arc(-r, -r)}v${2 * r - h}${arc(r, -r)}z`
      )
    }
    throw new Error(`PDF icon: no path for <${tag}>`)
  })
}
const lucideIcon = (node: IconNode) => ({
  paths: iconPaths(node).map((d) => ({ d, stroke: 'currentColor' })),
  strokeWidth: 2,
  strokeLinecap: 'round' as const,
  strokeLinejoin: 'round' as const,
})
export const PDF_ICONS = {
  'holi-lock': lucideIcon(Lock),
  'holi-lock-open': lucideIcon(LockOpen),
  'holi-sparkles': lucideIcon(Sparkles),
}

export const PDF_SIGNATURE_NOTE =
  'A signature you place is saved into this PDF, which is committed to the vault. Anyone with access to the vault can copy it, and removing it later leaves it in the history.'

const VIEWER_RED = '#e44234'

export interface PdfTool {
  id: string
  defaults: Record<string, unknown>
}

export function themedToolDefaults(
  tools: readonly PdfTool[],
  color: string,
): { toolId: string; patch: Record<string, string> }[] {
  return tools.flatMap(({ id, defaults }) => {
    const keys = Object.keys(defaults).filter(
      (key) => typeof defaults[key] === 'string' && defaults[key].toLowerCase() === VIEWER_RED,
    )
    return keys.length === 0
      ? []
      : [{ toolId: id, patch: Object.fromEntries(keys.map((key) => [key, color])) }]
  })
}

export function hexOfRgb(css: string): string | null {
  const match = /^rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\)$/.exec(css.trim())
  if (match === null || (match[4] !== undefined && Number(match[4]) !== 1)) return null
  return `#${match
    .slice(1, 4)
    .map((part) => Number(part).toString(16).padStart(2, '0'))
    .join('')}`
}

const PDF_OPENING_ZOOM_MAX = 1.5

export function openingZoomCap(level: string | number, zoom: number): number | null {
  return level === 'fit-width' && zoom > PDF_OPENING_ZOOM_MAX ? PDF_OPENING_ZOOM_MAX : null
}

export function shortcutOf(event: KeyboardEvent): string | null {
  const parts: string[] = []
  if (event.ctrlKey) parts.push('ctrl')
  if (event.shiftKey) parts.push('shift')
  if (event.altKey) parts.push('alt')
  if (event.metaKey) parts.push('meta')
  let key = event.key.toLowerCase()
  if (key === ' ') key = 'space'
  if (['control', 'shift', 'alt', 'meta'].includes(key)) return null
  return [...parts, key].sort().join('+')
}
