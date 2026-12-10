export function seedFolder(
  raw: Record<string, unknown>,
  inline: Record<string, unknown> = {},
): { once: Record<string, string | Uint8Array>; shipped: Record<string, string> } {
  const once: Record<string, string | Uint8Array> = {}
  const shipped: Record<string, string> = {}

  for (const [key, text] of Object.entries(raw)) {
    if (typeof text !== 'string') throw new Error(`seed file ${key} is not text`)
    const { kind, rel } = place(key)
    if (kind === 'once') once[rel] = text
    else shipped[rel] = text
  }
  for (const [key, url] of Object.entries(inline)) {
    const { kind, rel } = place(key)
    if (kind === 'shipped') throw new Error(`shipped seed file ${key} must be text`)
    once[rel] = decodeDataUrl(key, url)
  }
  return { once, shipped }
}

function place(key: string): { kind: 'once' | 'shipped'; rel: string } {
  const match = /^\.\/vault\/(once|shipped)\/(.+)$/.exec(key)
  if (!match) throw new Error(`seed file ${key} is not under vault/once/ or vault/shipped/`)
  return { kind: match[1] as 'once' | 'shipped', rel: match[2]! }
}

function decodeDataUrl(key: string, url: unknown): Uint8Array {
  const comma = typeof url === 'string' ? url.indexOf(',') : -1
  if (typeof url !== 'string' || !url.startsWith('data:') || comma < 0) {
    throw new Error(`seed file ${key} did not inline as a data URL`)
  }
  if (!url.slice(0, comma).endsWith(';base64')) {
    throw new Error(`seed file ${key} inlined as text, not base64`)
  }
  return Buffer.from(url.slice(comma + 1), 'base64')
}
