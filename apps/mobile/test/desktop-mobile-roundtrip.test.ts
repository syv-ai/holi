import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, expect, it } from 'vitest'
import { openRepo } from '../../desktop/src/main/git'
import { createNoteDrafts } from '../app/note-drafts'
import { createVaultStorage } from '../app/vault-storage'
import { nodeFiles } from './native-files-node'
import { vaultRelPath } from '@holi/shared/mobile-path-safety'

const exec = promisify(execFile)
const cleanups: Array<() => Promise<void>> = []
const metadata = {
  message: 'mobile note edit',
  author: { name: 'Holi Test', email: 'holi@example.test' },
}

afterEach(async () => {
  await Promise.all(cleanups.splice(0).map((cleanup) => cleanup()))
})

async function git(cwd: string, ...args: string[]) {
  const result = await exec(
    'git',
    ['-c', 'user.name=Holi Test', '-c', 'user.email=holi@example.test', ...args],
    { cwd },
  )
  return result.stdout.trimEnd()
}

it('round-trips mobile Markdown through desktop Git while keeping local files private', async () => {
  const root = await mkdtemp(join(tmpdir(), 'holi-desktop-mobile-'))
  cleanups.push(() => rm(root, { recursive: true, force: true }))
  const bare = join(root, 'remote.git')
  const desktop = join(root, 'desktop')
  const mobile = join(root, 'mobile')
  await git(root, 'init', '--bare', '--initial-branch=main', bare)
  await git(root, 'clone', bare, desktop)
  await mkdir(join(desktop, 'notes'))
  await writeFile(
    join(desktop, 'notes', 'entry.md'),
    '---\ntags: [field]\n---\n\n# Entry\n\nSee [sibling](sibling.md) and [[Other note]].\n',
  )
  await writeFile(join(desktop, 'notes', 'sibling.md'), '# Sibling\n')
  await writeFile(join(desktop, 'USER.local.md'), 'desktop-only\n')
  await writeFile(join(desktop, '.git', 'info', 'exclude'), 'USER.local.md\n')
  const repo = openRepo(desktop, { identity: { name: 'Holi Test', email: 'holi@example.test' } })
  await repo.commitAll('initial', ['notes/entry.md', 'notes/sibling.md'])
  await git(desktop, 'push', '-u', 'origin', 'main')
  await git(root, 'clone', bare, mobile)
  await git(mobile, 'checkout', '-b', 'main', 'origin/main')
  const storage = createVaultStorage(nodeFiles, { root: mobile, remote: 'holi/notes' })
  const settings = new Map<string, string>()
  let fetched = false
  const drafts = createNoteDrafts({
    remote: 'holi/notes',
    branch: 'main',
    storage,
    settings: {
      get: (key) => settings.get(key),
      set: (key, value) => void settings.set(key, value),
      remove: (key) => void settings.delete(key),
      keys: () => [...settings.keys()],
    },
    commitWorkingCopy: async () => {
      await git(mobile, 'add', '-A')
      const parentOID = await git(mobile, 'rev-parse', 'HEAD')
      const changes = await git(mobile, 'status', '--porcelain')
      if (changes) await git(mobile, '-c', 'core.hooksPath=/dev/null', 'commit', '-m', metadata.message)
      return {
        outcome: changes ? ('committed' as const) : ('unchanged' as const),
        branch: 'main',
        treeOID: await git(mobile, 'rev-parse', 'HEAD^{tree}'),
        parentOID,
        commitOID: await git(mobile, 'rev-parse', 'HEAD'),
      }
    },
    fetchWorkingCopy: async () => {
      await git(mobile, 'fetch', 'origin', 'main')
      fetched = true
    },
    integrateFetched: async () => {
      if (!fetched) throw new Error('fetch required')
      fetched = false
      await git(mobile, 'merge', '--no-edit', 'FETCH_HEAD')
      return null
    },
    publishWorkingCopy: async () => {
      await git(mobile, 'push', 'origin', 'HEAD:main')
    },
    workingCopyStatus: async () => ({
      changes: (await git(mobile, 'status', '--porcelain'))
        .split('\n')
        .filter(Boolean)
        .map((line) => ({
          path: vaultRelPath(line.slice(3)),
          staged: line[0] !== ' ',
          worktree: line[1] !== ' ',
          conflict: line.includes('U'),
        })),
      merge: null,
    }),
  })
  cleanups.push(() => drafts.flushAll())
  const localHook = join(mobile, '.git', 'hooks', 'pre-commit')
  const hookMarker = join(root, 'mobile-hook-ran')
  await writeFile(localHook, `#!/bin/sh\ntouch "${hookMarker}"\n`, { mode: 0o755 })
  const note = await drafts.open('notes/entry.md')
  note.change('Updated mobile body.\n\nSee [sibling](sibling.md) and [[Other note]].')
  await drafts.sync(metadata)
  const received = await readFile(join(desktop, 'notes', 'entry.md'), 'utf8')
  expect(received).toContain('tags: [field]')
  expect(received).toContain('[sibling](sibling.md) and [[Other note]]')
  expect(received).toContain('Updated mobile body.')
  expect(await readFile(join(desktop, 'USER.local.md'), 'utf8')).toBe('desktop-only\n')
  expect(await git(desktop, 'ls-tree', '-r', '--name-only', 'HEAD')).not.toContain('USER.local.md')
  await expect(readFile(hookMarker, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' })
  await writeFile(join(desktop, 'notes', 'sibling.md'), '# Sibling\n\nDesktop update.\n')
  await repo.commitAll('desktop note edit', ['notes/sibling.md'])
  await git(desktop, 'push', 'origin', 'main')
  await drafts.sync(metadata)
  expect(await readFile(join(mobile, 'notes', 'sibling.md'), 'utf8')).toContain('Desktop update.')
  expect(await readFile(join(mobile, 'notes', 'entry.md'), 'utf8')).toContain('Updated mobile body.')
})
