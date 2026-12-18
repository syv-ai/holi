import { lstat } from 'node:fs/promises'
import { join } from 'node:path'

import { GitError, runGit } from '../git'
import { isAutosaveSubject } from './active-vault'

interface FeedPerson {
  name: string
  email: string
  login: string | null
  avatarUrl: string | null
}

interface FeedFile {
  path: string
  added: number
  removed: number
  exists: boolean
}

export interface FeedEntry {
  sha: string
  commits: number
  date: string
  subject: string
  autosave: boolean
  people: FeedPerson[]
  files: FeedFile[]
  added: number
  removed: number
}

/** @public */
export interface LoggedCommit {
  sha: string
  date: string
  subject: string
  people: { name: string; email: string }[]
  files: { path: string; added: number; removed: number }[]
}

type Identify = (sha: string, email: string) => { login: string; avatarUrl: string | null } | null

const AUTOSAVE_RUN_MS = 15 * 60 * 1000

/** @public */
export async function readActivityLog(root: string, limit: number): Promise<LoggedCommit[]> {
  try {
    await runGit(root, ['rev-parse', '--verify', 'HEAD^{commit}'])
  } catch (error) {
    if (error instanceof GitError && error.stderr.includes('Needed a single revision')) {
      return []
    }
    throw error
  }

  const raw = await runGit(root, [
    'log',
    '--no-merges',
    '-M',
    '-z',
    '--numstat',
    `-n${limit}`,
    '--format=%x1e%H%x1f%aI%x1f%an%x1f%ae%x1f%s%x1f%(trailers:key=Co-authored-by,valueonly,unfold,separator=%x1d)',
  ])
  return parseActivityLog(raw)
}

function parseActivityLog(raw: string): LoggedCommit[] {
  const commits: LoggedCommit[] = []
  const fields = raw.split('\0')
  for (let i = 0; i < fields.length; i++) {
    const field = fields[i]!.replace(/^\n/, '')
    if (field.startsWith('\x1e')) {
      const [sha = '', date = '', name = '', email = '', subject = '', trailers = ''] = field
        .slice(1)
        .split('\x1f')
      const people = [{ name, email }, ...trailers.split('\x1d').flatMap(coAuthor)]
      commits.push({ sha, date, subject, people: uniquePeople(people), files: [] })
      continue
    }
    const stat = /^(\d+|-)\t(\d+|-)\t([^]*)$/.exec(field)
    const commit = commits.at(-1)
    if (stat === null || commit === undefined) continue
    let path = stat[3]!
    if (path === '') {
      path = fields[i + 2] ?? ''
      i += 2
    }
    if (path === '') continue
    commit.files.push({ path, added: Number(stat[1]) || 0, removed: Number(stat[2]) || 0 })
  }
  return commits
}

function coAuthor(value: string): { name: string; email: string }[] {
  const match = /^(.*?)\s*<([^>]*)>\s*$/.exec(value.trim())
  if (match !== null) return [{ name: match[1] || match[2]!, email: match[2]! }]
  return value.trim() === '' ? [] : [{ name: value.trim(), email: '' }]
}

function personKey(person: { name: string; email: string }): string {
  return (person.email || person.name).toLowerCase()
}

function uniquePeople<T extends { name: string; email: string }>(people: T[]): T[] {
  const seen = new Set<string>()
  return people.filter((p) => {
    const key = personKey(p)
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

/** @public */
export function feedEntries(
  commits: readonly LoggedCommit[],
  identify: Identify,
  exists: (path: string) => boolean,
): FeedEntry[] {
  const entries: FeedEntry[] = []
  let lastAutosave: { at: number; people: string } | null = null
  for (const commit of commits) {
    const autosave = isAutosaveSubject(commit.subject)
    const people = commit.people.map(personKey).join('\n')
    const at = Date.parse(commit.date)
    const entry = entries.at(-1)
    const joins =
      autosave &&
      entry !== undefined &&
      lastAutosave !== null &&
      lastAutosave.people === people &&
      lastAutosave.at - at <= AUTOSAVE_RUN_MS
    lastAutosave = autosave ? { at, people } : null
    if (joins) {
      entry.commits += 1
      addFiles(entry, commit.files, exists)
      continue
    }
    const next: FeedEntry = {
      sha: commit.sha,
      commits: 1,
      date: commit.date,
      subject: commit.subject,
      autosave,
      people: commit.people.map((p) => {
        const account = identify(commit.sha, p.email)
        return { ...p, login: account?.login ?? null, avatarUrl: account?.avatarUrl ?? null }
      }),
      files: [],
      added: 0,
      removed: 0,
    }
    addFiles(next, commit.files, exists)
    entries.push(next)
  }
  return entries
}

function addFiles(
  entry: FeedEntry,
  files: LoggedCommit['files'],
  exists: (path: string) => boolean,
): void {
  for (const file of files) {
    entry.added += file.added
    entry.removed += file.removed
    const known = entry.files.find((f) => f.path === file.path)
    if (known !== undefined) {
      known.added += file.added
      known.removed += file.removed
    } else entry.files.push({ ...file, exists: exists(file.path) })
  }
}

export async function existingFiles(root: string, paths: Iterable<string>): Promise<Set<string>> {
  const unique = [...new Set(paths)]
  const found = await Promise.all(
    unique.map((path) =>
      lstat(join(root, path)).then(
        (s) => s.isFile() || s.isSymbolicLink(),
        () => false,
      ),
    ),
  )
  return new Set(unique.filter((_, i) => found[i]))
}
