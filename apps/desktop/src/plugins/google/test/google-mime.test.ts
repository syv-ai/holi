import { describe, expect, it } from 'vitest'
import { buildRfc822, toBase64Url } from '../main/mime'

const BASE = { to: ['ada@syv.ai'], subject: 'Q2 budget', body: 'Here it is.' }

function headersOf(raw: string): Record<string, string> {
  const [head] = raw.split('\r\n\r\n')
  const unfolded = head!.replace(/\r\n[ \t]+/g, ' ')
  const out: Record<string, string> = {}
  for (const line of unfolded.split('\r\n')) {
    const at = line.indexOf(':')
    if (at > 0) out[line.slice(0, at).toLowerCase()] = line.slice(at + 1).trim()
  }
  return out
}

function decodeText(content: string): string {
  return Buffer.from(content.replace(/\r\n/g, ''), 'base64').toString('utf8')
}

function bodyOf(raw: string): string {
  return decodeText(raw.split('\r\n\r\n').slice(1).join('\r\n\r\n'))
}

function partBodyOf(part: string): string {
  return decodeText(part.split('\r\n\r\n').slice(1).join('\r\n\r\n'))
}

describe('buildRfc822', () => {
  it('writes the headers a message needs, separated from the body by a blank line', () => {
    const raw = buildRfc822(BASE)
    const h = headersOf(raw)

    expect(h.to).toBe('ada@syv.ai')
    expect(h.subject).toBe('Q2 budget')
    expect(bodyOf(raw)).toBe('Here it is.')
  })

  it('separates headers with CRLF, not bare newlines', () => {
    const raw = buildRfc822(BASE)

    expect(raw).toContain('\r\n')
    expect(raw.replace(/\r\n/g, '')).not.toContain('\n')
  })

  it('joins several recipients with commas, and carries cc', () => {
    const raw = buildRfc822({ ...BASE, to: ['ada@syv.ai', 'bo@syv.ai'], cc: ['cec@syv.ai'] })
    const h = headersOf(raw)

    expect(h.to).toBe('ada@syv.ai, bo@syv.ai')
    expect(h.cc).toBe('cec@syv.ai')
  })

  it('writes Bcc recipients as a header and rejects header injection', () => {
    const raw = buildRfc822({ ...BASE, bcc: ['hidden@syv.ai'] })
    expect(headersOf(raw).bcc).toBe('hidden@syv.ai')
    expect(() =>
      buildRfc822({ ...BASE, bcc: ['hidden@syv.ai\r\nCc: attacker@example.com'] }),
    ).toThrow(/newline/i)
  })

  it('carries In-Reply-To AND References on a reply', () => {
    const raw = buildRfc822({
      ...BASE,
      inReplyTo: '<msg-2@mail.gmail.com>',
      references: ['<msg-1@mail.gmail.com>', '<msg-2@mail.gmail.com>'],
    })
    const h = headersOf(raw)

    expect(h['in-reply-to']).toBe('<msg-2@mail.gmail.com>')
    expect(h.references).toBe('<msg-1@mail.gmail.com> <msg-2@mail.gmail.com>')
  })

  it('declares a UTF-8 body so a Danish sentence is not mojibake', () => {
    const raw = buildRfc822({ ...BASE, body: 'Vi ses på mødet i går — hilsen Ada' })
    const h = headersOf(raw)

    expect(h['content-type']).toMatch(/text\/plain/)
    expect(h['content-type']).toMatch(/charset="?UTF-8"?/i)
    expect(bodyOf(raw)).toBe('Vi ses på mødet i går — hilsen Ada')
  })

  it('encodes a non-ASCII subject as an RFC 2047 word', () => {
    const raw = buildRfc822({ ...BASE, subject: 'Møde på tirsdag' })
    const h = headersOf(raw)

    expect(h.subject).toMatch(/^=\?UTF-8\?B\?.+\?=$/)
    expect(h.subject).not.toContain('ø')
    const encoded = h.subject!.replace(/^=\?UTF-8\?B\?/, '').replace(/\?=$/, '')
    expect(Buffer.from(encoded, 'base64').toString('utf8')).toBe('Møde på tirsdag')
  })

  it('leaves a plain ASCII subject alone', () => {
    expect(headersOf(buildRfc822(BASE)).subject).toBe('Q2 budget')
  })

  it('rejects a newline in a header rather than sanitising it', () => {
    expect(() => buildRfc822({ ...BASE, subject: 'Hi\r\nBcc: eve@evil.example' })).toThrow(
      /newline/i,
    )
    expect(() => buildRfc822({ ...BASE, subject: 'Hi\nBcc: eve@evil.example' })).toThrow(/newline/i)
    expect(() => buildRfc822({ ...BASE, to: ['ada@syv.ai\r\nBcc: eve@evil.example'] })).toThrow(
      /newline/i,
    )
  })

  it('does not reject a newline in the body — that is just a paragraph', () => {
    expect(() => buildRfc822({ ...BASE, body: 'One.\n\nTwo.' })).not.toThrow()
  })
})

