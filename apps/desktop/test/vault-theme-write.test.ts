import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { resolveTheme } from '@holi/shared'
import { afterEach, describe, expect, it } from 'vitest'
import {
  THEME_FILE,
  THEME_LOCAL_FILE,
  readVaultTheme,
  writeVaultTheme,
} from '../src/main/vault/theme'

const roots: string[] = []
afterEach(async () => {
  await Promise.all(roots.splice(0).map((r) => rm(r, { recursive: true, force: true })))
})

async function vault(files: Record<string, string> = {}): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'holi-theme-write-'))
  roots.push(root)
  await mkdir(join(root, '.holi/settings'), { recursive: true })
  for (const [rel, text] of Object.entries(files)) await writeFile(join(root, rel), text, 'utf8')
  return root
}

const read = (root: string, rel: string) =>
  readFile(join(root, rel), 'utf8').then((t) => resolveTheme(t, null))

const themeCss = (body: Record<string, Record<string, string>>): string =>
  Object.entries(body)
    .map(
      ([mode, block]) =>
        `[data-theme='${mode}'] {\n` +
        Object.entries(block)
          .map(([slug, value]) => `  --${slug}: ${value};`)
          .join('\n') +
        '\n}',
    )
    .join('\n\n')

describe('writeVaultTheme', () => {
  it('creates the committed file when the vault has no theme yet', async () => {
    const root = await vault()

    await writeVaultTheme(root, 'committed', { dark: { primary: '#ff0000' } })

    expect(await read(root, THEME_FILE)).toEqual({
      dark: { primary: '#ff0000' },
      light: {},
      warnings: [],
    })
  })

  it('puts a local write in the local file and leaves the committed one alone', async () => {
    const root = await vault({ [THEME_FILE]: themeCss({ dark: { primary: '#111111' } }) })

    await writeVaultTheme(root, 'local', { dark: { primary: '#ff0000' } })

    expect((await read(root, THEME_LOCAL_FILE)).dark).toEqual({ primary: '#ff0000' })
    expect((await read(root, THEME_FILE)).dark).toEqual({ primary: '#111111' })
  })

  it('keeps tokens the pane never touched', async () => {
    const root = await vault({
      [THEME_FILE]: themeCss({ dark: { primary: '#111111', brand: '#222222' } }),
    })

    await writeVaultTheme(root, 'committed', { dark: { primary: '#ff0000' } })

    expect((await read(root, THEME_FILE)).dark).toEqual({ primary: '#ff0000', brand: '#222222' })
  })

  it('clears a token on null, which is what a reset does', async () => {
    const root = await vault({
      [THEME_FILE]: themeCss({ dark: { primary: '#111111', brand: '#222222' } }),
    })

    await writeVaultTheme(root, 'committed', { dark: { primary: null } })

    expect((await read(root, THEME_FILE)).dark).toEqual({ brand: '#222222' })
  })

  it('does not touch the disk at all for an empty patch', async () => {
    const root = await vault()

    await writeVaultTheme(root, 'committed', {})

    await expect(readFile(join(root, THEME_FILE), 'utf8')).rejects.toThrow()
  })

  it('round-trips: what it writes is what readVaultTheme resolves', async () => {
    const root = await vault()

    await writeVaultTheme(root, 'committed', { dark: { primary: '#ff0000' } })
    await writeVaultTheme(root, 'local', { dark: { brand: '#00ff00' } })

    const resolved = await readVaultTheme(root)
    expect(resolved.dark).toEqual({ primary: '#ff0000', brand: '#00ff00' })
    expect(resolved.warnings).toEqual([])
  })
})
