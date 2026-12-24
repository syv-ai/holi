import { lstat, mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { runGit, type GitRepo } from '../git'
import { GITIGNORE, vaultGitignore } from './seed/core'
import { readSeedFile, writeSeedFile } from './seed/files'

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
  const text = await readSeedFile(repo.root, GITIGNORE)
  if (text !== null) await writeSeedFile(repo.root, GITIGNORE, text)
}
