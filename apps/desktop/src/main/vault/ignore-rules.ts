import { lstat } from 'node:fs/promises'
import { basename, dirname, resolve } from 'node:path'
import { vaultRelPath } from '@holi/shared'
import { runGit } from '../git'
import { vaultGitignore } from './seed/gitignore'
import { readIfPresent, writeAtomic } from './vault-files'

export async function installLocalExcludes(root: string): Promise<void> {
  const file = resolve(root, await runGit(root, ['rev-parse', '--git-path', 'info/exclude']))
  const entry = await lstat(file).catch(() => null)
  if (entry?.isSymbolicLink()) throw new Error(`${file} is a link and is left as it is`)
  const folder = dirname(file)
  const name = vaultRelPath(basename(file))
  const existing = await readIfPresent(folder, name)
  const next = vaultGitignore(existing?.toString('latin1') ?? null)
  if (next !== null) await writeAtomic(folder, name, Buffer.from(next, 'latin1'))
}
