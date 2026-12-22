import { randomBytes } from 'node:crypto'

export type Header = { name: string; value: string }

export interface Part {
  mimeType: string
  headers: Header[]
  filename: string
  data?: Buffer
  parts?: Part[]
}

export interface GmailPart {
  partId: string
  mimeType: string
  filename: string
  headers: Header[]
  body: { size: number; data?: string; attachmentId?: string }
  parts?: GmailPart[]
}

export function leaf(
  mimeType: string,
  content: string | Buffer,
  options: { filename?: string; params?: string; headers?: Header[] } = {},
): Part {
  const filename = options.filename ?? ''
  const type = `${mimeType}${options.params ? `; ${options.params}` : ''}${
    filename ? `; name="${filename}"` : '; charset="UTF-8"'
  }`
  return {
    mimeType,
    filename,
    data: Buffer.isBuffer(content) ? content : Buffer.from(content, 'utf8'),
    headers: [
      { name: 'Content-Type', value: type },
      ...(filename
        ? [
            { name: 'Content-Disposition', value: `attachment; filename="${filename}"` },
            { name: 'Content-Transfer-Encoding', value: 'base64' },
          ]
        : []),
      ...(options.headers ?? []),
    ],
  }
}

export function multipart(subtype: string, parts: Part[]): Part {
  const boundary = `demo-${randomBytes(6).toString('hex')}`
  return {
    mimeType: `multipart/${subtype}`,
    filename: '',
    parts,
    headers: [{ name: 'Content-Type', value: `multipart/${subtype}; boundary="${boundary}"` }],
  }
}

export function toGmail(
  part: Part,
  attachmentId: (data: Buffer) => string,
  partId = '',
): GmailPart {
  const parts = part.parts?.map((child, i) =>
    toGmail(child, attachmentId, partId === '' ? String(i) : `${partId}.${i}`),
  )
  const data = part.data
  const body =
    data === undefined
      ? { size: 0 }
      : part.filename
        ? { size: data.length, attachmentId: attachmentId(data) }
        : { size: data.length, data: data.toString('base64url') }
  return {
    partId,
    mimeType: part.mimeType,
    filename: part.filename,
    headers: part.headers,
    body,
    ...(parts ? { parts } : {}),
  }
}

export function textOf(part: Part, type: string): string | null {
  if (part.mimeType === type && !part.filename && part.data) return part.data.toString('utf8')
  for (const child of part.parts ?? []) {
    const found = textOf(child, type)
    if (found !== null) return found
  }
  return null
}

export function filenamesOf(part: Part): string[] {
  return [part.filename, ...(part.parts ?? []).flatMap(filenamesOf)].filter(Boolean)
}

export function parseRaw(raw: string): Part {
  const [head, body] = splitHead(raw)
  const headers = parseHeaders(head)
  const type = headerValue(headers, 'Content-Type') ?? 'text/plain'
  const mimeType = type.split(';')[0]!.trim().toLowerCase()
  const filename = parameter(headerValue(headers, 'Content-Disposition') ?? '', 'filename') ?? ''
  const boundary = parameter(type, 'boundary')
  if (mimeType.startsWith('multipart/') && boundary) {
    const sections = body.split(`--${boundary}`).slice(1)
    const parts = sections
      .filter((section) => !section.startsWith('--'))
      .map((section) => parseRaw(section.replace(/^\r?\n/, '').replace(/\r?\n$/, '')))
    return { mimeType, headers, filename, parts }
  }
  const encoding = (headerValue(headers, 'Content-Transfer-Encoding') ?? '').toLowerCase()
  const data =
    encoding === 'base64'
      ? Buffer.from(body.replace(/\s+/g, ''), 'base64')
      : encoding === 'quoted-printable'
        ? Buffer.from(
            body
              .replace(/=\r?\n/g, '')
              .replace(/=([0-9A-F]{2})/gi, (_m, hex: string) =>
                String.fromCharCode(parseInt(hex, 16)),
              ),
            'latin1',
          )
        : Buffer.from(body, 'utf8')
  return { mimeType, headers, filename, data }
}

export function headerValue(headers: Header[], name: string): string | undefined {
  return headers.find((h) => h.name.toLowerCase() === name.toLowerCase())?.value
}

function splitHead(raw: string): [string, string] {
  const match = /\r?\n\r?\n/.exec(raw)
  return match ? [raw.slice(0, match.index), raw.slice(match.index + match[0].length)] : [raw, '']
}

function parseHeaders(head: string): Header[] {
  return head
    .replace(/\r?\n[ \t]+/g, ' ')
    .split(/\r?\n/)
    .filter((line) => line.includes(':'))
    .map((line) => {
      const at = line.indexOf(':')
      return { name: line.slice(0, at).trim(), value: decodeWords(line.slice(at + 1).trim()) }
    })
}

function decodeWords(value: string): string {
  return value.replace(/=\?UTF-8\?([BQ])\?([^?]*)\?=/gi, (_m, kind: string, text: string) =>
    kind.toUpperCase() === 'B'
      ? Buffer.from(text, 'base64').toString('utf8')
      : text
          .replace(/_/g, ' ')
          .replace(/=([0-9A-F]{2})/gi, (_n, hex: string) => String.fromCharCode(parseInt(hex, 16))),
  )
}

function parameter(value: string, name: string): string | null {
  const match = new RegExp(`${name}\\*?="?([^";]+)"?`, 'i').exec(value)
  return match ? match[1]! : null
}
