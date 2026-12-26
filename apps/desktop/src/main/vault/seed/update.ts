import { merge3 } from '@holi/shared'
import { tryGit } from '../../git'
import {
  askGitOnce,
  isBehindRefusedLink,
  readSeedFile,
  removeSeedFile,
  writeSeedFile,
  type AskGit,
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

const withShippedLineEnds = (text: string): string =>
  text.replaceAll('\r\n', '\n').replace(/([^\n])$/, '$1\n')

const isSameText = (a: string | null, b: string): boolean =>
  a !== null && withShippedLineEnds(a) === withShippedLineEnds(b)

const versionOf = (rel: string, text: string): number => {
  const versions = SHIPPED_HISTORY[rel] ?? []
  const exact = versions.indexOf(sha256(text))
  return exact >= 0 ? exact : versions.indexOf(sha256(withShippedLineEnds(text)))
}

const everShipped = (rel: string, text: string): boolean => versionOf(rel, text) >= 0

const revisionIn = (text: string): number =>
  Number(/^\/\/ holi-revision: (\d+)\r?$/m.exec(text)?.[1] ?? 0)

export function shippedStanding(
  rel: string,
  text: string,
  since: string,
): 'not-shipped' | 'newer' | 'before' | 'since' {
  const versions = SHIPPED_HISTORY[rel] ?? []
  const from = versions.indexOf(since)
  if (from < 0) throw new Error(`no version of ${rel} is ${since}`)
  const at = versionOf(rel, text)
  if (at < 0) return revisionIn(text) > versions.length ? 'newer' : 'not-shipped'
  return at < from ? 'before' : 'since'
}

async function baseFromGit(root: string, rel: string): Promise<string | null> {
  const log = await tryGit(root, ['log', '--format=%H', '--', rel]).catch(() => null)
  if (log === null || !log.ok) return null
  for (const commit of log.stdout.split('\n').filter((line) => line !== '')) {
    const blob = await tryGit(root, ['cat-file', 'blob', `${commit}:${rel}`]).catch(() => null)
    if (blob?.ok && everShipped(rel, blob.stdout)) return blob.stdout
  }
  return null
}

const readShipped = (root: string, rel: string, askGit?: AskGit): Promise<string | null> =>
  readSeedFile(root, rel, askGit).then((bytes) => bytes?.toString('utf8') ?? null)

const isStaged = (root: string, rel: string, which: 'shipped' | 'base'): Promise<boolean> =>
  readShipped(root, stagedPath(rel, which)).then((text) => text !== null)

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
  const askGit = askGitOnce(root)
  const only = opts.only === undefined ? null : new Set(opts.only)

  for (const [rel, shipped] of shippedFiles(contributions)) {
    if (await isBehindRefusedLink(root, rel, askGit)) {
      report.linked.push(rel)
      continue
    }
    if (only !== null && !only.has(rel)) continue
    let onDisk: string | null
    try {
      onDisk = await readShipped(root, rel, askGit)
    } catch (error) {
      if (!(await isBehindRefusedLink(root, rel, askGit))) throw error
      report.linked.push(rel)
      continue
    }
    const record = state.files[rel]
    let change: { as: 'updated' | 'added' | 'merged'; text: string } | null = null
    const pending = await isStaged(root, rel, 'shipped')

    if (isSameText(onDisk, shipped)) report.current.push(rel)
    else if (pending && onDisk !== null) {
      await writeSeedFile(root, stagedPath(rel, 'shipped'), shipped)
      await recordSeeded(root, rel, shipped)
      report.conflicts.push(rel)
      continue
    } else if (onDisk === null) {
      if (record !== undefined) report.deleted.push(rel)
      else change = { as: 'added', text: shipped }
    } else if (untouched(record, onDisk) || everShipped(rel, onDisk)) {
      change = { as: 'updated', text: shipped }
    } else {
      const base = record?.text ?? (await baseFromGit(root, rel))
      const merge = base === null ? null : merge3(base, onDisk, shipped)
      if (merge?.kind === 'merged') {
        if (merge.text === onDisk) report.current.push(rel)
        else change = { as: 'merged', text: merge.text }
      } else {
        await writeSeedFile(root, stagedPath(rel, 'shipped'), shipped)
        if (base !== null) await writeSeedFile(root, stagedPath(rel, 'base'), base)
        await recordSeeded(root, rel, shipped)
        report.conflicts.push(rel)
        continue
      }
    }

    if (change !== null) {
      if (await isBehindRefusedLink(root, rel, askGit)) {
        report.linked.push(rel)
        continue
      }
      await writeSeedFile(root, rel, change.text)
      report[change.as].push(rel)
    }
    if (onDisk !== null || change !== null) await recordSeeded(root, rel, shipped)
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

export async function shippedStatus(
  root: string,
  contributions: readonly SeedContribution[],
): Promise<{ pending: string[]; linked: string[] }> {
  const state = await readSeedState(root)
  const askGit = askGitOnce(root)
  const pending: string[] = []
  const linked: string[] = []
  for (const [rel, shipped] of shippedFiles(contributions)) {
    if (await isBehindRefusedLink(root, rel, askGit)) {
      linked.push(rel)
      continue
    }
    const onDisk = await readShipped(root, rel, askGit)
    if (isSameText(onDisk, shipped)) continue
    const record = state.files[rel]
    if (onDisk === null) {
      if (record === undefined) pending.push(rel)
      continue
    }
    if (!everShipped(rel, onDisk) && (record === undefined || record.text === shipped)) continue
    if (!(await isStaged(root, rel, 'shipped'))) pending.push(rel)
  }
  return { pending, linked }
}

export const describeLinked = (count: number): string =>
  `${count === 1 ? '1 file is left as it is, because it is' : `${count} files are left as they are, because they are`} behind a link that Holi does not follow.`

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
  const skipped = linked === 0 ? '' : describeLinked(linked)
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
