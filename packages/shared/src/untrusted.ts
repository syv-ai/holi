export const UNTRUSTED_TAG = 'untrusted'

export type UntrustedSource = 'mail' | 'calendar' | 'web'

export function defuseTags(text: string, tags: readonly string[]): string {
  return text.replace(new RegExp(`<(\\s*\\/?\\s*(?:${tags.join('|')}))`, 'gi'), '&lt;$1')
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
