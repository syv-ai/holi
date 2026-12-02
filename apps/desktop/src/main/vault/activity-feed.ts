/**
 * Who changed what lately, for the sidebar's activity popover
 * (docs/features/activity.md): the vault's newest commits, each with everyone
 * on it and the files it touched.
 *
 * Read from git on asking, never kept: git's history is the feed. The GitHub
 * account behind each person is not in git; the caller hands in what it knows
 * (`github/commit-authors.ts`) and the git author's name stands in meanwhile.
 */
import { lstat } from 'node:fs/promises'
import { join } from 'node:path'

import { GitError, runGit } from '../git'
import { isAutosaveSubject } from './active-vault'

/** Someone on a commit: its author, or a `Co-authored-by` trailer. */
interface FeedPerson {
  name: string
  email: string
  /** Their GitHub account, once known; null while unknown, or for none. */
  login: string | null
  avatarUrl: string | null
}

interface FeedFile {
  /** Vault-relative; a rename's new path. */
  path: string
  /** Lines; a binary file counts none. */
  added: number
  removed: number
  /** Still in the vault, so it can be opened. */
  exists: boolean
}

/** One commit, or a run of one person's autosaves read as a single edit. */
export interface FeedEntry {
  /** The newest commit in the entry. */
  sha: string
  /** How many commits it stands for: more than one only for autosaves. */
  commits: number
  /** ISO 8601, the newest commit's author date. */
  date: string
  subject: string
  /** Holi's own autosave wrote it: the person's edits, not a worded commit. */
  autosave: boolean
  /** The author first, then each co-author, once each. */
  people: FeedPerson[]
  files: FeedFile[]
  added: number
  removed: number
}

/** One commit as `git log` tells it, before any GitHub account is known.
 * @public exported for its test */
export interface LoggedCommit {
  sha: string
  date: string
  subject: string
  people: { name: string; email: string }[]
  files: { path: string; added: number; removed: number }[]
}

/** A GitHub account, as the caller knows it for one commit's person. */
type Identify = (sha: string, email: string) => { login: string; avatarUrl: string | null } | null

/** Autosaves this close together, by the same people, are one edit. */
const AUTOSAVE_RUN_MS = 15 * 60 * 1000

/**
 * The newest `limit` commits, merges left out (their changes are the commits
 * they join, already listed).
 *
 * **Fields are split by US (0x1f) and records led by RS (0x1e), and `-z`
 * NUL-terminates every numstat path**, verbatim and never quoted. A rename's
 * numstat is `added\tremoved\t` then the old and the new path as two more
 * NUL-terminated fields, so the parse walks the fields in order rather than
 * splitting on any byte a path might hold.
 * @public exported for its test
 */
export async function readActivityLog(root: string, limit: number): Promise<LoggedCommit[]> {
  try {
    await runGit(root, ['rev-parse', '--verify', 'HEAD^{commit}'])
  } catch (error) {
    // An unborn repository has no HEAD yet. Other failures (including an
    // unavailable git executable or an unreadable repository) must reach Retry.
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
    // A commit's first numstat follows its header after a newline.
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
    // An empty path is a rename: the old path and the new one come next.
    let path = stat[3]!
    if (path === '') {
      path = fields[i + 2] ?? ''
      i += 2
    }
    if (path === '') continue
    // A binary file reports `-` for both: it has no lines.
    commit.files.push({ path, added: Number(stat[1]) || 0, removed: Number(stat[2]) || 0 })
  }
  return commits
}

/** `Name <email>`, the shape GitHub reads a co-author trailer in. */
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

/**
 * The feed from the log, newest first: one entry per commit, except that a
 * run of autosaves by the same people, each within `AUTOSAVE_RUN_MS` of the
 * next, reads as the one edit it was. `exists` says which paths are still in
 * the vault.
 * @public exported for its test
 */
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

/** Which of `paths` are files in the vault now. */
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