function fixedBoundaries(...names: string[]): () => string {
  let next = 0
  return () => names[next++] ?? `exhausted-${next}`
}

function partsOf(raw: string, boundary: string): string[] {
  return raw
    .split(`--${boundary}`)
    .slice(1, -1)
    .map((part) => part.replace(/^\r\n/, ''))
}

describe('buildRfc822 — the marker', () => {
  it('writes X-Holi-Source on a single-part message', () => {
    expect(headersOf(buildRfc822(BASE))['x-holi-source']).toBe('markdown')
  })

  it('writes X-Holi-Source on an alternative message', () => {
    const raw = buildRfc822({ ...BASE, html: '<p>Here it is.</p>' })

    expect(headersOf(raw)['x-holi-source']).toBe('markdown')
  })

  it('writes X-Holi-Source on a mixed message', () => {
    const raw = buildRfc822({
      ...BASE,
      html: '<p>Here it is.</p>',
      attachments: [{ filename: 'q2.pdf', mimeType: 'application/pdf', data: 'AAEC' }],
    })

    expect(headersOf(raw)['x-holi-source']).toBe('markdown')
  })
})

describe('buildRfc822 — single part, unchanged', () => {
  it('is byte-exact when neither html nor attachments are supplied', () => {
    expect(buildRfc822(BASE)).toBe(
      [
        'To: ada@syv.ai',
        'Subject: Q2 budget',
        'MIME-Version: 1.0',
        'X-Holi-Source: markdown',
        'Content-Type: text/plain; charset="UTF-8"',
        'Content-Transfer-Encoding: base64',
        '',
        Buffer.from('Here it is.', 'utf8').toString('base64'),
      ].join('\r\n'),
    )
  })

  it('takes the single-part path when attachments is present but empty', () => {
    expect(buildRfc822({ ...BASE, attachments: [] })).toBe(buildRfc822(BASE))
  })
})

