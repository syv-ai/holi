import { randomBytes } from 'node:crypto'
import { chmod, lstat, mkdir, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/** @public */
export const SCREENSHOT_DIR = join(tmpdir(), 'holi-screenshots')

const KEEP = 20
const MAX_AGE_MS = 24 * 60 * 60 * 1000

async function ownDir(dir: string): Promise<void> {
  await mkdir(dir, { recursive: true, mode: 0o700 })
  const info = await lstat(dir)
  const uid = process.getuid?.()
  if (!info.isDirectory() || (uid !== undefined && info.uid !== uid)) {
    throw new Error(`${dir} is not a folder of this user's`)
  }
  await chmod(dir, 0o700)
}

export async function writeScreenshot(
  png: Uint8Array,
  { dir = SCREENSHOT_DIR, now = Date.now() }: { dir?: string; now?: number } = {},
): Promise<string> {
  await ownDir(dir)
  const stamp = new Date(now).toISOString().replace(/[:.]/g, '-')
  const path = join(dir, `${stamp}-${randomBytes(6).toString('hex')}.png`)
  await writeFile(path, png, { mode: 0o600, flag: 'wx' })
  await prune(dir, path, now)
  return path
}

async function prune(dir: string, keep: string, now: number): Promise<void> {
  try {
    const names = (await readdir(dir)).filter((n) => n.endsWith('.png')).sort()
    const old = new Set(names.slice(0, -KEEP))
    for (const name of names) {
      const path = join(dir, name)
      if (path === keep) continue
      if (!old.has(name)) {
        const { mtimeMs } = await stat(path)
        if (now - mtimeMs < MAX_AGE_MS) continue
      }
      await rm(path, { force: true })
    }
  } catch {}
}
