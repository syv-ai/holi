import { SPLIT_FOCUS_BINDINGS } from '@holi/shared'
import { hotkeyLabels, matchShortcutKey, parseHotkey } from './hotkey'

export type ShortcutGroup =
  'Navigation' | 'Tabs' | 'Split view' | 'Panel' | 'Files' | 'Apps' | 'Help'

export const SHORTCUT_GROUPS: readonly ShortcutGroup[] = [
  'Navigation',
  'Tabs',
  'Split view',
  'Panel',
  'Files',
  'Apps',
  'Help',
]

export interface Shortcut {
  id: string
  label: string
  group: ShortcutGroup
  keys: readonly string[]
  display?: string
  whileTyping?: true
  inTerminal?: true
  capture?: true
  inDialogs?: true
  repeats?: true
  boundBy?: 'menu'
  gesture?: string
  liveWith?: string
  listOnly?: true
  firstKey?: number
}

/** @public */
export function runsFromList(shortcut: Shortcut): boolean {
  return (
    shortcut.gesture === undefined && shortcut.listOnly === undefined && shortcut.keys.length > 0
  )
}

export const SHORTCUTS: readonly Shortcut[] = [
  {
    id: 'shortcuts.show',
    label: 'Show keyboard shortcuts',
    group: 'Help',
    keys: ['?'],
    inDialogs: true,
    listOnly: true,
  },
  {
    id: 'shortcuts.toggle',
    label: 'Show keyboard shortcuts',
    group: 'Help',
    keys: ['⌘/'],
    whileTyping: true,
    inDialogs: true,
    listOnly: true,
  },

  {
    id: 'vim.hints',
    label: 'Show host control hints',
    group: 'Navigation',
    keys: ['f'],
    inDialogs: true,
    capture: true,
  },

  {
    id: 'search.open',
    label: 'Search',
    group: 'Navigation',
    keys: ['⌘K'],
    firstKey: 1,
    whileTyping: true,
    inDialogs: true,
  },
  {
    id: 'sidebar.toggle',
    label: 'Toggle sidebar',
    group: 'Navigation',
    keys: ['⌘B'],
    whileTyping: true,
  },
  {
    id: 'sidebar.documents',
    label: 'Show vault',
    group: 'Navigation',
    keys: ['⇧⌘E'],
    whileTyping: true,
  },
  {
    id: 'agents.overview',
    label: 'Agent sessions',
    group: 'Navigation',
    keys: ['⌘J'],
    firstKey: 3,
    whileTyping: true,
    inTerminal: true,
  },
  {
    id: 'board.open',
    label: 'Open board',
    group: 'Navigation',
    keys: ['⇧⌘B'],
    whileTyping: true,
  },

  {
    id: 'frontPage.open',
    label: 'Open front page',
    group: 'Navigation',
    keys: ['⇧⌘F'],
    whileTyping: true,
  },
  {
    id: 'apps.open',
    label: 'Open apps',
    group: 'Navigation',
    keys: ['⇧⌘A'],
    whileTyping: true,
  },

  {
    id: 'tab.next',
    label: 'Next tab',
    group: 'Tabs',
    keys: ['⌃Tab'],
    whileTyping: true,
    inTerminal: true,
    capture: true,
    repeats: true,
  },
  {
    id: 'tab.previous',
    label: 'Previous tab',
    group: 'Tabs',
    keys: ['⌃⇧Tab'],
    whileTyping: true,
    inTerminal: true,
    capture: true,
    repeats: true,
  },
  {
    id: 'tab.goto',
    label: 'Go to tab 1 to 8, or the last',
    group: 'Tabs',
    keys: ['⌘1', '⌘2', '⌘3', '⌘4', '⌘5', '⌘6', '⌘7', '⌘8', '⌘9'],
    display: '⌘1–9',
    whileTyping: true,
    listOnly: true,
  },
  {
    id: 'tab.close',
    label: 'Close tab',
    group: 'Tabs',
    keys: ['⌘W'],
    boundBy: 'menu',
  },
  {
    id: 'tab.new',
    label: 'New tab or task',
    group: 'Tabs',
    keys: ['⌘T'],
    whileTyping: true,
  },
  {
    id: 'tab.closeAll',
    label: 'Close all tabs',
    group: 'Tabs',
    keys: ['⌥⌘W'],
    whileTyping: true,
  },
  {
    id: 'tab.reopen',
    label: 'Reopen closed tab',
    group: 'Tabs',
    keys: ['⇧⌘T'],
    whileTyping: true,
  },
  {
    id: 'document.reload',
    label: 'Refresh document',
    group: 'Files',
    keys: ['⌘R'],
    boundBy: 'menu',
  },

  {
    id: 'pane.split',
    label: 'Split view',
    group: 'Split view',
    keys: ['⌘\\'],
    whileTyping: true,
  },
  {
    id: 'split.separate',
    label: 'Separate split view',
    group: 'Split view',
    keys: ['⇧⌘|', '⇧⌘\\'],
    display: '⇧⌘\\',
    whileTyping: true,
  },
  {
    id: 'split.next',
    label: 'Focus next view in split',
    group: 'Split view',
    keys: SPLIT_FOCUS_BINDINGS.filter((binding) => binding.id === 'split.next').map(
      (binding) => binding.spec,
    ),
    whileTyping: true,
    capture: true,
    repeats: true,
  },
  {
    id: 'split.previous',
    label: 'Focus previous view in split',
    group: 'Split view',
    keys: SPLIT_FOCUS_BINDINGS.filter((binding) => binding.id === 'split.previous').map(
      (binding) => binding.spec,
    ),
    whileTyping: true,
    capture: true,
    repeats: true,
  },
  {
    id: 'split.gesture.open',
    label: 'Open beside what is in front',
    group: 'Split view',
    keys: [],
    gesture: '⌥-click a document, session or link',
    liveWith: 'pane.split',
  },
  {
    id: 'split.gesture.edge',
    label: 'Split with a tab',
    group: 'Split view',
    keys: [],
    gesture: 'Drag it to an edge or between two views',
    liveWith: 'pane.split',
  },
  {
    id: 'split.gesture.replace',
    label: 'Replace a view in a split',
    group: 'Split view',
    keys: [],
    gesture: 'Drag a tab onto its middle',
    liveWith: 'pane.split',
  },
  {
    id: 'split.gesture.sidebar',
    label: 'Open from the sidebar in a split',
    group: 'Split view',
    keys: [],
    gesture: 'Drag a file or session from the sidebar',
    liveWith: 'pane.split',
  },
  {
    id: 'split.gesture.out',
    label: 'Move a view out of a split',
    group: 'Split view',
    keys: [],
    gesture: 'Drag it from the pill to the tabs',
    liveWith: 'pane.split',
  },

  {
    id: 'panel.terminal',
    label: 'Toggle terminal',
    group: 'Panel',
    keys: ['⌃`'],
    whileTyping: true,
    inTerminal: true,
  },
  {
    id: 'panel.output',
    label: 'Show output',
    group: 'Panel',
    keys: ['⇧⌘U'],
    whileTyping: true,
  },

  {
    id: 'document.new',
    label: 'New document',
    group: 'Files',
    keys: ['⌘N'],
    firstKey: 2,
    whileTyping: true,
  },
  {
    id: 'daily.open',
    label: 'Open today’s note',
    group: 'Files',
    keys: ['⇧⌘D'],
    whileTyping: true,
  },
  {
    id: 'scratchpad.open',
    label: 'Open scratchpad',
    group: 'Files',
    keys: ['⌥⌘S'],
    whileTyping: true,
  },
  {
    id: 'files.rename',
    label: 'Rename selected file',
    group: 'Files',
    keys: ['F2'],
  },
  {
    id: 'files.copyPath',
    label: 'Copy absolute path',
    group: 'Files',
    keys: ['⌥⌘C'],
  },
  {
    id: 'files.copyRelativePath',
    label: 'Copy relative path',
    group: 'Files',
    keys: ['⌥⇧⌘C'],
  },
  {
    id: 'files.collapseAll',
    label: 'Collapse all folders',
    group: 'Files',
    keys: ['⌥⌘←'],
  },
]

