import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { importFiles, reasonFor } from '../src/main/vault/import-files'

const dirs: string[] = []
afterAll(async () => {
  for (const d of dirs) await rm(d, { recursive: true, force: true })
})
async function scratch(prefix: string): Promise<string> {
  const d = await mkdtemp(join(tmpdir(), prefix))
  dirs.push(d)
  return d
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