describe('buildRfc822 — multipart/alternative', () => {
  const MAIL = { ...BASE, body: 'Here it is.', html: '<p>Here it is.</p>' }

  it('declares multipart/alternative with the generated boundary', () => {
    const h = headersOf(buildRfc822(MAIL, fixedBoundaries('ALT')))

    expect(h['content-type']).toBe('multipart/alternative; boundary="ALT"')
    expect(h['content-transfer-encoding']).toBe('7bit')
  })

  it('puts text/plain before text/html', () => {
    const parts = partsOf(buildRfc822(MAIL, fixedBoundaries('ALT')), 'ALT')

    expect(parts).toHaveLength(2)
    expect(parts[0]).toMatch(/^Content-Type: text\/plain; charset="UTF-8"/)
    expect(parts[1]).toMatch(/^Content-Type: text\/html; charset="UTF-8"/)
  })

  it('carries the markdown in the plain part and the html in the html part', () => {
    const parts = partsOf(buildRfc822(MAIL, fixedBoundaries('ALT')), 'ALT')

    expect(partBodyOf(parts[0]!)).toBe('Here it is.')
    expect(partBodyOf(parts[1]!)).toBe('<p>Here it is.</p>')
  })

  it('declares UTF-8 on both parts, so Danish survives either way', () => {
    const danish = { ...MAIL, body: 'på mødet', html: '<p>på mødet</p>' }
    const parts = partsOf(buildRfc822(danish, fixedBoundaries('ALT')), 'ALT')

    for (const part of parts) {
      expect(part).toMatch(/charset="UTF-8"/)
      expect(part).toMatch(/Content-Transfer-Encoding: base64/)
      expect(partBodyOf(part)).toContain('på mødet')
    }
  })

  it('closes with the terminating delimiter, CRLF throughout', () => {
    const raw = buildRfc822(MAIL, fixedBoundaries('ALT'))

    expect(raw).toContain('\r\n--ALT--\r\n')
    expect(raw.replace(/\r\n/g, '')).not.toContain('\n')
  })

  it('regenerates a boundary that occurs in a part, rather than hoping', () => {
    const raw = buildRfc822(
      { ...MAIL, body: 'delimiters: --COLLIDE and --ALSO-COLLIDE, apparently' },
      fixedBoundaries('COLLIDE', 'ALSO-COLLIDE', 'SAFE'),
    )

    expect(headersOf(raw)['content-type']).toBe('multipart/alternative; boundary="SAFE"')
    expect(partsOf(raw, 'SAFE')).toHaveLength(2)
  })

  it('rejects an empty html part when there was body text to render', () => {
    expect(() => buildRfc822({ ...BASE, html: '' })).toThrow(/html/i)
  })

  it('sends an empty message as a single part rather than refusing it', () => {
    const raw = buildRfc822({ ...BASE, body: '', html: '' })

    expect(headersOf(raw)['content-type']).toBe('text/plain; charset="UTF-8"')
  })

  it('emits no line over 998 octets, however long the paragraph', () => {
    const paragraph = 'ni har en meget lang sætning her — '.repeat(80)
    const raw = buildRfc822({ ...BASE, body: paragraph, html: `<p>${paragraph}</p>` })

    for (const line of raw.split('\r\n')) {
      expect(Buffer.byteLength(line, 'utf8'), line.slice(0, 60)).toBeLessThanOrEqual(998)
    }
  })

  it('treats a whitespace-only body as empty rather than as a failed render', () => {
    for (const body of ['   ', '\t', '\n\n']) {
      expect(() => buildRfc822({ ...BASE, body, html: '' })).not.toThrow()
    }
  })
})

