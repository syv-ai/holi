export function utf8Encode(value: string): Uint8Array {
  return new Uint8Array(
    Array.from(unescape(encodeURIComponent(value)), (character) => character.charCodeAt(0)),
  )
}

export function utf8Decode(value: Uint8Array): string {
  const hasBom = value[0] === 0xef && value[1] === 0xbb && value[2] === 0xbf
  const content = hasBom ? value.subarray(3) : value
  return `${hasBom ? '\uFEFF' : ''}${decodeURIComponent(
    Array.from(content, (byte) => `%${byte.toString(16).padStart(2, '0')}`).join(''),
  )}`
}
