import type { Dirent } from 'node:fs'
import { lstat, readdir, readFile, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { MEMORY_DIR, isExpiredMemory, isLocalOnlyPath, localDate, vaultRelPath } from '@holi/shared'
import { staleWorkLogs, WORK_LOG_DIR, WORK_LOG_KEEP_DAYS } from '../inbox/work-log'
import { isLinked, readVaultSettings } from '../../../../main/plugin-api'

export const SWEEP_EVERY_MS = 60 * 60 * 1000

async function entries(abs: string): Promise<Dirent[]> {
  try {
    if ((await lstat(abs)).isSymbolicLink()) return []
    return await readdir(abs, { withFileTypes: true })
  } catch {
    return []
  }
}

async function personalMemories(root: string, rel = MEMORY_DIR): Promise<string[]> {
  const out: string[] = []
  for (const entry of await entries(join(root, rel))) {
    const path = `${rel}/${entry.name}`
    if (entry.isDirectory()) out.push(...(await personalMemories(root, path)))
    else if (entry.isFile() && path.endsWith('.md') && isLocalOnlyPath(path)) out.push(path)
  }
  return out
}

async function remove(root: string, path: string): Promise<string | null> {
  return unlink(join(root, path)).then(
    () => path,
    (err: unknown) => {
      console.error(`[agent] sweep ${path}:`, err)
      return null
    },
  )
}

export async function sweepAgentMemory(root: string, now: Date): Promise<string[]> {
  const deleted: string[] = []
  const memoryEnabled = (await readVaultSettings(root)).agentMemory
  for (const path of memoryEnabled ? await personalMemories(root) : []) {
    const text = await readFile(join(root, path), 'utf8').catch(() => null)
    if (text === null || !isExpiredMemory(path, text, now)) continue
    if (!(await readVaultSettings(root)).agentMemory) continue
    const gone = await remove(root, path)
    if (gone !== null) deleted.push(gone)
  }
  const linked = await isLinked(root, vaultRelPath(WORK_LOG_DIR))
  const logs = (linked ? [] : await entries(join(root, WORK_LOG_DIR)))
    .filter((e) => e.isFile())
    .map((e) => e.name)
  for (const name of staleWorkLogs(logs, localDate(now), WORK_LOG_KEEP_DAYS)) {
    const gone = await remove(root, `${WORK_LOG_DIR}/${name}`)
    if (gone !== null) deleted.push(gone)
  }
  return deleted
}
