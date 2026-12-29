import type { TextView } from './secrets'

export const UNTRUSTED_TAG = 'untrusted'

export type UntrustedSource = 'mail' | 'calendar' | 'contacts' | 'web'

const literal = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

export function defuseTags(text: string, tags: readonly string[]): string {
  const names = tags.map(literal).join('|')
  const gap = String.raw`[\s\p{Default_Ignorable_Code_Point}]*`
  const tag = new RegExp(`<(${gap})(?=(?:/${gap})?(?:${names})(?![\\w-]))`, 'giu')
  return text.replace(tag, (_open, space: string) => '&lt;' + withoutHidden(space))
}

const attribute = (value: string): string => value.replace(/["<>\r\n]/g, '').trim()

export function fenceId(): string {
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(8))
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
}

export function fenceUntrusted(
  text: string,
  source: UntrustedSource,
  attrs: Record<string, string> = {},
): string {
  if (text === '') return text
  const id = fenceId()
  const named = Object.entries(attrs)
    .map(([key, value]) => [key, attribute(value)] as const)
    .filter(([, value]) => value !== '')
    .map(([key, value]) => ` ${key}="${value}"`)
    .join('')
  const body = defuseTags(text, [UNTRUSTED_TAG])
  return `<${UNTRUSTED_TAG} id="${id}" source="${source}"${named}>${body}</${UNTRUSTED_TAG} id="${id}">`
}

const UNSEEN = /[\p{C}\p{Zl}\p{Zp}]/gu

export function shownIdentifier(id: string): string {
  return id.replace(UNSEEN, '').trim()
}

export function breaksOrReordersText(text: string): boolean {
  return /[\p{Cc}\p{Zl}\p{Zp}\u202a-\u202e\u2066-\u2069]/u.test(text)
}

export function showsNothing(text: string): boolean {
  return shownIdentifier(text) === ''
}

export function isWholeIdentifier(id: string): boolean {
  return id !== '' && shownIdentifier(id) === id
}

export function quoteIdentifier(id: string): string {
  return JSON.stringify(shownIdentifier(id))
}

const escaped = (unseen: string): string =>
  Array.from(
    { length: unseen.length },
    (_, i) => `\\u${unseen.charCodeAt(i).toString(16).padStart(4, '0')}`,
  ).join('')

export function quoteExactIdentifier(id: string): string {
  return JSON.stringify(id).replace(UNSEEN, escaped)
}

const LINE_BREAK = /\r\n?|[\u2028\u2029]/g

export const normalizeShownLineBreaks = (text: string): string => text.replace(LINE_BREAK, '\n')

const TERMINAL_SEQUENCE = [
  '(?:\\x1b\\[|\\x9b)(?:[0-?]+[ -/]*[@-~]|[ABCDHJKm])',
  '(?:\\x1b[\\]PX^_]|[\\x90\\x98\\x9d-\\x9f])[^\\x07\\x1b\\x90\\x98\\x9c-\\x9f\\n]*(?:\\x07|\\x1b\\\\|\\x9c)',
  '\\x1b(?:[()][AB012]|[78=>])',
].join('|')
const ARABIC_SIGNS = '\\u0600-\\u0605\\u06DD\\u08E2'
const HIDDEN = `${TERMINAL_SEQUENCE}|[^\\P{C}\\r\\n\\t${ARABIC_SIGNS}]|\\p{Default_Ignorable_Code_Point}`
const EACH_HIDDEN = new RegExp(HIDDEN, 'gu')

const FLAG = '\\u{1F3F4}[\\u{E0030}-\\u{E0039}\\u{E0061}-\\u{E007A}]{3,6}\\u{E007F}'
const PICTURE = '\\p{Extended_Pictographic}[\\uFE0F\\p{Emoji_Modifier}]*'
const EMOJI = `${FLAG}|${PICTURE}(?:\\u200D${PICTURE})*|[0-9#*]\\uFE0F\\u20E3`
const LETTER = '[\\p{L}\\p{M}\\p{Nd}]'
const LATIN = '[\\p{Script=Latin}0-9]'
const JOINER = `(?<=${LETTER})[\\u200C\\u200D](?=${LETTER})(?:(?!${LATIN})|(?<!${LATIN}.))`
const DIRECTION_MARK = '[\\u200E\\u200F](?![\\u200E\\u200F])'
const KEPT_OR_HIDDEN = new RegExp(`(${EMOJI}|${JOINER}|${DIRECTION_MARK})|${HIDDEN}`, 'gu')
const BLANK = /^[\s\u2800\u{16FE4}\u{1D159}]*$/u

export function withoutHidden(text: string): string {
  return text.replace(EACH_HIDDEN, '')
}

export function shownLines(text: string): string {
  if (BLANK.test(withoutHidden(text))) return ''
  return normalizeShownLineBreaks(text).replace(
    KEPT_OR_HIDDEN,
    (_match, kept: string | undefined) => kept ?? '',
  )
}

function viewWith(text: string, filler: '' | ' '): TextView {
  const view: TextView = { text: '', starts: [], ends: [] }
  let at = 0
  const show = (end: number): void => {
    view.text += text.slice(at, end)
    for (; at < end; at++) {
      view.starts.push(at)
      view.ends.push(at + 1)
    }
  }
  for (const { index, 0: hidden } of text.matchAll(EACH_HIDDEN)) {
    show(index)
    at = index + hidden.length
    if (filler === '') continue
    view.text += filler
    view.starts.push(index)
    view.ends.push(at)
  }
  show(text.length)
  return view
}

export function viewsOfHidden(text: string): TextView[] | undefined {
  if (withoutHidden(text) === text) return undefined
  return [viewWith(text, ''), viewWith(text, ' ')]
}

export function oneLine(text: string): string {
  return shownIdentifier(text.replace(/\s+/gu, ' '))
}
