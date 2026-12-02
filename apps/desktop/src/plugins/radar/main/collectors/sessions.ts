/**
 * Branches (docs/features/radar.md, Sources): work in flight that has no pull
 * request yet. Claude Code writes each session's working folder and branch
 * into its transcript under `~/.claude/projects/`, whether it ran in a
 * terminal, the desktop app or Dash, so the transcripts touched in the last
 * days say which branches I have been working on, with nothing to install.
 * A branch that is gone, is a default branch, or has nothing its remote's
 * default branch lacks is not work in flight. A pull request or Dash task
 * made from it stands for it instead (`rank.ts`).
 *
 * Holi's own agent sessions keep their transcripts elsewhere (a config
 * folder per vault), so notes work never shows here as a branch.
 */
import { open, readdir, stat } from 'node:fs/promises'
import { basename, join } from 'node:path'
import type { Signal } from '../../shared/signal'
import { MINUTE, why, type Collector } from './types'

/** How far back a session counts as work in flight. */
const RECENT_MS = 3 * 24 * 60 * MINUTE

/** How much of each transcript's end is read for its folder and branch. */
const TAIL_BYTES = 64 * 1024

const DEFAULT_BRANCHES = new Set(['main', 'master', 'develop', 'trunk', 'HEAD', ''])

export interface SessionsDeps {
  /** `~/.claude/projects`. */
  projectsDir: string
  /** git in `cwd`, its stdout trimmed; rejects when git fails. */
  git(cwd: string, args: string[]): Promise<string>
  exists(path: string): Promise<boolean>
}

interface Seen {
  cwd: string
  branch: string
  at: number
}

/** The last folder and branch a transcript names. */
async function lastPlace(file: string): Promise<{ cwd: string; branch: string } | null> {
  const handle = await open(file, 'r')
  try {
    const { size } = await handle.stat()
    const start = Math.max(0, size - TAIL_BYTES)
    const buf = Buffer.alloc(size - start)
    await handle.read(buf, 0, buf.length, start)
    const text = buf.toString('utf8')
    const cwd = [...text.matchAll(/"cwd":"((?:[^"\\]|\\.)*)"/g)].at(-1)?.[1]
    const branch = [...text.matchAll(/"gitBranch":"((?:[^"\\]|\\.)*)"/g)].at(-1)?.[1]
    if (cwd === undefined || branch === undefined) return null
    return { cwd: JSON.parse(`"${cwd}"`) as string, branch: JSON.parse(`"${branch}"`) as string }
  } finally {
    await handle.close()
  }
}

/** `owner/name` of a GitHub remote URL, else null. */
export function githubRepo(url: string): string | null {
  const m = /github\.com[:/]([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/.exec(url.trim())
  return m === null ? null : `${m[1]}/${m[2]}`
}

export function sessionsCollector(deps: SessionsDeps): Collector {
  return {
    source: 'sessions',
    everyMs: 10 * MINUTE,
    async sweep({ now }) {
      try {
        if (!(await deps.exists(deps.projectsDir))) {
          return { ok: false, off: 'No Claude Code sessions on this machine' }
        }
        const seen = new Map<string, Seen>()
        for (const dir of await readdir(deps.projectsDir)) {
          const folder = join(deps.projectsDir, dir)
          let files: string[]
          try {
            files = (await readdir(folder)).filter((f) => f.endsWith('.jsonl'))
          } catch {
            continue
          }
          for (const f of files) {
            const file = join(folder, f)
            const { mtimeMs } = await stat(file)
            if (now - mtimeMs > RECENT_MS) continue
            const place = await lastPlace(file).catch(() => null)
            if (place === null || DEFAULT_BRANCHES.has(place.branch)) continue
            const key = `${place.cwd}\n${place.branch}`
            const before = seen.get(key)
            if (before === undefined || before.at < mtimeMs)
              seen.set(key, { ...place, at: mtimeMs })
          }
        }
        const signals: Signal[] = []
        const done = new Set<string>()
        for (const { cwd, branch, at } of [...seen.values()].sort((a, b) => b.at - a.at)) {
          if (!(await deps.exists(cwd))) continue
          const head = await deps
            .git(cwd, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`])
            .catch(() => null)
          if (head === null || head === '') continue
          const remote = await deps.git(cwd, ['remote', 'get-url', 'origin']).catch(() => '')
          const repo = githubRepo(remote)
          const id = `sessions:${repo ?? cwd}:${branch}`
          if (done.has(id)) continue
          done.add(id)
          const base = await deps
            .git(cwd, ['rev-parse', '--abbrev-ref', 'origin/HEAD'])
            .catch(() => 'origin/main')
          const ahead = await deps
            .git(cwd, ['rev-list', '--count', `${base}..${head}`])
            .catch(() => '1')
          if (ahead === '0') continue
          signals.push({
            id,
            source: 'sessions',
            kind: 'branch',
            title: `${branch} in ${repo ?? basename(cwd)}`,
            at: new Date(at).toISOString(),
            detail: `${ahead} commit${ahead === '1' ? '' : 's'} with no pull request`,
            version: head,
            branch,
            ...(repo === null
              ? {}
              : {
                  repo,
                  url: `https://github.com/${repo}/compare/${encodeURIComponent(branch)}?expand=1`,
                }),
          })
        }
        return { ok: true, signals }
      } catch (e) {
        return { ok: false, error: why(e) }
      }
    },
  }
}
