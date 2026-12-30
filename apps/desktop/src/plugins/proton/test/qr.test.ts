import { describe, expect, it } from 'vitest'
import { parseQrTranscript } from '../main/qr'

describe('Proton QR transcript', () => {
  it('converts an upstream-shaped half-block matrix into a quiet-zone SVG', () => {
    const row = '▀▄▀▄▀▄▀▄▀▄▀▄▀▄▀▄▀▄▀▄▀'
    const transcript = `Scan this with a Proton app:\n\n${Array(11).fill(row).join('\n')}\nWaiting for approval.`
    const [svg] = parseQrTranscript(transcript) ?? []
    expect(svg).toContain('aria-label="Proton sign-in QR code"')
    expect(svg).toContain('viewBox="0 0 29 29"')
    expect(svg).not.toContain('Waiting for approval')
  })

  it('rejects malformed or oversized transcript data', () => {
    expect(parseQrTranscript('secret or command output')).toBeNull()
    expect(parseQrTranscript(Array(11).fill('█'.repeat(49)).join('\n'))).toBeNull()
    expect(parseQrTranscript('█'.repeat(65_537))).toBeNull()
  })
})
