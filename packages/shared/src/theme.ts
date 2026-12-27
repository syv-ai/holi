export const THEME_FILE = '.holi/settings/theme.css'
export const THEME_LOCAL_FILE = '.holi/settings/theme.local.css'

export type ThemeMode = 'light' | 'dark'

export type ThemeBlock = Record<string, string>

export interface VaultTheme {
  light?: ThemeBlock
  dark?: ThemeBlock
}

export interface ResolvedTheme {
  light: ThemeBlock
  dark: ThemeBlock
  warnings: string[]
}

export const THEME_COLOR_TOKENS = [
  'background',
  'foreground',
  'selected-tab',
  'card',
  'card-foreground',
  'popover',
  'popover-foreground',
  'primary',
  'primary-foreground',
  'brand',
  'secondary',
  'secondary-foreground',
  'muted',
  'muted-foreground',
  'accent',
  'accent-foreground',
  'destructive',
  'destructive-foreground',
  'destructive-solid-foreground',
  'border',
  'divider',
  'drawer-edge',
  'input',
  'ring',
  'scrollbar-thumb',
  'scrollbar-thumb-hover',
  'selection',
  'link',
  'link-missing',
  'task',
  'task-todo',
  'task-doing',
  'task-done',
  'code',
  'comment',
  'comment-background',
] as const

export const THEME_LENGTH_TOKENS = ['radius'] as const

export const THEME_SHADOW_TOKENS = ['shadow-popover', 'shadow-dialog'] as const

export const THEME_TOKENS: readonly string[] = [
  ...THEME_COLOR_TOKENS,
  ...THEME_LENGTH_TOKENS,
  ...THEME_SHADOW_TOKENS,
]

const COLOR_SET = new Set<string>(THEME_COLOR_TOKENS)
const LENGTH_SET = new Set<string>(THEME_LENGTH_TOKENS)
const SHADOW_SET = new Set<string>(THEME_SHADOW_TOKENS)

