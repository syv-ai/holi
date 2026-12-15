interface ParsedHotkey {
  mod: boolean
  shift: boolean
  alt: boolean
  key: string
}

/** @public */
export function parseHotkey(spec: string): ParsedHotkey {
  let mod = false
  let shift = false
  let alt = false
  let key = ''
  for (const ch of spec) {
    if (ch === '⌘' || ch === '⌃') mod = true
    else if (ch === '⇧') shift = true
    else if (ch === '⌥') alt = true
    else key += ch
  }
  return { mod, shift, alt, key: key.toLowerCase() }
}

export function matchHotkey(e: KeyboardEvent, spec: string): boolean {
  const p = parseHotkey(spec)
  if (p.mod !== (e.metaKey || e.ctrlKey)) return false
  if (p.shift !== e.shiftKey) return false
  if (p.alt !== e.altKey) return false
  if (e.key.toLowerCase() === p.key) return true
  if (!p.alt) return false
  if (/^[a-z]$/.test(p.key)) return e.code === `Key${p.key.toUpperCase()}`
  if (/^[0-9]$/.test(p.key)) return e.code === `Digit${p.key}`
  return false
}

const KEY_ALIASES: Record<string, string> = {
  '←': 'arrowleft',
  '→': 'arrowright',
  '↑': 'arrowup',
  '↓': 'arrowdown',
}

export function matchShortcutKey(
  e: Pick<KeyboardEvent, 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey' | 'key' | 'code'>,
  spec: string,
  mac: boolean,
): boolean {
  const p = parseHotkey(spec)
  const key = KEY_ALIASES[p.key] ?? p.key
  if (mac) {
    if (e.metaKey !== spec.includes('⌘')) return false
    if (e.ctrlKey !== spec.includes('⌃')) return false
  } else {
    if (e.metaKey || e.ctrlKey !== p.mod) return false
  }
  if (e.altKey !== p.alt) return false
  const symbol = key.length === 1 && !/[a-z0-9]/.test(key)
  if (symbol ? p.shift && !e.shiftKey : e.shiftKey !== p.shift) return false
  if (e.key.toLowerCase() === key) return true
  if (!p.alt) return false
  if (/^[a-z]$/.test(key)) return e.code === `Key${key.toUpperCase()}`
  if (/^[0-9]$/.test(key)) return e.code === `Digit${key}`
  return false
}

const MAC_ORDER = ['⌃', '⌥', '⇧', '⌘']
const PC_NAMES: Record<string, string> = { '⌘': 'Ctrl', '⌃': 'Ctrl', '⌥': 'Alt', '⇧': 'Shift' }
const PC_ORDER = ['Ctrl', 'Alt', 'Shift']

export function hotkeyLabels(spec: string, mac: boolean): string[] {
  const mods: string[] = []
  let key = ''
  for (const ch of spec) {
    if (ch in PC_NAMES) mods.push(ch)
    else key += ch
  }
  const label = key.length === 1 ? key.toUpperCase() : key
  if (mac) {
    const sorted = MAC_ORDER.filter((m) => mods.includes(m))
    return [...sorted, label]
  }
  const names = [...new Set(mods.map((m) => PC_NAMES[m]))]
  return [...PC_ORDER.filter((n) => names.includes(n)), label]
}
