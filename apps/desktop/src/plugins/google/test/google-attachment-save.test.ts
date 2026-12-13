import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { isLocalOnlyPath } from '@holi/shared'
import { attachmentPath, saveAttachment } from '../main/attachment-save'

let root: string
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'holi-mail-attachment-'))
})
afterEach(async () => rm(root, { recursive: true, force: true }))

const none = () => false

describe('saveAttachment', () => {
  it('creates attachments on first use and saves the attachment bytes', async () => {
    const bytes = Buffer.from([0, 1, 2, 255])
    const result = await saveAttachment(root, {
      filename: 'report.pdf',
      mimeType: 'application/pdf',
      bytes,
    })

    expect(result).toBe('attachments/report.local.pdf')
    expect(await readFile(join(root, result))).toEqual(bytes)
  })

  it('keeps a concurrent writer’s file and retries the next numbered name', async () => {
    await mkdir(join(root, 'attachments'))
    let publishAttempts = 0
    const result = await saveAttachment(
      root,
      { filename: 'report.pdf', mimeType: 'application/pdf', bytes: Buffer.from('mail') },
      async (path, bytes) => {
        publishAttempts++
        if (publishAttempts === 1) {
          await writeFile(path, 'another writer', { flag: 'wx' })
          const error = new Error('destination exists') as NodeJS.ErrnoException
          error.code = 'EEXIST'
          throw error
        }
        await writeFile(path, bytes, { flag: 'wx' })
      },
    )

    expect(result).toBe('attachments/report 2.local.pdf')
    expect(await readFile(join(root, 'attachments/report.local.pdf'), 'utf8')).toBe(
      'another writer',
    )
    expect(await readFile(join(root, result))).toEqual(Buffer.from('mail'))
  })
})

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