function isSafeCssValue(v: string): boolean {
  if (typeof v !== 'string') return false
  const trimmed = v.trim()
  if (trimmed === '' || trimmed.length > 200) return false
  if (/[;{}<>@\\]/.test(trimmed)) return false
  if (/url\s*\(/i.test(trimmed)) return false
  if (/expression\s*\(/i.test(trimmed)) return false
  if (trimmed.includes('/*') || trimmed.includes('*/')) return false
  if (/[\n\r\t]/.test(trimmed)) return false
  return true
}

const COLOR_FUNCS = /^(rgb|rgba|hsl|hsla|hwb|lab|lch|oklab|oklch|color)\s*\([^)]*\)$/i
const HEX = /^#([0-9a-fA-F]{3,8})$/
const KEYWORD = /^[a-zA-Z]+$/

const PALETTE = /^color-(?:[a-z]+-\d{2,3}|white|black)$/
const VAR_REF = /^var\(\s*--([A-Za-z][A-Za-z0-9-]*)\s*\)$/
const COLOR_MIX =
  /^color-mix\(\s*in\s+(?:srgb|srgb-linear|oklab|oklch|lab|lch|hsl|hwb)\s*,([\s\S]*)\)$/i
const SHARE = /\s+\d+(?:\.\d+)?%$/

function topLevelArgs(s: string): string[] {
  const out: string[] = []
  let depth = 0
  let start = 0
  for (let i = 0; i < s.length; i++) {
    if (s[i] === '(') depth++
    else if (s[i] === ')') depth--
    else if (s[i] === ',' && depth === 0) {
      out.push(s.slice(start, i))
      start = i + 1
    }
  }
  out.push(s.slice(start))
  return out
}

function isColorLike(v: string): boolean {
  const t = v.trim()
  if (HEX.test(t) || COLOR_FUNCS.test(t) || KEYWORD.test(t)) return true
  const ref = VAR_REF.exec(t)
  if (ref !== null) return COLOR_SET.has(ref[1]!) || PALETTE.test(ref[1]!)
  const mix = COLOR_MIX.exec(t)
  if (mix === null) return false
  const args = topLevelArgs(mix[1]!)
  return args.length === 2 && args.every((arg) => isColorLike(arg.trim().replace(SHARE, '')))
}

const LENGTH = /^(0|-?(\d+\.?\d*|\.\d+)(px|rem|em|%|vh|vw|vmin|vmax))$/

function isLengthLike(v: string): boolean {
  return LENGTH.test(v.trim())
}

function isValidTokenValue(slug: string, value: string): boolean {
  if (!isSafeCssValue(value)) return false
  if (COLOR_SET.has(slug)) return isColorLike(value)
  if (LENGTH_SET.has(slug)) return isLengthLike(value)
  if (SHADOW_SET.has(slug)) return true
  return false
}

const SELECTORS: Readonly<Record<string, ThemeMode>> = Object.freeze({
  "[data-theme='dark']": 'dark',
  '[data-theme="dark"]': 'dark',
  "[data-theme='light']": 'light',
  '[data-theme="light"]': 'light',
})

const COMMENTS = /\/\*[\s\S]*?\*\//g

const BLOCK = /([^{}]+)\{([^{}]*)\}/g

const DECLARATION = /^\s*--([A-Za-z][A-Za-z0-9-]*)\s*:\s*(.+?)\s*$/

export function parseVaultTheme(text: string): VaultTheme | null {
  const out: VaultTheme = {}
  let found = false
  const withoutComments = text.replace(COMMENTS, '')
  for (const [, selector, body] of withoutComments.matchAll(BLOCK)) {
    const mode = SELECTORS[selector!.trim()]
    if (mode === undefined) continue
    found = true
    const block: ThemeBlock = { ...(out[mode] ?? {}) }
    for (const line of body!.split(';')) {
      const m = DECLARATION.exec(line)
      if (m === null) continue
      block[m[1]!] = m[2]!
    }
    out[mode] = block
  }
  return found ? out : null
}

const CONFLICT_MARKER = /^(?:<{7}|={7}|>{7})(?: |$)/m

const DECLARES_TOKEN = /--[A-Za-z][A-Za-z0-9-]*\s*:/

export function isThemeTextReadable(text: string): boolean {
  if (CONFLICT_MARKER.test(text)) return false
  const withoutComments = text.replace(COMMENTS, '')
  for (const [, selector] of withoutComments.matchAll(BLOCK)) {
    if (SELECTORS[selector!.trim()] === undefined) return false
  }
  return !DECLARES_TOKEN.test(withoutComments.replace(BLOCK, ''))
}

function blockOf(theme: VaultTheme | null, mode: ThemeMode): ThemeBlock {
  const block = theme?.[mode]
  if (block === null || typeof block !== 'object' || Array.isArray(block)) return {}
  return block as ThemeBlock
}

function resolveBlock(
  committed: ThemeBlock,
  local: ThemeBlock,
  mode: ThemeMode,
  warnings: string[],
): ThemeBlock {
  const merged: ThemeBlock = { ...committed, ...local }
  const out: ThemeBlock = {}
  for (const [key, value] of Object.entries(merged)) {
    if (!THEME_TOKENS.includes(key)) {
      warnings.push(`dropped unknown token "${key}" (${mode})`)
      continue
    }
    if (typeof value !== 'string' || !isValidTokenValue(key, value)) {
      warnings.push(`dropped invalid value for "${key}" (${mode}): ${JSON.stringify(value)}`)
      continue
    }
    out[key] = value.trim()
  }
  return out
}

export function resolveTheme(
  committedJson: string | null,
  localJson: string | null,
): ResolvedTheme {
  const committed = committedJson === null ? null : parseVaultTheme(committedJson)
  const local = localJson === null ? null : parseVaultTheme(localJson)
  const warnings: string[] = []
  return {
    light: resolveBlock(blockOf(committed, 'light'), blockOf(local, 'light'), 'light', warnings),
    dark: resolveBlock(blockOf(committed, 'dark'), blockOf(local, 'dark'), 'dark', warnings),
    warnings,
  }
}

export function themeBlockToVars(block: ThemeBlock): Record<string, string> {
  const vars: Record<string, string> = {}
  for (const [slug, value] of Object.entries(block)) {
    vars[`--${slug}`] = value
  }
  return vars
}

export interface ThemeTokenGroup {
  title: string
  blurb: string
  tokens: readonly string[]
}

export const THEME_TOKEN_GROUPS: readonly ThemeTokenGroup[] = [
  {
    title: 'Surfaces',
    blurb: 'The page and the things that sit on it.',
    tokens: [
      'background',
      'foreground',
      'selected-tab',
      'card',
      'card-foreground',
      'popover',
      'popover-foreground',
    ],
  },
  {
    title: 'Brand and action',
    blurb: 'The colour this vault is, and the things you can press.',
    tokens: ['primary', 'primary-foreground', 'brand', 'ring', 'selection'],
  },
  {
    title: 'Supporting',
    blurb: 'Quieter fills: a hover, a secondary button, text that is not the point.',
    tokens: [
      'secondary',
      'secondary-foreground',
      'muted',
      'muted-foreground',
      'accent',
      'accent-foreground',
    ],
  },
  {
    title: 'Warnings',
    blurb: 'Destructive actions, and anything that has gone wrong.',
    tokens: ['destructive', 'destructive-foreground', 'destructive-solid-foreground'],
  },
  {
    title: 'Edges',
    blurb: 'What separates one thing from another.',
    tokens: ['border', 'divider', 'drawer-edge', 'input'],
  },
  {
    title: 'Scrollbars',
    blurb: 'The thumb, at rest and under the pointer.',
    tokens: ['scrollbar-thumb', 'scrollbar-thumb-hover'],
  },
  {
    title: 'In a note',
    blurb: 'Links, task orbs, inline code and comments, inside the editor.',
    tokens: [
      'link',
      'link-missing',
      'task',
      'task-todo',
      'task-doing',
      'task-done',
      'code',
      'comment',
      'comment-background',
    ],
  },
  {
    title: 'Chrome',
    blurb: 'Shape and depth rather than colour.',
    tokens: ['radius', 'shadow-popover', 'shadow-dialog'],
  },
]

export const THEME_TOKEN_NOTES: Readonly<Record<string, string>> = Object.freeze({
  primary: 'The brand as a FILL, with primary-foreground on top of it.',
  brand: 'The same brand as TEXT. A fill dark enough to carry pale text is too dark to be text.',
  accent: 'The subtle hover surface, not the brand.',
  divider: 'The seam between two panes. `border` is the edge of an object.',
  'drawer-edge': 'The line beside a sidebar and under its header. Transparent unless set.',
  selection: 'Highlighted text. Follows the brand unless you set it.',
  'selected-tab': 'Selected top-bar tab fill and focused split marker.',
})

export const THEME_TOKEN_ROLES: Readonly<Record<string, string>> = Object.freeze({
  background: 'Page',
  foreground: 'Text',
  'selected-tab': 'Selected tab and focused split marker',
  card: 'Card',
  'card-foreground': 'Text on a card',
  popover: 'Menus and popovers',
  'popover-foreground': 'Text in a menu',
  primary: 'Brand, as a fill',
  'primary-foreground': 'Text on the brand fill',
  brand: 'Brand, as text',
  ring: 'Focus ring',
  selection: 'Selected text',
  secondary: 'Secondary button',
  'secondary-foreground': 'Text on a secondary button',
  muted: 'Quiet fill',
  'muted-foreground': 'Quiet text',
  accent: 'Hover',
  'accent-foreground': 'Text on hover',
  destructive: 'Danger',
  'destructive-foreground': 'Text on danger',
  'destructive-solid-foreground': 'Neutral text on a solid danger fill',
  border: 'Edge of an object',
  divider: 'Seam between panes',
  'drawer-edge': 'Sidebar edge',
  input: 'Field edge',
  'scrollbar-thumb': 'Scrollbar',
  'scrollbar-thumb-hover': 'Scrollbar under the pointer',
  link: 'Link',
  'link-missing': 'Link to nothing',
  task: 'Task link',
  'task-todo': 'To do',
  'task-doing': 'Doing',
  'task-done': 'Done',
  code: 'Inline code',
  comment: 'Comment text',
  'comment-background': 'Comment banner',
  radius: 'Corner rounding',
  'shadow-popover': 'Menu shadow',
  'shadow-dialog': 'Dialog shadow',
})

export function themeTokenLabel(slug: string): string {
  const role = THEME_TOKEN_ROLES[slug]
  if (role !== undefined) return role
  const words = slug.replace(/-/g, ' ')
  return words.charAt(0).toUpperCase() + words.slice(1)
}

export function themeTokenKind(slug: string): 'color' | 'length' | 'shadow' | null {
  if (COLOR_SET.has(slug)) return 'color'
  if (LENGTH_SET.has(slug)) return 'length'
  if (SHADOW_SET.has(slug)) return 'shadow'
  return null
}

export interface ThemePatch {
  light?: Record<string, string | null>
  dark?: Record<string, string | null>
}

function parsePatchJson(json: string): VaultTheme | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(json)
  } catch {
    return null
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return null
  return parsed as VaultTheme
}

