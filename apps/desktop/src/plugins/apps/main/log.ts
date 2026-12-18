import { readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { APP_LOG_FILE, isAppBundlePath, vaultRelPath } from '@holi/shared'
import { appendAppLog, type AppLogEntry, type AppLogLevel } from '../shared/store'
import { exactPath } from '@holi/shared/path-safety-node'
import { CapabilityError, writeAtomic } from '../../../main/plugin-api'

const BATCH_MS = 1000

const queues = new Map<string, Promise<unknown>>()

const batches = new Map<
  string,
  {
    entries: { entry: AppLogEntry; current: () => boolean }[]
    flush: () => void
    written: Promise<void>
  }
>()

export function writeAppLog(
  root: string,
  bundle: string,
  entry: { level: AppLogLevel; text: string },
  now: () => Date = () => new Date(),
  current: () => boolean = () => true,
): Promise<void> {
  if (!isAppBundlePath(bundle)) return Promise.resolve()
  const rel = vaultRelPath(`${bundle}/${APP_LOG_FILE}`)
  const key = join(root, rel)
  let batch = batches.get(key)
  if (batch === undefined) {
    const entries: { entry: AppLogEntry; current: () => boolean }[] = []
    let release = (): void => {}
    const due = new Promise<void>((resolve) => (release = resolve))
    const timer = setTimeout(() => flush(), BATCH_MS)
    const flush = (): void => {
      clearTimeout(timer)
      if (batches.get(key)?.entries === entries) batches.delete(key)
      release()
    }
    const run = async (): Promise<void> => {
      const liveEntries = entries.filter(({ current: valid }) => valid())
      if (liveEntries.length === 0) return
      if ((await stat(join(root, bundle)).catch(() => null))?.isDirectory() !== true) return
      const abs = await exactPath(root, rel)
      if (abs === null) return
      const existing = await readFile(abs, 'utf8').catch(() => null)
      const stillLive = liveEntries.filter(({ current: valid }) => valid())
      if (stillLive.length === 0) return
      await writeAtomic(
        root,
        rel,
        appendAppLog(
          existing,
          stillLive.map(({ entry }) => entry),
          now(),
        ),
      )
    }
    batch = { entries, flush, written: due.then(() => queued(key, run)) }
    batches.set(key, batch)
  }
  if (current()) batch.entries.push({ entry: { ...entry, at: now() }, current })
  return batch.written
}

/** @public */
export function flushAppLog(root: string, bundle: string): Promise<void> {
  const batch = batches.get(join(root, `${bundle}/${APP_LOG_FILE}`))
  if (batch === undefined) return Promise.resolve()
  batch.flush()
  return batch.written
}

function queued(key: string, run: () => Promise<void>): Promise<void> {
  const done = (queues.get(key) ?? Promise.resolve()).then(run, run)
  const settled = done.catch(() => {})
  queues.set(key, settled)
  void settled.then(() => {
    if (queues.get(key) === settled) queues.delete(key)
  })
  return done
}

export async function readAppLog(root: string, bundle: string): Promise<string | null> {
  await flushAppLog(root, bundle).catch(() => {})
  const dir = await exactPath(root, vaultRelPath(bundle))
  if (dir === null || (await stat(dir).catch(() => null))?.isDirectory() !== true) {
    throw new CapabilityError('NOT_FOUND', bundle)
  }
  const abs = await exactPath(root, vaultRelPath(`${bundle}/${APP_LOG_FILE}`))
  return abs === null ? null : await readFile(abs, 'utf8').catch(() => null)
}
