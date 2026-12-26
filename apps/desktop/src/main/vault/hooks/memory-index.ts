import { execFile } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { promisify } from 'node:util'
import {
  MEMORY_INDEX,
  isExpiredMemory,
  isSharedMemoryPath,
  readMemoryEntry,
  renderMemoryIndex,
  vaultRelPath,
  type MemoryEntry,
} from '@holi/shared'
import { absPathFor, isLinked, listFiles, writeAtomic } from '../vault-files'
import { readVaultSettings } from '../settings'
import type { StagedChanges } from './staged'
import type { TransformResult } from './relink'

const exec = promisify(execFile)

function touchesSharedMemory(staged: StagedChanges): boolean {
  return (
    staged.added.some(isSharedMemoryPath) ||
    staged.modified.some(isSharedMemoryPath) ||
    staged.deleted.some(isSharedMemoryPath) ||
    staged.renamed.some((r) => isSharedMemoryPath(r.from) || isSharedMemoryPath(r.to))
  )
}

async function hasUnstagedSharedMemory(root: string): Promise<boolean> {
  const [unstaged, untracked] = await Promise.all([
    exec('git', ['diff', '--name-only', '-z', '--', '.holi/memory'], { cwd: root }),
    exec('git', ['ls-files', '--others', '-z', '--', '.holi/memory'], { cwd: root }),
  ])
  return [...unstaged.stdout.split('\0'), ...untracked.stdout.split('\0')].some(
    (path) => path !== '' && isSharedMemoryPath(path),
  )
}

export async function memoryIndex(
  root: string,
  staged: StagedChanges,
  now = new Date(),
): Promise<TransformResult> {
  if (!touchesSharedMemory(staged)) return { changed: [], notes: [] }
  const settings = await readVaultSettings(root)
  if (!settings.agentMemory || !settings.hooks['memory-index']) return { changed: [], notes: [] }
  if (await hasUnstagedSharedMemory(root)) {
    return {
      changed: [],
      notes: ['memory-index: deferred because shared memory differs from the staged tree'],
    }
  }
  const { changed, count } = await writeMemoryIndex(root, now)
  if (!changed) {
    return { changed: [], notes: [`memory-index: ${count} memory file(s), index unchanged`] }
  }
  return {
    changed: [MEMORY_INDEX],
    notes: [`memory-index: rebuilt the index from ${count} memory file(s)`],
  }
}

export async function writeMemoryIndex(
  root: string,
  now = new Date(),
): Promise<{ changed: boolean; count: number }> {
  const entries: MemoryEntry[] = []
  for (const path of await listFiles(root)) {
    if (!isSharedMemoryPath(path)) continue
    const text = await readFile(absPathFor(root, vaultRelPath(path)), 'utf8').catch(() => null)
    if (text === null || isExpiredMemory(path, text, now)) continue
    entries.push(readMemoryEntry(path, text))
  }
  entries.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))

  const next = renderMemoryIndex(entries)
  const rel = vaultRelPath(MEMORY_INDEX)
  if (await isLinked(root, rel)) return { changed: false, count: entries.length }
  const current = await readFile(absPathFor(root, rel), 'utf8').catch(() => null)

  if (current === next) return { changed: false, count: entries.length }
  await writeAtomic(root, rel, next)
  return { changed: true, count: entries.length }
}