export function parseThemePatch(json: string | null): { patch: ThemePatch; warnings: string[] } {
  const warnings: string[] = []
  const patch: ThemePatch = {}
  if (json === null || json.trim() === '') return { patch, warnings }

  const parsed = parsePatchJson(json)
  if (parsed === null) {
    warnings.push('refused a theme patch that is not a JSON object')
    return { patch, warnings }
  }

  for (const mode of ['light', 'dark'] as const) {
    const block: unknown = parsed[mode]
    if (block === undefined) continue
    if (block === null || typeof block !== 'object' || Array.isArray(block)) {
      warnings.push(`refused "${mode}": expected an object`)
      continue
    }
    const out: Record<string, string | null> = {}
    for (const [slug, value] of Object.entries(block as Record<string, unknown>)) {
      if (!THEME_TOKENS.includes(slug)) {
        warnings.push(`refused unknown token "${slug}" (${mode})`)
        continue
      }
      if (value === null) {
        out[slug] = null
        continue
      }
      if (typeof value !== 'string' || !isValidTokenValue(slug, value)) {
        warnings.push(`refused "${slug}" (${mode}): ${JSON.stringify(value)}`)
        continue
      }
      out[slug] = value.trim()
    }
    if (Object.keys(out).length > 0) patch[mode] = out
  }
  return { patch, warnings }
}

