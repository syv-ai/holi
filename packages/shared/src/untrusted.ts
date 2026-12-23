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

const seen = (id: string): string => id.replace(UNSEEN, '').trim()

export function isWholeIdentifier(id: string): boolean {
  return id !== '' && seen(id) === id
}

export function quoteIdentifier(id: string): string {
  return JSON.stringify(seen(id))
}

export function oneLine(text: string): string {
  return seen(text.replace(/\s+/gu, ' '))
}

export function quoteExactly(id: string): string {
  return JSON.stringify(id).replace(UNSEEN, (unseen) =>
    Array.from(
      { length: unseen.length },
      (_, unit) => `\\u${unseen.charCodeAt(unit).toString(16).padStart(4, '0')}`,
    ).join(''),
  )
}