export function shortcutCaps(
  id: string,
  mac: boolean,
  table: readonly Shortcut[] = SHORTCUTS,
): string[] | undefined {
  const spec = table.find((shortcut) => shortcut.id === id)?.keys[0]
  return spec === undefined ? undefined : hotkeyLabels(spec, mac)
}

export type KeyTarget = 'page' | 'text' | 'terminal'

export function keyTargetOf(target: EventTarget | null): KeyTarget {
  if (!(target instanceof Element)) return 'page'
  if (target.closest('.xterm') !== null) return 'terminal'
  if (target.closest('.cm-editor') !== null) return 'text'
  if (target.closest('[contenteditable]:not([contenteditable="false"])') !== null) return 'text'
  if (target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement) return 'text'
  if (target instanceof HTMLInputElement) {
    return NON_TEXT_INPUTS.has(target.type) ? 'page' : 'text'
  }
  return 'page'
}

const NON_TEXT_INPUTS = new Set([
  'button',
  'checkbox',
  'color',
  'file',
  'image',
  'radio',
  'range',
  'reset',
  'submit',
])

export interface KeyContext {
  mac: boolean
  target: KeyTarget
  dialogOpen: boolean
  live: ReadonlySet<string>
  capture?: boolean
}

export interface ShortcutMatch {
  shortcut: Shortcut
  index: number
}

