import { merge3 } from '@holi/shared'
import { tryGit } from '../../git'
import {
  leadsAway,
  logReplacedLink,
  readSeedFile,
  removeSeedFile,
  seedEntryExists,
  skipLinked,
  writeSeedFile,
} from './files'
import { runMerges, shippedFiles } from './seed'
import shippedHistory from './shipped-history.json'
import { readSeedState, recordRelease, recordSeeded, sha256, untouched } from './state'
import type { SeedContribution } from './types'

export interface UpdateReport {
  updated: string[]
  added: string[]
  merged: string[]
  conflicts: string[]
  current: string[]
  deleted: string[]
  linked: string[]
}

/** @public */
export function stagedPath(rel: string, which: 'shipped' | 'base'): string {
  const slash = rel.lastIndexOf('/')
  const dot = rel.lastIndexOf('.')
  return dot > slash
    ? `${rel.slice(0, dot)}.${which}.local${rel.slice(dot)}`
    : `${rel}.${which}.local`
}

const SHIPPED_HISTORY: Record<string, readonly string[]> = shippedHistory

const everShipped = (rel: string, text: string): boolean =>
  SHIPPED_HISTORY[rel]?.includes(sha256(text)) ?? false

async function baseFromGit(root: string, rel: string): Promise<string | null> {
  const log = await tryGit(root, ['log', '--format=%H', '--', rel]).catch(() => null)
  if (log === null || !log.ok) return null
  for (const commit of log.stdout.split('\n').filter((line) => line !== '')) {
    const blob = await tryGit(root, ['cat-file', 'blob', `${commit}:${rel}`]).catch(() => null)
    if (blob?.ok && everShipped(rel, blob.stdout)) return blob.stdout
  }
  return null
}

const readShipped = (
  root: string,
  rel: string,
): Promise<{ onDisk: string | null; away: boolean }> =>
  readSeedFile(root, rel).then(
    (bytes) => ({ onDisk: bytes?.toString('utf8') ?? null, away: false }),
    (error: unknown) => ({ onDisk: null, away: leadsAway(error) }),
  )

const isStaged = (root: string, rel: string, which: 'shipped' | 'base'): Promise<boolean> =>
  readShipped(root, stagedPath(rel, which)).then(({ onDisk }) => onDisk !== null)

async function removeStaged(root: string, rel: string): Promise<void> {
  for (const which of ['shipped', 'base'] as const) {
    await removeSeedFile(root, stagedPath(rel, which))
  }
}

export async function updateShipped(
  root: string,
  contributions: readonly SeedContribution[],
  opts: { release?: string; only?: readonly string[] } = {},
): Promise<UpdateReport> {
  const report: UpdateReport = {
    updated: [],
    added: [],
    merged: [],
    conflicts: [],
    current: [],
    deleted: [],
    linked: [],
  }
  const state = await readSeedState(root)
  const only = opts.only === undefined ? null : new Set(opts.only)

  for (const [rel, shipped] of shippedFiles(contributions)) {
    if (only !== null && !only.has(rel)) continue
    if (!(await skipLinked(async () => void (await seedEntryExists(root, rel))))) {
      report.linked.push(rel)
      continue
    }
    const { onDisk, away } = await readShipped(root, rel)
    const record = state.files[rel]
    let write: string | null = null
    const pending = await isStaged(root, rel, 'shipped')

    if (away) {
      write = shipped
      report.updated.push(rel)
      logReplacedLink(rel)
    } else if (onDisk === shipped) report.current.push(rel)
    else if (pending && onDisk !== null) {
      await writeSeedFile(root, stagedPath(rel, 'shipped'), shipped)
      await recordSeeded(root, rel, shipped)
      report.conflicts.push(rel)
      continue
    } else if (onDisk === null) {
      if (record !== undefined) report.deleted.push(rel)
      else {
        write = shipped
        report.added.push(rel)
      }
    } else if (untouched(record, onDisk) || everShipped(rel, onDisk)) {
      write = shipped
      report.updated.push(rel)
    } else {
      const base = record?.text ?? (await baseFromGit(root, rel))
      const merge = base === null ? null : merge3(base, onDisk, shipped)
      if (merge?.kind === 'merged') {
        if (merge.text === onDisk) report.current.push(rel)
        else {
          write = merge.text
          report.merged.push(rel)
        }
      } else {
        await writeSeedFile(root, stagedPath(rel, 'shipped'), shipped)
        if (base !== null) await writeSeedFile(root, stagedPath(rel, 'base'), base)
        await recordSeeded(root, rel, shipped)
        report.conflicts.push(rel)
        continue
      }
    }

    if (write !== null) await writeSeedFile(root, rel, write)
    if (onDisk !== null || write !== null) await recordSeeded(root, rel, shipped)
    await removeStaged(root, rel)
  }

  await runMerges(root, contributions)
  const complete = report.conflicts.length === 0 && report.linked.length === 0
  if (opts.release !== undefined && changedBy(report).length > 0 && complete) {
    await recordRelease(root, opts.release)
  }
  return report
}

