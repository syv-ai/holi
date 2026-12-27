import { isUtf8 } from 'node:buffer'

export async function readBoundedJson(stream, maxBytes = 32768) {
  const chunks = []
  let bytes = 0
  for await (const chunk of stream) {
    const buffer = Buffer.from(chunk)
    bytes += buffer.length
    if (bytes > maxBytes) throw new Error('Input exceeds its byte limit')
    chunks.push(buffer)
  }
  const input = Buffer.concat(chunks)
  if (!isUtf8(input)) throw new Error('Input is not valid UTF-8')
  return JSON.parse(input.toString('utf8'))
}