function liveCandidates(
  ctx: Pick<KeyContext, 'live' | 'capture'>,
  table: readonly Shortcut[],
): Shortcut[] {
  return table.filter(
    (shortcut) =>
      shortcut.boundBy === undefined &&
      ctx.live.has(shortcut.id) &&
      (shortcut.capture === true) === (ctx.capture === true),
  )
}

export function ownsShortcutKey(
  e: KeyboardEvent,
  ctx: Pick<KeyContext, 'mac' | 'live' | 'capture'>,
  table: readonly Shortcut[] = SHORTCUTS,
): boolean {
  return liveCandidates(ctx, table).some((shortcut) =>
    shortcut.keys.some((spec) => matchShortcutKey(e, spec, ctx.mac)),
  )
}

export function resolveShortcut(
  e: KeyboardEvent,
  ctx: KeyContext,
  table: readonly Shortcut[] = SHORTCUTS,
): ShortcutMatch | null {
  if (e.isComposing || e.defaultPrevented) return null
  const candidates = liveCandidates(ctx, table)
  const exact = (shortcut: Shortcut): boolean =>
    shortcut.keys.some(
      (spec) => matchShortcutKey(e, spec, ctx.mac) && spec.includes('⇧') === e.shiftKey,
    )
  const ordered = [...candidates.filter(exact), ...candidates.filter((s) => !exact(s))]
  for (const shortcut of ordered) {
    const index = shortcut.keys.findIndex((spec) => matchShortcutKey(e, spec, ctx.mac))
    if (index < 0) continue
    if (e.repeat && shortcut.repeats === undefined) return null
    if (ctx.dialogOpen && shortcut.inDialogs === undefined) return null
    if (ctx.target !== 'page' && shortcut.whileTyping === undefined) return null
    if (ctx.target === 'terminal' && e.ctrlKey && shortcut.inTerminal === undefined) return null
    return { shortcut, index }
  }
  return null
}

export function pluginSidebarShortcuts(
  contributions: readonly { id: string; label: string; shortcut?: string }[],
): readonly Shortcut[] {
  const accepted: Shortcut[] = []
  const occupied = [...SHORTCUTS, ...NATIVE_MENU_SHORTCUTS]
  const destinations = new Set<string>()
  for (const app of contributions) {
    const spec = app.shortcut
    if (spec === undefined || !validPluginShortcut(spec)) continue
    if (destinations.has(app.id)) continue
    const candidate: Shortcut = {
      id: `plugin.sidebar.${app.id}`,
      label: `Open ${app.label}`,
      group: 'Apps',
      keys: [spec],
      whileTyping: true,
    }
    if (occupied.some((shortcut) => shortcut.keys.some((key) => shortcutsConflict(key, spec))))
      continue
    occupied.push(candidate)
    accepted.push(candidate)
    destinations.add(app.id)
  }
  return accepted
}

