import { constants } from 'node:fs'
import { open, opendir, readdir, lstat } from 'node:fs/promises'
import { join } from 'node:path'

const MAX_ENTRIES = 10000
const MAX_HEADER_BYTES = 65536

async function readBounded(path: string): Promise<Record<string, unknown> | null> {
  try {
    const info = await lstat(path)
    if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1) return null
    const file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
    try {
      const current = await file.stat()
      if (
        !current.isFile() ||
        current.ino !== info.ino ||
        current.dev !== info.dev ||
        current.nlink !== 1
      )
        return null
      const buffer = Buffer.alloc(MAX_HEADER_BYTES)
      const { bytesRead } = await file.read(buffer, 0, buffer.length, 0)
      const end = buffer.subarray(0, bytesRead).indexOf(10)
      if (end < 0 && current.size > bytesRead) return null
      const value: unknown = JSON.parse(buffer.toString('utf8', 0, end < 0 ? bytesRead : end))
      return value !== null && typeof value === 'object' && !Array.isArray(value)
        ? (value as Record<string, unknown>)
        : null
    } finally {
      await file.close()
    }
  } catch {
    return null
  }
}

async function filesUnder(root: string, depth: number): Promise<string[] | null> {
  const files: string[] = []
  let visited = 0
  const visit = async (dir: string, remaining: number): Promise<void> => {
    try {
      const info = await lstat(dir)
      if (!info.isDirectory() || info.isSymbolicLink()) return
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return
      throw error
    }
    const entries = await readdir(dir, { withFileTypes: true })
    visited += entries.length
    if (visited > MAX_ENTRIES) throw new Error('Native history search exceeded its bound')
    for (const entry of entries) {
      const path = join(dir, entry.name)
      if (entry.isFile() && entry.name.endsWith('.jsonl')) files.push(path)
      else if (entry.isDirectory()) {
        if (remaining === 0) throw new Error('Native history search exceeded its depth')
        await visit(path, remaining - 1)
      }
    }
  }
  try {
    await visit(root, depth)
    return files
  } catch {
    return null
  }
}

export async function hasCodexHistory(home: string, cwd: string, id: string): Promise<boolean> {
  let matches = 0
  for (const bucket of ['sessions', 'archived_sessions']) {
    const files = await filesUnder(join(home, bucket), 8)
    if (files === null) return false
    for (const path of files) {
      const row = await readBounded(path)
      if (row?.type !== 'session_meta' || typeof row.payload !== 'object' || row.payload === null)
        continue
      const payload = row.payload as { id?: unknown; cwd?: unknown }
      if (payload.id === id && payload.cwd === cwd) matches += 1
    }
  }
  return matches === 1
}

export async function hasPiHistory(directory: string, cwd: string, id: string): Promise<boolean> {
  try {
    const info = await lstat(directory)
    if (!info.isDirectory() || info.isSymbolicLink()) return false
    let visited = 0
    let matches = 0
    for await (const entry of await opendir(directory)) {
      if (++visited > MAX_ENTRIES) return false
      if (!entry.isFile() || !entry.name.endsWith('.jsonl')) continue
      const header = await readBounded(join(directory, entry.name))
      if (header?.type === 'session' && header.id === id && header.cwd === cwd) matches += 1
    }
    return matches === 1
  } catch {
    return false
  }
}
