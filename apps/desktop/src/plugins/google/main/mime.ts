import { randomBytes } from 'node:crypto'

export interface MailPart {
  filename: string
  mimeType: string
  data: string
  attachmentId?: string
  disposition?: 'attachment' | 'inline'
  contentId?: string
}

export interface OutgoingMail {
  to: string[]
  subject: string
  body: string
  cc?: string[]
  bcc?: string[]
  inReplyTo?: string
  references?: string[]
  html?: string
  attachments?: MailPart[]
}

const SOURCE_HEADER: [string, string] = ['X-Holi-Source', 'markdown']

const CRLF = '\r\n'

function assertNoNewline(value: string, field: string): void {
  if (/[\r\n]/.test(value)) {
    throw new Error(`${field} contains a newline, which is not allowed in a mail header`)
  }
}

function isAscii(value: string): boolean {
  return !/[^\x00-\x7F]/.test(value)
}

function encodeHeaderWord(value: string): string {
  if (isAscii(value)) return value
  return `=?UTF-8?B?${Buffer.from(value, 'utf8').toString('base64')}?=`
}

interface Body {
  headers: [string, string][]
  content: string
}

function render(body: Body): string {
  const head = body.headers.map(([name, value]) => foldHeader(name, value)).join(CRLF)
  return `${head}${CRLF}${CRLF}${body.content}`
}

function foldHeader(name: string, value: string): string {
  const complete = `${name}: ${value}`
  if (Buffer.byteLength(complete, 'utf8') <= 78) return complete
  const segments: string[] = []
  let start = 0
  let quoted = false
  let escaped = false
  for (let index = 0; index < value.length; index++) {
    const char = value[index]!
    if (escaped) escaped = false
    else if (char === '\\' && quoted) escaped = true
    else if (char === '"') quoted = !quoted
    else if (!quoted && char === ';' && value[index + 1] === ' ') {
      segments.push(value.slice(start, index))
      start = index + 2
      index++
    }
  }
  segments.push(value.slice(start))
  const lines = [`${name}: ${segments.shift()}`]
  for (const segment of segments) {
    const line = lines.at(-1)!
    if (Buffer.byteLength(`${line}; ${segment}`, 'utf8') <= 78) {
      lines[lines.length - 1] = `${line}; ${segment}`
    } else {
      lines[lines.length - 1] = `${line};`
      lines.push(` ${segment}`)
    }
  }
  return lines.join(CRLF)
}

function textBody(mimeType: string, content: string): Body {
  return {
    headers: [
      ['Content-Type', `${mimeType}; charset="UTF-8"`],
      ['Content-Transfer-Encoding', 'base64'],
    ],
    content: wrapBase64(Buffer.from(content, 'utf8').toString('base64')),
  }
}

function quoteParameter(value: string): string {
  return `"${(isAscii(value) ? value : encodeHeaderWord(value)).replace(/[\\"]/g, '\\$&')}"`
}

