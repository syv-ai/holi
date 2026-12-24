import { lstat, mkdir, readFile, realpath, writeFile } from 'node:fs/promises'
import { dirname, join, relative, resolve } from 'node:path'
import { isLocalOnlyPath, vaultRelPath } from '@holi/shared'
import { resolveRelative } from '@holi/shared/path-safety-node'
import { runGit, type GitRepo } from '../git'
import { GITIGNORE, vaultGitignore } from './seed/core'
import { readIfPresent, writeAtomic } from './vault-files'

export async function installLocalExcludes(root: string): Promise<void> {
  const file = resolve(root, await runGit(root, ['rev-parse', '--git-path', 'info/exclude']))
  const existing = await readFile(file, 'latin1').catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return null
    throw error
  })
  const next = vaultGitignore(existing)
  if (next === null) return
  await mkdir(dirname(file), { recursive: true })
  await writeFile(file, next, 'latin1')
}

export async function replaceLinkedIgnoreFile(repo: GitRepo): Promise<void> {
  const entry = await lstat(join(repo.root, GITIGNORE)).catch(() => null)
  if (!entry?.isSymbolicLink()) return
  if ((await repo.status()).syncBlockedReason !== undefined) return
  const rel = vaultRelPath(GITIGNORE)
  const target = relative(await realpath(repo.root), await resolveRelative(repo.root, rel))
  if (isLocalOnlyPath(target)) throw new Error(`${GITIGNORE} links to a private file`)
  const text = await readIfPresent(repo.root, rel)
  if (text !== null) await writeAtomic(repo.root, rel, text)
}
