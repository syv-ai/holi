import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { localFaultMessage, SETTINGS_LOCAL_FILE, VAULT_SETTING_DEFAULTS } from '@holi/shared'
import { importFiles, reasonFor } from '../src/main/vault/import-files'
import { createDocument } from '../src/main/vault/new-files'

const dirs: string[] = []
afterAll(async () => {
  for (const d of dirs) await rm(d, { recursive: true, force: true })
})
async function scratch(prefix: string): Promise<string> {
  const d = await mkdtemp(join(tmpdir(), prefix))
  dirs.push(d)
  return d
}

async function localVault(appLocal: string): Promise<string> {
  const root = await scratch('holi-vault-')
  await mkdir(join(root, SETTINGS_LOCAL_FILE, '..'), { recursive: true })
  await writeFile(join(root, SETTINGS_LOCAL_FILE), appLocal, 'utf8')
  return root
}

describe('importFiles', () => {
  it('copies a file in under the folder it was dropped on', async () => {
    const root = await scratch('holi-vault-')
    const outside = await scratch('holi-outside-')
    await writeFile(join(outside, 'notes.md'), '# From elsewhere\n', 'utf8')

    const result = await importFiles(root, [join(outside, 'notes.md')], 'inbox')

    expect(result.imported).toEqual(['inbox/notes.md'])
    expect(await readFile(join(root, 'inbox/notes.md'), 'utf8')).toBe('# From elsewhere\n')
  })

  it('marks a file local when this machine has new files start local', async () => {
    const root = await localVault('newFilesStartLocal: true\n')
    const outside = await scratch('holi-outside-')
    await writeFile(join(outside, 'deck.pdf'), 'pdf\n', 'utf8')
    await writeFile(join(outside, 'Makefile'), 'all:\n', 'utf8')

    const result = await importFiles(
      root,
      [join(outside, 'deck.pdf'), join(outside, 'Makefile')],
      'inbox',
    )

    expect(result.imported).toEqual(['inbox/deck.local.pdf'])
    expect(await readFile(join(root, 'inbox/deck.local.pdf'), 'utf8')).toBe('pdf\n')
    expect(result.skipped.map((skip) => skip.name)).toEqual(['Makefile'])
    await expect(readFile(join(root, 'inbox/Makefile'), 'utf8')).rejects.toThrow()
  })

  it('copies nothing when it cannot tell whether new files start local', async () => {
    const root = await localVault('null\n')
    const outside = await scratch('holi-outside-')
    await writeFile(join(outside, 'deck.pdf'), 'pdf\n', 'utf8')

    await writeFile(join(outside, 'plan.pdf'), 'pdf\n', 'utf8')

    const result = await importFiles(
      root,
      [join(outside, 'deck.pdf'), join(outside, 'plan.pdf')],
      '',
    )

    expect(result).toEqual({
      imported: [],
      skipped: [],
      refused: localFaultMessage('unreadable'),
    })
    await expect(readFile(join(root, 'deck.pdf'), 'utf8')).rejects.toThrow()
  })

  it('refuses a folder as a folder, with new files starting local too', async () => {
    const outside = await scratch('holi-outside-')
    await mkdir(join(outside, 'photos'))
    const plain = await importFiles(await scratch('holi-vault-'), [join(outside, 'photos')], '')
    const local = await importFiles(
      await localVault('newFilesStartLocal: true\n'),
      [join(outside, 'photos')],
      '',
    )

    expect(local.skipped).toEqual(plain.skipped)
    expect(local.skipped).toEqual([{ name: 'photos', reason: reasonFor('EISDIR') }])
  })

  it('names the local file that is in the way', async () => {
    const root = await localVault('newFilesStartLocal: true\n')
    const outside = await scratch('holi-outside-')
    await writeFile(join(root, 'deck.local.pdf'), 'mine\n', 'utf8')
    await writeFile(join(outside, 'deck.pdf'), 'theirs\n', 'utf8')

    const result = await importFiles(root, [join(outside, 'deck.pdf')], '')

    expect(result.skipped).toEqual([{ name: 'deck.pdf', reason: 'deck.local.pdf is already here' }])
    expect(await readFile(join(root, 'deck.local.pdf'), 'utf8')).toBe('mine\n')
  })

  it('refuses to land on a name the vault already uses', async () => {
    const root = await scratch('holi-vault-')
    const outside = await scratch('holi-outside-')
    await writeFile(join(root, 'notes.md'), 'mine\n', 'utf8')
    await writeFile(join(outside, 'notes.md'), 'theirs\n', 'utf8')

    const result = await importFiles(root, [join(outside, 'notes.md')], '')

    expect(result.imported).toEqual([])
    expect(result.skipped).toEqual([{ name: 'notes.md', reason: 'a file of that name is here' }])
    expect(await readFile(join(root, 'notes.md'), 'utf8')).toBe('mine\n')
  })

  it('imports what it can and reports the rest', async () => {
    const root = await scratch('holi-vault-')
    const outside = await scratch('holi-outside-')
    await writeFile(join(root, 'clash.md'), 'mine\n', 'utf8')
    await writeFile(join(outside, 'clash.md'), 'theirs\n', 'utf8')
    await writeFile(join(outside, 'fresh.md'), 'new\n', 'utf8')

    const result = await importFiles(
      root,
      [join(outside, 'clash.md'), join(outside, 'fresh.md')],
      '',
    )

    expect(result.imported).toEqual(['fresh.md'])
    expect(result.skipped.map((s) => s.name)).toEqual(['clash.md'])
  })

  it('refuses a destination folder that resolves outside the vault', async () => {
    const root = await scratch('holi-vault-')
    const outside = await scratch('holi-outside-')
    const source = await scratch('holi-source-')
    await writeFile(join(source, 'notes.md'), 'new\n', 'utf8')
    await symlink(outside, join(root, 'inbox'))

    const result = await importFiles(root, [join(source, 'notes.md')], 'inbox')

    expect(result.imported).toEqual([])
    expect(result.refused).toBeDefined()
    await expect(readFile(join(outside, 'notes.md'), 'utf8')).rejects.toThrow()
  })

  it('says what happened when a folder is dropped in', async () => {
    const root = await scratch('holi-vault-')
    const outside = await scratch('holi-outside-')
    await mkdir(join(outside, 'a-folder'))

    const result = await importFiles(root, [join(outside, 'a-folder')], '')

    expect(result.imported).toEqual([])
    expect(result.skipped).toEqual([{ name: 'a-folder', reason: 'folders are not imported yet' }])
  })

  it('says so when the source has not been downloaded to this Mac', () => {
    expect(reasonFor('ETIMEDOUT')).toBe('not downloaded to this Mac yet')
  })

  it('carries an unmapped code rather than paraphrasing it away', () => {
    expect(reasonFor('EIO')).toBe('could not be copied (EIO)')
    expect(reasonFor(undefined)).toBe('could not be copied')
  })

  it('names the errno for a failure nobody predicted', async () => {
    const root = await scratch('holi-vault-')
    const outside = await scratch('holi-outside-')

    const result = await importFiles(root, [join(outside, 'ghost.pdf')], '')

    expect(result.imported).toEqual([])
    expect(result.skipped).toEqual([{ name: 'ghost.pdf', reason: 'could not be copied (ENOENT)' }])
  })

  it('copies bytes, not text — an image survives the trip', async () => {
    const root = await scratch('holi-vault-')
    const outside = await scratch('holi-outside-')
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0xff, 0xfe])
    await writeFile(join(outside, 'logo.png'), png)

    await importFiles(root, [join(outside, 'logo.png')], 'assets')

    expect(await readFile(join(root, 'assets/logo.png'))).toEqual(png)
  })
})

