import { rm, writeFile } from 'node:fs/promises'
import { basename } from 'node:path'
import { watch, type FSWatcher } from 'chokidar'
import { isNonContentPath, isWatchIgnoredPath, tmpPathIn, toVaultRel } from './vault-files'

export interface VaultWatcher {
  close(): Promise<void>
}

const LISTEN_BUDGET_MS = 2_000

async function listening(watcher: FSWatcher, root: string): Promise<void> {
  const probe = tmpPathIn(root)
  const name = basename(probe)
  let onRaw: (event: string, path: string) => void = () => {}
  const heard = new Promise<void>((resolve) => {
    onRaw = (_event, path) => {
      if (path === name || path === probe) resolve()
    }
    watcher.on('raw', onRaw)
  })
  let timer: NodeJS.Timeout | undefined
  try {
    await writeFile(probe, '')
    await Promise.race([heard, new Promise((r) => (timer = setTimeout(r, LISTEN_BUDGET_MS)))])
  } catch {
  } finally {
    clearTimeout(timer)
    watcher.off('raw', onRaw)
    await rm(probe, { force: true }).catch(() => {})
  }
}

export async function watchVault(args: {
  root: string
  onChange: () => void
  debounceMs?: number
  watches?: (rel: string, directory: boolean) => boolean
}): Promise<VaultWatcher> {
  const debounceMs = args.debounceMs ?? 200
  let timer: NodeJS.Timeout | null = null
  let closed = false

  const watcher: FSWatcher = watch(args.root, {
    ignoreInitial: true,
    ignored: (abs: string, stats) => {
      if (abs === args.root) return false
      const rel = toVaultRel(args.root, abs)
      if (rel === null) return true
      if (!isWatchIgnoredPath(rel)) return false
      return isNonContentPath(rel) || args.watches?.(rel, stats?.isDirectory() ?? true) !== true
    },
  })

  const fire = () => {
    if (closed) return
    timer = null
    args.onChange()
  }

  const schedule = () => {
    if (closed) return
    if (timer !== null) clearTimeout(timer)
    timer = setTimeout(fire, debounceMs)
  }

  watcher.on('add', schedule)
  watcher.on('change', schedule)
  watcher.on('unlink', schedule)
  watcher.on('addDir', schedule)
  watcher.on('unlinkDir', schedule)
  watcher.on('error', (err) => console.error('[watcher]', err))

  await new Promise<void>((resolve) => watcher.once('ready', () => resolve()))
  await listening(watcher, args.root)

  return {
    async close() {
      closed = true
      if (timer !== null) clearTimeout(timer)
      timer = null
      await watcher.close()
    },
  }
}