function validPluginShortcut(spec: string): boolean {
  if (spec.length > 16 || !/[⌘⌃⌥]/u.test(spec)) return false
  const modifiers = [...spec].filter((key) => '⌘⌃⇧⌥'.includes(key))
  const key = [...spec].filter((part) => !'⌘⌃⇧⌥'.includes(part)).join('')
  return (
    new Set(modifiers).size === modifiers.length &&
    key.length > 0 &&
    /^[a-z0-9]$|^[`~!@#$%^&*()_+\-=\[\]{};':",./<>?\\|]$|^Arrow(?:Left|Right|Up|Down)$/i.test(key)
  )
}

const NATIVE_MENU_SHORTCUTS: readonly Shortcut[] = [
  ...[
    '⌘Q',
    '⌘H',
    '⌥⌘H',
    '⌃⌘F',
    '⌘M',
    '⌘,',
    '⌘Z',
    '⇧⌘Z',
    '⌘X',
    '⌘C',
    '⌘V',
    '⇧⌘V',
    '⌘A',
    '⌘F',
    '⌘G',
    '⇧⌘G',
    '⌘+',
    '⌘=',
    '⌘-',
    '⌘0',
    '⌥⌘I',
    '⌘W',
    '⇧⌘W',
  ].map((key): Shortcut => ({ id: `native.${key}`, label: '', group: 'Navigation', keys: [key] })),
  ...['⌃Q', '⌃W', '⌃M', '⌃R', '⌃⇧R', '⌃⇧I', '⌃⌘F', '⌃Y', '⌃⇧Z'].map((key): Shortcut => ({
    id: `native.${key}`,
    label: '',
    group: 'Navigation',
    keys: [key],
  })),
]

function shortcutsConflict(left: string, right: string): boolean {
  const keyOf = (spec: string): string =>
    [...spec].filter((part) => !'⌘⌃⇧⌥'.includes(part)).join('')
  const normalize = (key: string): string =>
    ({ '←': 'ArrowLeft', '→': 'ArrowRight', '↑': 'ArrowUp', '↓': 'ArrowDown' })[key] ?? key
  const keys = new Set([normalize(keyOf(left)), normalize(keyOf(right))])
  const codes = new Set<string>([''])
  for (const key of keys) {
    if (/^[a-z0-9]$/i.test(key)) {
      codes.add(/^[a-z]$/i.test(key) ? `Key${key.toUpperCase()}` : `Digit${key}`)
    }
  }
  const keyCandidates = new Set([...keys])
  for (const code of codes) {
    if (code.startsWith('Key')) keyCandidates.add(code.slice(3).toLowerCase())
    if (code.startsWith('Digit')) keyCandidates.add(code.slice(5))
  }
  const specs = [left, right].map((spec) => ({
    spec,
    parsed: parseHotkey(spec),
    glyph: normalize(keyOf(spec)),
  }))
  for (const key of keyCandidates) {
    for (const code of codes) {
      if (/^Arrow(?:Left|Right|Up|Down)$/i.test(key) && code !== '') continue
      for (const mac of [true, false]) {
        const shiftValues = new Set([false, true])
        for (const { parsed, glyph } of specs) {
          if (glyph.length !== 1 || /[a-z0-9]/i.test(glyph) || parsed.shift) {
            for (const value of [...shiftValues])
              if (value !== parsed.shift) shiftValues.delete(value)
          }
        }
        const [first, second] = specs
        const metaKey = mac ? first!.spec.includes('⌘') : false
        const ctrlKey = mac ? first!.spec.includes('⌃') : first!.parsed.mod
        if (
          (mac ? second!.spec.includes('⌘') !== metaKey : second!.parsed.mod !== ctrlKey) ||
          (mac && second!.spec.includes('⌃') !== ctrlKey) ||
          first!.parsed.alt !== second!.parsed.alt
        )
          continue
        for (const shiftKey of shiftValues) {
          const event = {
            key,
            code,
            shiftKey,
            altKey: first!.parsed.alt,
            metaKey,
            ctrlKey,
          }
          if (matchShortcutKey(event, left, mac) && matchShortcutKey(event, right, mac)) return true
        }
      }
    }
  }
  return false
}

export interface ShortcutLine {
  group: ShortcutGroup
  label: string
  specs: string[]
  gesture?: string
  run?: string
}

export function liveShortcuts(
  live: ReadonlySet<string>,
  table: readonly Shortcut[] = SHORTCUTS,
): ShortcutLine[] {
  const lines = new Map<string, ShortcutLine>()
  for (const shortcut of table) {
    const listed =
      live.has(shortcut.id) || (shortcut.liveWith !== undefined && live.has(shortcut.liveWith))
    if (!listed) continue
    const key = `${shortcut.group}:${shortcut.label}`
    const line: ShortcutLine = lines.get(key) ?? {
      group: shortcut.group,
      label: shortcut.label,
      specs: [],
      ...(shortcut.gesture === undefined ? {} : { gesture: shortcut.gesture }),
    }
    line.specs.push(...(shortcut.display === undefined ? shortcut.keys : [shortcut.display]))
    if (line.run === undefined && live.has(shortcut.id) && runsFromList(shortcut)) {
      line.run = shortcut.id
    }
    lines.set(key, line)
  }
  return [...lines.values()]
}