function extendedParameter(name: string, value: string): string {
  const encoded = [...Buffer.from(value, 'utf8')]
    .map((byte) => {
      const char = String.fromCharCode(byte)
      return /^[A-Za-z0-9!#$&+.^_`|~-]$/.test(char)
        ? char
        : `%${byte.toString(16).toUpperCase().padStart(2, '0')}`
    })
    .join('')
  const chunks: string[] = []
  for (const token of encoded.match(/%[0-9A-F]{2}|./g) ?? []) {
    const current = chunks.at(-1)
    if (current && current.length + token.length <= 48) {
      chunks[chunks.length - 1] = current + token
    } else {
      chunks.push(token)
    }
  }
  return chunks
    .map((chunk, index) => `; ${name}*${index}*=${index === 0 ? "UTF-8''" : ''}${chunk}`)
    .join('')
}

function filenameParameters(name: string, value: string): string {
  const quoted = `${name}=${quoteParameter(value)}`
  const extended = !isAscii(value)
    ? `; ${name}*=UTF-8''${encodeURIComponent(value).replace(/['()*!]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)}`
    : ''
  if (Buffer.byteLength(quoted + extended, 'utf8') <= 60) return `; ${quoted}${extended}`
  return extendedParameter(name, value)
}

function wrapBase64(data: string): string {
  return (data.replace(/\s+/g, '').match(/.{1,76}/g) ?? []).join(CRLF)
}

function attachmentBody(part: MailPart): Body {
  assertNoNewline(part.filename, 'attachment filename')
  assertNoNewline(part.mimeType, 'attachment mimeType')
  return {
    headers: [
      [
        'Content-Type',
        `${part.mimeType}${part.filename === '' ? '' : filenameParameters('name', part.filename)}`,
      ],
      [
        'Content-Disposition',
        `${part.disposition ?? 'attachment'}${part.filename === '' ? '' : filenameParameters('filename', part.filename)}`,
      ],
      ...(part.contentId === undefined ? [] : [['Content-ID', part.contentId] as [string, string]]),
      ['Content-Transfer-Encoding', 'base64'],
    ],
    content: wrapBase64(part.data),
  }
}

function uniqueBoundary(parts: string[], make: () => string): string {
  for (let attempt = 0; attempt < 16; attempt += 1) {
    const boundary = make()
    if (!parts.some((part) => part.includes(boundary))) return boundary
  }
  throw new Error('could not generate a MIME boundary absent from the message')
}

function multipartBody(subtype: string, parts: Body[], boundary: string): Body {
  const rendered = parts.map(render).join(`${CRLF}--${boundary}${CRLF}`)
  return {
    headers: [
      ['Content-Type', `multipart/${subtype}; boundary="${boundary}"`],
      ['Content-Transfer-Encoding', '7bit'],
    ],
    content: `--${boundary}${CRLF}${rendered}${CRLF}--${boundary}--${CRLF}`,
  }
}

function randomBoundary(): string {
  return `----=_Holi_${randomBytes(16).toString('hex')}`
}

export function buildRfc822(
  mail: OutgoingMail,
  makeBoundary: () => string = randomBoundary,
): string {
  for (const address of mail.to) assertNoNewline(address, 'to')
  for (const address of mail.cc ?? []) assertNoNewline(address, 'cc')
  for (const address of mail.bcc ?? []) assertNoNewline(address, 'bcc')
  assertNoNewline(mail.subject, 'subject')
  if (mail.inReplyTo !== undefined) assertNoNewline(mail.inReplyTo, 'inReplyTo')
  for (const reference of mail.references ?? []) assertNoNewline(reference, 'references')

  if (mail.html === '' && mail.body.trim() !== '') {
    throw new Error('html is empty while the body is not — the render produced nothing')
  }

  const headers: [string, string][] = [['To', mail.to.join(', ')]]
  if (mail.cc !== undefined && mail.cc.length > 0) headers.push(['Cc', mail.cc.join(', ')])
  if (mail.bcc !== undefined && mail.bcc.length > 0) headers.push(['Bcc', mail.bcc.join(', ')])
  headers.push(['Subject', encodeHeaderWord(mail.subject)])
  if (mail.inReplyTo !== undefined) headers.push(['In-Reply-To', mail.inReplyTo])
  if (mail.references !== undefined && mail.references.length > 0) {
    headers.push(['References', mail.references.join(' ')])
  }
  headers.push(['MIME-Version', '1.0'])
  headers.push(SOURCE_HEADER)

  const plain = textBody('text/plain', mail.body)
  const content =
    mail.html === undefined || mail.html === ''
      ? plain
      : multipartBody(
          'alternative',
          [plain, textBody('text/html', mail.html)],
          uniqueBoundary([mail.body, mail.html], makeBoundary),
        )

  const attachments = mail.attachments ?? []
  const root =
    attachments.length === 0
      ? content
      : (() => {
          const parts = [content, ...attachments.map(attachmentBody)]
          return multipartBody('mixed', parts, uniqueBoundary(parts.map(render), makeBoundary))
        })()

  return render({ headers: [...headers, ...root.headers], content: root.content })
}

export function toBase64Url(text: string): string {
  return Buffer.from(text, 'utf8').toString('base64url')
}