describe('buildRfc822 — multipart/mixed', () => {
  const PDF = { filename: 'q2.pdf', mimeType: 'application/pdf', data: 'AAECAwQ=' }
  const MAIL = { ...BASE, html: '<p>Here it is.</p>', attachments: [PDF] }

  it('wraps the alternative as the first part of the mixed message', () => {
    const raw = buildRfc822(MAIL, fixedBoundaries('ALT', 'MIX'))
    const h = headersOf(raw)

    expect(h['content-type']).toBe('multipart/mixed; boundary="MIX"')

    const parts = partsOf(raw, 'MIX')
    expect(parts).toHaveLength(2)
    expect(parts[0]).toMatch(/^Content-Type: multipart\/alternative; boundary="ALT"/)
    expect(partsOf(parts[0]!, 'ALT')).toHaveLength(2)
  })

  it('attaches the file with a filename, a disposition and base64 encoding', () => {
    const attachment = partsOf(buildRfc822(MAIL, fixedBoundaries('ALT', 'MIX')), 'MIX')[1]!

    expect(attachment).toMatch(/Content-Type: application\/pdf; name="q2.pdf"/)
    expect(attachment).toMatch(/Content-Disposition: attachment; filename="q2.pdf"/)
    expect(attachment).toMatch(/Content-Transfer-Encoding: base64/)
    expect(attachment).toContain('\r\n\r\nAAECAwQ=')
  })

  it('continues long Unicode filenames without breaking UTF-8 or line limits', () => {
    const filename = `${'界'.repeat(80)}.pdf`
    const raw = buildRfc822(
      { ...BASE, attachments: [{ ...PDF, filename }] },
      fixedBoundaries('MIX'),
    )
    const part = partsOf(raw, 'MIX')[1]!
    const disposition = headersOf(part)['content-disposition']!
    const continuations = [...disposition.matchAll(/filename\*(\d+)\*=([^;]+)/g)]
      .sort((a, b) => Number(a[1]) - Number(b[1]))
      .map((match) => match[2]!.trim())
    const encoded = continuations.join('').replace(/^UTF-8''/, '')

    expect(continuations.length).toBeGreaterThan(1)
    expect(Buffer.from(decodeURIComponent(encoded), 'utf8').toString('utf8')).toBe(filename)
    expect([...Buffer.from(decodeURIComponent(encoded), 'utf8')]).toEqual([
      ...Buffer.from(filename),
    ])
    expect(headersOf(part)['content-type']).toContain("name*0*=UTF-8''")
    for (const line of raw.split('\r\n')) {
      expect(Buffer.byteLength(line, 'utf8')).toBeLessThanOrEqual(998)
      if (/^(Content-(?:Type|Disposition):| )/.test(line)) {
        expect(Buffer.byteLength(line, 'utf8')).toBeLessThanOrEqual(78)
      }
    }
  })

  it('preserves quoted ASCII filenames and escapes quote and backslash', () => {
    const filename = 'report; final "quoted" \\ copy.pdf'
    const attachment = partsOf(
      buildRfc822({ ...BASE, attachments: [{ ...PDF, filename }] }, fixedBoundaries('MIX')),
      'MIX',
    )[1]!

    expect(headersOf(attachment)['content-disposition']).toContain(
      'filename="report; final \\"quoted\\" \\\\ copy.pdf"',
    )
  })

  it('never splits an RFC 2231 percent-encoding triplet across continuations', () => {
    const filename = `${'é'.repeat(50)}.pdf`
    const attachment = partsOf(
      buildRfc822({ ...BASE, attachments: [{ ...PDF, filename }] }, fixedBoundaries('MIX')),
      'MIX',
    )[1]!
    const values = [...attachment.matchAll(/filename\*\d+\*=([^;\r\n]+)/g)].map((match) =>
      match[1]!.trim(),
    )

    expect(values.length).toBeGreaterThan(1)
    for (const value of values)
      expect(value).toMatch(/^(?:UTF-8'')?(?:%[\dA-F]{2}|[A-Za-z0-9!#$&+.^_`|~-])*$/)
  })

  it('wraps base64 at 76 columns', () => {
    const long = { ...PDF, data: 'A'.repeat(500) }
    const attachment = partsOf(
      buildRfc822({ ...MAIL, attachments: [long] }, fixedBoundaries('ALT', 'MIX')),
      'MIX',
    )[1]!
    const lines = attachment.split('\r\n\r\n').slice(1).join('\r\n\r\n').trim().split('\r\n')

    expect(lines.length).toBeGreaterThan(1)
    for (const line of lines) expect(line.length).toBeLessThanOrEqual(76)
    expect(lines.join('')).toBe('A'.repeat(500))
  })

  it('uses a plain-text first part when there is no html', () => {
    const raw = buildRfc822({ ...BASE, attachments: [PDF] }, fixedBoundaries('MIX'))

    const parts = partsOf(raw, 'MIX')
    expect(headersOf(raw)['content-type']).toBe('multipart/mixed; boundary="MIX"')
    expect(parts[0]).toMatch(/^Content-Type: text\/plain; charset="UTF-8"/)
  })

  it('picks a mixed boundary that does not occur in the attachment data', () => {
    const raw = buildRfc822(
      { ...MAIL, attachments: [{ ...PDF, data: 'COLLIDE' }] },
      fixedBoundaries('ALT', 'COLLIDE', 'SAFE'),
    )

    expect(headersOf(raw)['content-type']).toBe('multipart/mixed; boundary="SAFE"')
  })

  it('rejects a newline smuggled through a filename', () => {
    expect(() =>
      buildRfc822({ ...MAIL, attachments: [{ ...PDF, filename: 'a"\r\nBcc: eve@evil.example' }] }),
    ).toThrow(/newline/i)
  })
})

describe('toBase64Url', () => {
  it('uses the URL alphabet and drops the padding', () => {
    const text = 'ÿï¾'

    const out = toBase64Url(text)

    expect(out).not.toMatch(/[+/=]/)
  })

  it('round-trips a built message byte for byte', () => {
    const raw = buildRfc822({ ...BASE, body: 'Vi ses på mødet — Ada' })

    const decoded = Buffer.from(toBase64Url(raw), 'base64url').toString('utf8')

    expect(decoded).toBe(raw)
  })

  it('encodes non-ASCII as UTF-8 bytes, not as code units', () => {
    const decoded = Buffer.from(toBase64Url('ø'), 'base64url')

    expect([...decoded]).toEqual([0xc3, 0xb8])
  })
})