describe('createDocument', () => {
  it('names and numbers an ordinary note when new files do not start local', async () => {
    const root = await localVault('newFilesStartLocal: false\n')
    expect(await createDocument(root, '')).toEqual({ path: 'Untitled.md' })
    expect(await createDocument(root, '')).toEqual({ path: 'Untitled 2.md' })
  })

  it('allocates distinct names when documents are created concurrently', async () => {
    const root = await localVault('newFilesStartLocal: false\n')

    const paths = await Promise.all(Array.from({ length: 4 }, () => createDocument(root, '')))

    expect(paths.map((result) => result.path).sort()).toEqual([
      'Untitled 2.md',
      'Untitled 3.md',
      'Untitled 4.md',
      'Untitled.md',
    ])
    for (const result of paths) expect(await readFile(join(root, result.path), 'utf8')).toBe('')
  })

  it('names it local when this machine has new files start local', async () => {
    const root = await localVault('newFilesStartLocal: true\n')
    await mkdir(join(root, 'inbox'))

    expect(await createDocument(root, 'inbox')).toEqual({ path: 'inbox/Untitled.local.md' })
    expect(await createDocument(root, 'inbox')).toEqual({ path: 'inbox/Untitled 2.local.md' })
    expect(await readFile(join(root, 'inbox/Untitled.local.md'), 'utf8')).toBe('')
  })

  it.each([null, '', '# nothing set on this machine\n'])(
    'names it as the default does when this machine’s file answers nothing (%j)',
    async (appLocal) => {
      const unanswered =
        appLocal === null ? await scratch('holi-vault-') : await localVault(appLocal)
      const byDefault = await localVault(
        `newFilesStartLocal: ${VAULT_SETTING_DEFAULTS.newFilesStartLocal}\n`,
      )

      expect(await createDocument(unanswered, '')).toEqual(await createDocument(byDefault, ''))
    },
  )

  it.each([
    ['newFilesStartLocal: [true\n', 'unreadable'],
    ['- a list\n', 'unreadable'],
    ['newFilesStartLocal: yes please\n', 'newFilesStartLocal'],
  ] as const)(
    'creates nothing when the personal setting cannot be read (%j)',
    async (text, fault) => {
      const root = await localVault(text)

      expect(await createDocument(root, '')).toEqual({ refused: localFaultMessage(fault) })
      await expect(readFile(join(root, 'Untitled.md'), 'utf8')).rejects.toThrow()
    },
  )
})
