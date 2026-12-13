import { execFileSync } from 'node:child_process'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { readMailFiles } from '../main/mail-local-attachments'

describe('local mail attachments', () => {
  let root: string | null = null

  afterEach(async () => {
    if (root !== null) await rm(root, { recursive: true, force: true })
    root = null
  })

  it('returns selected file bytes as a filename and standard base64 snapshot', async () => {
    root = await mkdtemp(join(tmpdir(), 'holi-mail-attachment-'))
    const path = join(root, 'résumé.txt')
    await writeFile(path, 'mail attachment')

    await expect(readMailFiles([path])).resolves.toEqual([
      {
        filename: 'résumé.txt',
        mimeType: 'text/plain',
        data: Buffer.from('mail attachment').toString('base64'),
      },
    ])
  })

  it.skipIf(process.platform !== 'win32')(
    'rejects secret directories selected through native Windows separators',
    async () => {
      root = await mkdtemp(join(tmpdir(), 'holi-mail-attachment-'))
      const secrets = join(root, '.secrets')
      await mkdir(secrets)
      const child = join(secrets, 'token.txt')
      await writeFile(child, 'secret')

      await expect(readMailFiles([child.replaceAll('/', '\\')])).rejects.toMatchObject({
        code: 'FORBIDDEN',
      })
    },
  )

  it.skipIf(process.platform === 'win32')('rejects a selected FIFO without blocking', async () => {
    root = await mkdtemp(join(tmpdir(), 'holi-mail-attachment-'))
    const fifo = join(root, 'pipe.txt')
    execFileSync('mkfifo', [fifo])

    await expect(readMailFiles([fifo])).rejects.toMatchObject({ code: 'FORBIDDEN' })
  })

  it('rejects selected secret files without returning any partial attachment set', async () => {
    root = await mkdtemp(join(tmpdir(), 'holi-mail-attachment-'))
    const safe = join(root, 'safe.txt')
    const secrets = join(root, '.secrets')
    await mkdir(secrets)
    await writeFile(safe, 'safe')
    await writeFile(join(secrets, 'token.txt'), 'secret')

    await expect(readMailFiles([safe, join(secrets, 'token.txt')])).rejects.toMatchObject({
      code: 'FORBIDDEN',
    })
  })
})