export const changedBy = (report: UpdateReport): string[] => [
  ...report.updated,
  ...report.added,
  ...report.merged,
]

export async function pendingShipped(
  root: string,
  contributions: readonly SeedContribution[],
): Promise<string[]> {
  const state = await readSeedState(root)
  const pending: string[] = []
  for (const [rel, shipped] of shippedFiles(contributions)) {
    const reachable = await seedEntryExists(root, rel).then(
      () => true,
      () => false,
    )
    if (!reachable) continue
    const { onDisk, away } = await readShipped(root, rel)
    if (away) {
      pending.push(rel)
      continue
    }
    if (onDisk === shipped) continue
    const record = state.files[rel]
    if (onDisk === null) {
      if (record === undefined) pending.push(rel)
      continue
    }
    if (!everShipped(rel, onDisk) && (record === undefined || record.text === shipped)) continue
    if (!(await isStaged(root, rel, 'shipped'))) pending.push(rel)
  }
  return pending
}

export function describeUpdate(report: UpdateReport, sessionStarted: boolean): string {
  const parts = [
    [report.updated.length, 'updated'],
    [report.added.length, 'added'],
    [report.merged.length, 'merged'],
  ] as const
  const done = parts.filter(([n]) => n > 0).map(([n, what]) => `${n} ${what}`)
  const conflicts = report.conflicts.length
  const linked = report.linked.length
  if (done.length === 0 && conflicts === 0 && linked === 0) return 'Skills are up to date.'
  const head = done.length > 0 ? `Skills: ${done.join(', ')}.` : ''
  const tail =
    conflicts === 0
      ? ''
      : `${conflicts} ${conflicts === 1 ? 'needs' : 'need'} merging by hand` +
        (sessionStarted
          ? ': a session is on it.'
          : ', with the new version staged beside each as a .shipped.local file.')
  const skipped =
    linked === 0
      ? ''
      : `${linked} not updated: ${linked === 1 ? 'its' : 'their'} folder is a link that leads out of the vault, to a private place or to nothing.`
  return [head, tail, skipped].filter((t) => t !== '').join(' ')
}

export async function updateConflictPrompt(root: string, conflicts: string[]): Promise<string> {
  const lines: string[] = []
  for (const rel of conflicts) {
    const base = stagedPath(rel, 'base')
    const hasBase = await isStaged(root, rel, 'base')
    lines.push(
      `- \`${rel}\`: Holi's new version is \`${stagedPath(rel, 'shipped')}\`` +
        (hasBase ? `; the version this vault started from is \`${base}\`` : '') +
        '.',
    )
  }
  return [
    'Holi ships newer versions of these files, and this vault has changed them too, so they could not be merged automatically:',
    '',
    ...lines,
    '',
    "Merge each one in place: bring in Holi's changes and keep this vault's own. Where the two contradict, keep what this vault meant and say so. Then delete the `.shipped.local` and `.base.local` files, and summarise what changed.",
  ].join('\n')
}
