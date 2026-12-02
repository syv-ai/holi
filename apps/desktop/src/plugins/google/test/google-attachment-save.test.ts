import { describe, expect, it } from 'vitest'
import { isLocalOnlyPath } from '@holi/shared'
import { attachmentPath } from '../main/attachment-save'

const none = () => false

describe('attachmentPath', () => {
  it('puts the local marker before the extension', () => {
    expect(attachmentPath('Quarterly report.pdf', 'application/pdf', none)).toBe(
      'attachments/Quarterly report.local.pdf',
    )
    expect(attachmentPath('archive.tar.gz', 'application/gzip', none)).toBe(
      'attachments/archive.tar.local.gz',
    )
  })

  it('numbers a name already taken, keeping the marker', () => {
    const taken = new Set(['attachments/report.local.pdf', 'attachments/report 2.local.pdf'])
    expect(attachmentPath('report.pdf', 'application/pdf', (p) => taken.has(p))).toBe(
      'attachments/report 3.local.pdf',
    )
  })

  it('gives a name without an extension one from its type, else bin', () => {
    expect(attachmentPath('README', 'text/plain', none)).toBe('attachments/README.local.txt')
    expect(attachmentPath('blob', 'application/x-unknown', none)).toBe('attachments/blob.local.bin')
  })

  it('makes a dotfile visible rather than hidden', () => {
    expect(attachmentPath('.bashrc', 'text/plain', none)).toBe('attachments/bashrc.local.txt')
    expect(attachmentPath('.env', 'text/plain', none)).toBe('attachments/env.local.txt')
  })

  it('keeps a sender name from leaving the folder or carrying its own marker', () => {
    expect(attachmentPath('../../etc/passwd', 'text/plain', none)).toBe(
      'attachments/passwd.local.txt',
    )
    expect(attachmentPath('C:\\Users\\x\\notes.txt', 'text/plain', none)).toBe(
      'attachments/notes.local.txt',
    )
    expect(attachmentPath('a<b>:c?.pdf', 'application/pdf', none)).toBe(
      'attachments/a-b--c-.local.pdf',
    )
    expect(attachmentPath('mine.local.pdf', 'application/pdf', none)).toBe(
      'attachments/mine.local.pdf',
    )
    expect(attachmentPath('..', 'application/pdf', none)).toBe('attachments/attachment.local.pdf')
  })

  it('is always a local path', () => {
    for (const name of ['x.pdf', 'x', '.x', '...', 'a.local', 'line\nbreak.txt']) {
      expect(isLocalOnlyPath(attachmentPath(name, 'text/plain', none))).toBe(true)
    }
  })
})
