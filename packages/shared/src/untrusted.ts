export const UNTRUSTED_TAG = 'untrusted'

export type UntrustedSource = 'mail' | 'calendar' | 'web'

const literal = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

export function defuseTags(text: string, tags: readonly string[]): string {
  const names = tags.map(literal).join('|')
  const tag = new RegExp(`<(?=\\s*(?:\\/\\s*)?(?:${names})(?![\\w-]))`, 'gi')
  return text.replace(tag, '&lt;')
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
const EMOJI = '\\p{Extended_Pictographic}[\\uFE0F\\p{Emoji_Modifier}]*'
const EMOJI_OR_UNSEEN = new RegExp(
  `(${EMOJI}(?:\\u200D${EMOJI})*)|[^\\P{C}\\n\\t]|\\p{Default_Ignorable_Code_Point}`,
  'gu',
)

export function shownLines(text: string): string {
  return text
    .replace(LINE_BREAK, '\n')
    .replace(EMOJI_OR_UNSEEN, (_match, emoji: string | undefined) => emoji ?? '')
}

export function oneLine(text: string): string {
  return shownIdentifier(text.replace(/\s+/gu, ' '))
}