function writeThemeText(values: Record<string, unknown>): string {
  const lines: string[] = [
    '/*',
    ...PREAMBLE.map((line) => (line === '' ? ' *' : ` * ${line}`)),
    ' */',
  ]

  for (const mode of ['dark', 'light'] as const) {
    const block = (values[mode] ?? {}) as Record<string, string>
    lines.push('', `[data-theme='${mode}'] {`)
    for (const group of THEME_TOKEN_GROUPS) {
      lines.push('', `  /* ${group.title} — ${group.blurb} */`)
      for (const slug of group.tokens) {
        const note = THEME_TOKEN_NOTES[slug]
        if (note !== undefined) lines.push(`  /* ${note} */`)
        const value = block[slug]
        lines.push(value === undefined ? `  /* --${slug}: ; */` : `  --${slug}: ${value};`)
      }
    }
    const unknown = Object.keys(block).filter((slug) => !THEME_TOKENS.includes(slug))
    if (unknown.length > 0) {
      lines.push('', '  /* Not tokens Holi knows. Kept as you wrote them; see the warnings. */')
      for (const slug of unknown) lines.push(`  --${slug}: ${block[slug]!};`)
    }
    lines.push('}')
  }
  return lines.join('\n') + '\n'
}

const PREAMBLE = [
  'This vault\u2019s theme.',
  '',
  'Every colour and chrome token it can set, grouped the way the Appearance',
  'pane groups them. Holi seeds the shared theme with its own once; after that it',
  'is this vault\u2019s, and Settings, Appearance can reset a mode to Holi\u2019s.',
  'A COMMENTED-OUT declaration is not set here: in the local file the shared',
  'theme shows through, in the shared file Holi\u2019s built-in look.',
  '',
  'A colour is a literal, var() of another colour token or of a Tailwind palette',
  'colour (var(--color-sky-700)), or a color-mix() of two of those.',
  '',
  'Real CSS, and the app reads it as DATA: every declaration is checked against',
  'a fixed whitelist before anything reaches the screen. That is why there is no',
  'token for spacing, size or position, and why a rule you add here for anything',
  'else has no effect \u2014 a theme cannot move or resize anything, by construction.',
  '',
  'Two blocks, one per colour scheme. Holi rewrites this file when a setting',
  'changes and regenerates these notes, so a comment of your own will not last.',
]

export function applyThemePatch(json: string | null, patch: ThemePatch): string {
  const current = json === null ? null : parseVaultTheme(json)
  const next: Record<string, unknown> = { ...(current ?? {}) }
  next.$schema ??= 'holi-theme/v1'

  for (const mode of ['light', 'dark'] as const) {
    const edits = patch[mode]
    if (edits === undefined) continue
    const existing = next[mode]
    const block: Record<string, string> =
      existing !== null && typeof existing === 'object' && !Array.isArray(existing)
        ? { ...(existing as Record<string, string>) }
        : {}
    for (const [slug, value] of Object.entries(edits)) {
      if (value === null) delete block[slug]
      else block[slug] = value
    }
    next[mode] = block
  }

  next.light ??= {}
  next.dark ??= {}
  return writeThemeText(next)
}

export function replaceThemeMode(json: string | null, mode: ThemeMode, block: ThemeBlock): string {
  const current = json === null ? null : parseVaultTheme(json)
  return writeThemeText({
    light: current?.light ?? {},
    dark: current?.dark ?? {},
    [mode]: { ...block },
  })
}
