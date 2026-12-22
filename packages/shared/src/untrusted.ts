export const UNTRUSTED_TAG = 'untrusted'

export type UntrustedSource = 'mail' | 'calendar' | 'web'

const MARKER = /<(\s*\/?\s*untrusted)/gi

const attribute = (value: string): string => value.replace(/["<>\r\n]/g, '').trim()

function fenceId(): string {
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
  const body = text.replace(MARKER, '&lt;$1')
  return `<${UNTRUSTED_TAG} id="${id}" source="${source}"${named}>${body}</${UNTRUSTED_TAG} id="${id}">`
}

const UNSEEN = /[\p{C}\p{Zl}\p{Zp}]/gu
const IDENTIFIER_MAX = 100

const seen = (id: string): string => id.replace(UNSEEN, '').trim()

export function isWholeIdentifier(id: string): boolean {
  return id !== '' && id.length <= IDENTIFIER_MAX && seen(id) === id
}

export function quoteIdentifier(id: string): string {
  const bare = seen(id)
  return JSON.stringify(
    bare.length > IDENTIFIER_MAX ? `${bare.slice(0, IDENTIFIER_MAX - 1)}…` : bare,
  )
}
