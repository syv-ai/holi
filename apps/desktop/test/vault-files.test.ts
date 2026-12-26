import {
  chmod,
  mkdtemp,
  lstat,
  readFile,
  rm,
  stat,
  symlink,
  writeFile,
  mkdir,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { THEME_LOCAL_FILE, vaultRelPath } from '@holi/shared'
import {
  absPathFor,
  isIgnoredPath,
  isNonContentPath,
  isWatchIgnoredPath,
  listFiles,
  moveDocFile,
  removeDocFile,
  toVaultRel,
  writeAtomic,
} from '../src/main/vault/vault-files'

const dirs: string[] = []
afterAll(async () => {
  for (const d of dirs) await rm(d, { recursive: true, force: true })
})
async function scratch(): Promise<string> {
  const d = await mkdtemp(join(tmpdir(), 'holi-vf-'))
  dirs.push(d)
  return d
}

describe('vault-files', () => {
  it('writeAtomic creates parents and leaves no tmp files', async () => {
    const root = await scratch()
    await writeAtomic(root, vaultRelPath('a/b/c.md'), 'hello\n')
    expect(await readFile(join(root, 'a/b/c.md'), 'utf8')).toBe('hello\n')
    expect(await listFiles(root)).toEqual(['a/b/c.md'])
  })

  it.skipIf(process.platform === 'win32').each([0o600, 0o640, 0o755])(
    'keeps the mode %o of the file it replaces',
    async (mode) => {
      const root = await scratch()
      const abs = join(root, 'a.md')
      await writeFile(abs, 'old')
      await chmod(abs, mode)
      await writeAtomic(root, vaultRelPath('a.md'), 'new')
      expect(await readFile(abs, 'utf8')).toBe('new')
      expect((await stat(abs)).mode & 0o777).toBe(mode)
    },
  )

  it.skipIf(process.platform === 'win32')(
    'gives the file that replaces a link the mode of a new file',
    async () => {
      const root = await scratch()
      await writeFile(join(root, 'target.md'), 'old')
      await chmod(join(root, 'target.md'), 0o700)
      await symlink('target.md', join(root, 'a.md'))
      await writeAtomic(root, vaultRelPath('a.md'), 'text')
      await writeAtomic(root, vaultRelPath('new.md'), 'text')
      const replaced = await lstat(join(root, 'a.md'))
      expect(replaced.isFile()).toBe(true)
      expect(replaced.mode).toBe((await stat(join(root, 'new.md'))).mode)
    },
  )

  it('stops after mkdir when the write lease is revoked and leaves existing content intact', async () => {
    const root = await scratch()
    await writeFile(join(root, 'a.md'), 'old')
    let checks = 0
    const assertCurrent = () => {
      checks += 1
      if (checks === 2) throw new Error('revoked')
    }
    await expect(writeAtomic(root, vaultRelPath('a.md'), 'new', assertCurrent)).rejects.toThrow(
      'revoked',
    )
    expect(checks).toBe(2)
    expect(await readFile(join(root, 'a.md'), 'utf8')).toBe('old')
    expect(await listFiles(root)).toEqual(['a.md'])
  })

  it('cleans a temporary write when the lease is revoked after writeFile', async () => {
    const root = await scratch()
    await writeFile(join(root, 'a.md'), 'old')
    let checks = 0
    const assertCurrent = () => {
      checks += 1
      if (checks === 3) throw new Error('revoked')
    }
    await expect(writeAtomic(root, vaultRelPath('a.md'), 'new', assertCurrent)).rejects.toThrow(
      'revoked',
    )
    expect(checks).toBe(3)
    expect(await readFile(join(root, 'a.md'), 'utf8')).toBe('old')
    expect(await listFiles(root)).toEqual(['a.md'])
  })

  it('toVaultRel maps abs→rel and rejects escapes', async () => {
    const root = await scratch()
    expect(toVaultRel(root, join(root, 'notes/x.md'))).toBe('notes/x.md')
    expect(toVaultRel(root, join(root, '..', 'outside.md'))).toBeNull()
    expect(toVaultRel(root, '/etc/passwd')).toBeNull()
  })

  it('isIgnoredPath (what the watcher ignores): local-only, tmp markers, junk', () => {
    expect(isIgnoredPath('USER.local.md')).toBe(true)
    expect(isIgnoredPath('.holi/settings/app.local.yaml')).toBe(true)
    expect(isIgnoredPath('notes/.holi-tmp-abc123')).toBe(true)
    expect(isIgnoredPath('.DS_Store')).toBe(true)
    expect(isIgnoredPath('notes/a.md')).toBe(false)
    expect(isIgnoredPath('.claude/settings.json')).toBe(false)
    expect(isIgnoredPath('USER.md')).toBe(false)
  })

  it('isWatchIgnoredPath: local files stay unwatched, except the theme and a personal app', () => {
    expect(isWatchIgnoredPath('Home.local.app')).toBe(false)
    expect(isWatchIgnoredPath('Me/Home.local.app/index.html')).toBe(false)
    expect(isWatchIgnoredPath(THEME_LOCAL_FILE)).toBe(false)
    expect(isWatchIgnoredPath('.holi/state/context.local.json')).toBe(true)
    expect(isWatchIgnoredPath('USER.local.md')).toBe(true)
    expect(isWatchIgnoredPath('Home.local.app/node_modules/x.js')).toBe(true)
    expect(isWatchIgnoredPath('Home.local.app/.DS_Store')).toBe(true)
    expect(isWatchIgnoredPath('notes/a.md')).toBe(false)
    expect(isWatchIgnoredPath('Budget.app/cache.local.json')).toBe(true)
  })

  it('isNonContentPath (what the store excludes): junk/tmp/dirs, but NOT local-only', () => {
    expect(isNonContentPath('notes/.holi-tmp-abc123')).toBe(true)
    expect(isNonContentPath('.DS_Store')).toBe(true)
    expect(isNonContentPath('node_modules/x/y.js')).toBe(true)
    expect(isNonContentPath('.git/HEAD')).toBe(true)
    expect(isNonContentPath('.holi/settings/theme.local.yaml')).toBe(false)
    expect(isNonContentPath('USER.local.md')).toBe(false)
    expect(isNonContentPath('notes/a.md')).toBe(false)
  })

  it('move + remove', async () => {
    const root = await scratch()
    await writeAtomic(root, vaultRelPath('a.md'), 'x')
    await moveDocFile(root, vaultRelPath('a.md'), vaultRelPath('sub/b.md'))
    expect(await listFiles(root)).toEqual(['sub/b.md'])
    await removeDocFile(root, vaultRelPath('sub/b.md'))
    expect(await listFiles(root)).toEqual([])
    await removeDocFile(root, vaultRelPath('sub/b.md'))
  })

  it('listFiles walks nested dirs and returns /-separated rels', async () => {
    const root = await scratch()
    await mkdir(join(root, 'x/y'), { recursive: true })
    await writeFile(join(root, 'x/y/z.md'), '1')
    await writeFile(join(root, 'top.md'), '2')
    expect((await listFiles(root)).sort()).toEqual(['top.md', 'x/y/z.md'])
  })
})
