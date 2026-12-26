import { execFile } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { promisify } from 'node:util'
import { isTaskFilePath, parseTaskFile } from '@holi/shared'
import { vaultRelPath } from '@holi/shared'
import {
  absPathFor,
  isLinked,
  listFiles,
  moveNotes,
  type StagedChanges,
  type TransformResult,
} from '../../../main/plugin-api'

const exec = promisify(execFile)

const ARCHIVE_DIR = 'archive'

const DEFAULT_THRESHOLD_DAYS = 14

export interface ArchiveOpts {
  thresholdDays?: number
  now?: Date
}

export async function archiveDone(
  root: string,
  _staged: StagedChanges,
  opts: ArchiveOpts = {},
): Promise<TransformResult> {
  const thresholdDays = opts.thresholdDays ?? DEFAULT_THRESHOLD_DAYS
  const now = opts.now ?? new Date()
  const cutoff = now.getTime() - thresholdDays * 24 * 60 * 60 * 1000

  const moves: { from: string; to: string }[] = []
  const notes: string[] = []
  const taken = new Set<string>()

  for (const path of await listFiles(root)) {
    if (!isTaskFilePath(path)) continue
    if (path === ARCHIVE_DIR || path.startsWith(`${ARCHIVE_DIR}/`)) continue

    const text = await readFile(absPathFor(root, vaultRelPath(path)), 'utf8').catch(() => null)
    if (text === null) continue

    let done: boolean
    try {
      done = parseTaskFile(text, path).status === 'done'
    } catch {
      continue
    }
    if (!done) continue

    const finishedAt = await lastCommitTime(root, path)
    if (finishedAt === null || finishedAt.getTime() > cutoff) continue

    const to = await freeArchivePath(root, path, taken)
    if (await isLinked(root, vaultRelPath(to))) continue

    moves.push({ from: path, to })
  }

  if (moves.length === 0) return { changed: [], notes: [] }

  const { rewritten, comments } = await moveNotes(root, moves, { share: false })

  notes.push(
    `archive-done: moved ${moves.length} task(s) finished more than ${thresholdDays} days ago ` +
      `(dated by each file's last commit, since a task carries no completion date)`,
  )

  const changed = [
    ...new Set([
      ...moves.map((m) => m.from),
      ...moves.map((m) => m.to),
      ...rewritten.map((r) => r.path),
      ...comments,
    ]),
  ].sort()
  return { changed, notes }
}

async function freeArchivePath(root: string, path: string, taken: Set<string>): Promise<string> {
  const stem = `${ARCHIVE_DIR}/${path.slice(0, -'.md'.length)}`
  for (let n = 1; ; n++) {
    const to = n === 1 ? `${stem}.md` : `${stem}-${n}.md`
    if (taken.has(to)) continue
    const there = await readFile(absPathFor(root, vaultRelPath(to))).catch(() => null)
    if (there !== null) continue
    taken.add(to)
    return to
  }
}

async function lastCommitTime(root: string, path: string): Promise<Date | null> {
  const { stdout } = await exec('git', ['log', '-1', '--format=%cI', '--', path], {
    cwd: root,
  }).catch(() => ({ stdout: '' }))
  const iso = stdout.trim()
  if (iso === '') return null
  const at = new Date(iso)
  return Number.isNaN(at.getTime()) ? null : at
}
