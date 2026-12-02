/**
 * When I was at work, and where (docs/features/radar.md, Time and the week):
 * each prompt I gave Claude Code, in a terminal, the desktop app or Dash, as
 * a moment in a repository or folder. Claude Code writes every message of a
 * session, with its time and working folder, to a transcript under
 * `~/.claude/projects/`; this reads only what was added since the last read
 * (by file and byte), and keeps the person's own prompts: a tool's result or
 * an agent's own turn is not the person's time.
 *
 * Holi's own agent sessions keep their transcripts elsewhere, so notes work
 * is not counted here.
 */
import { open, readdir, stat } from 'node:fs/promises'
import { join } from 'node:path'
import type { AttentionEvent } from '../shared/signal'
import { githubRepo } from './collectors/sessions'

/** How far back attention is kept: the week the Time tab shows, and a day. */
const ATTENTION_KEEP_MS = 8 * 24 * 60 * 60_000

/** The most of one transcript read at once. */
const CHUNK = 8 * 1024 * 1024

/** The most read in one pass, across transcripts. A week of transcripts can
 *  be gigabytes (every tool's output is in them), so a first read goes in
 *  passes, newest transcripts first, each saving where it got to. */
const PASS_BYTES = 32 * 1024 * 1024

/** A line longer than this is a tool's output, not something a person typed,
 *  and is passed over without parsing. */
const LONGEST_PROMPT = 64 * 1024

const USER = Buffer.from('"type":"user"')

/** Commands in a session that change what GitHub and the branches say: on
 *  seeing one, Radar reads them again at once rather than on their clock. */
const FINISHERS = ['gh pr merge', 'gh pr close', 'gh pr create', 'gh pr ready', 'git push'].map(
  (c) => Buffer.from(c),
)
const NEWLINE = 0x0a

export interface AttentionDeps {
  projectsDir: string
  git(cwd: string, args: string[]): Promise<string>
}

/** Whether a transcript line is a prompt the person typed. */
function promptOf(line: string): { t: number; cwd: string } | null {
  if (!line.includes('"type":"user"')) return null
  let raw: unknown
  try {
    raw = JSON.parse(line)
  } catch {
    return null
  }
  const r = raw as {
    type?: string
    cwd?: string
    timestamp?: string
    isMeta?: boolean
    isSidechain?: boolean
    message?: { content?: unknown }
  }
  if (r.type !== 'user' || r.isMeta === true || r.isSidechain === true) return null
  if (typeof r.cwd !== 'string' || typeof r.timestamp !== 'string') return null
  const content = r.message?.content
  const typed =
    typeof content === 'string'
      ? !content.startsWith('<')
      : Array.isArray(content) &&
        content.some((c) => (c as { type?: string }).type === 'text') &&
        !content.some((c) => (c as { type?: string }).type === 'tool_result')
  if (!typed) return null
  const t = Date.parse(r.timestamp)
  return Number.isNaN(t) ? null : { t, cwd: r.cwd }
}

export function attentionReader(deps: AttentionDeps) {
  /** A working folder as its GitHub repository, or itself. */
  const keys = new Map<string, Promise<string>>()
  const keyOf = (cwd: string): Promise<string> => {
    let k = keys.get(cwd)
    if (k === undefined) {
      k = deps.git(cwd, ['remote', 'get-url', 'origin']).then(
        (url) => githubRepo(url) ?? cwd,
        () => cwd,
      )
      keys.set(cwd, k)
    }
    return k
  }

  /** The prompts in `buf`'s whole lines, before `end`. */
  async function prompts(buf: Buffer, end: number, now: number): Promise<AttentionEvent[]> {
    const out: AttentionEvent[] = []
    let at = buf.indexOf(USER)
    while (at !== -1 && at < end) {
      const start = buf.lastIndexOf(NEWLINE, at) + 1
      const stop = buf.indexOf(NEWLINE, at)
      if (stop - start <= LONGEST_PROMPT) {
        const p = promptOf(buf.toString('utf8', start, stop))
        if (p !== null && now - p.t < ATTENTION_KEEP_MS) out.push({ t: p.t, k: await keyOf(p.cwd) })
      }
      at = buf.indexOf(USER, stop + 1)
    }
    return out
  }

  return {
    /** The prompts written since `read` says each file was read to, and
     *  where each file is read to now; `more` when this pass stopped at its
     *  limit with transcripts still to read. */
    async read(
      read: Readonly<Record<string, number>>,
      now: number,
    ): Promise<{
      events: AttentionEvent[]
      read: Record<string, number>
      more: boolean
      /** A session ran a command that merges, closes, opens or pushes. */
      shipped: boolean
    }> {
      const events: AttentionEvent[] = []
      const next: Record<string, number> = {}
      const files: { file: string; size: number; mtime: number }[] = []
      for (const dir of await readdir(deps.projectsDir).catch(() => [] as string[])) {
        const folder = join(deps.projectsDir, dir)
        for (const f of await readdir(folder).catch(() => [] as string[])) {
          if (!f.endsWith('.jsonl')) continue
          const file = join(folder, f)
          const info = await stat(file).catch(() => null)
          // A transcript untouched for longer than is kept is forgotten.
          if (info === null || now - info.mtimeMs > ATTENTION_KEEP_MS) continue
          files.push({ file, size: info.size, mtime: info.mtimeMs })
        }
      }
      files.sort((a, b) => b.mtime - a.mtime)
      let spent = 0
      let more = false
      let shipped = false
      for (const { file, size } of files) {
        const from = read[file] ?? 0
        if (size <= from) {
          // Shorter than read to: rewritten, so read again from the start.
          next[file] = size < from ? 0 : from
          continue
        }
        if (spent >= PASS_BYTES) {
          if (read[file] !== undefined) next[file] = from
          more = true
          continue
        }
        const length = Math.min(CHUNK, size - from)
        const buf = Buffer.alloc(length)
        const handle = await open(file, 'r')
        try {
          await handle.read(buf, 0, length, from)
        } finally {
          await handle.close()
        }
        spent += length
        // Only whole lines: the last may still be being written. A chunk
        // with no line end is one line longer than any prompt: passed over.
        const end = buf.lastIndexOf(NEWLINE)
        if (end < 0) {
          next[file] = length === CHUNK ? from + length : from
          continue
        }
        events.push(...(await prompts(buf, end, now)))
        // Only what is new since the last pass: a first read of old
        // transcripts is history, not news.
        if (
          from > 0 &&
          FINISHERS.some((f) => {
            const at = buf.indexOf(f)
            return at !== -1 && at < end
          })
        ) {
          shipped = true
        }
        next[file] = from + end + 1
        if (next[file] < size) more = true
      }
      return { events, read: next, more, shipped }
    },
  }
}

/** The kept attention with `added`, oldest first, the kept days' only. */
export function mergeAttention(
  kept: readonly AttentionEvent[],
  added: readonly AttentionEvent[],
  now: number,
): AttentionEvent[] {
  return [...kept, ...added].filter((e) => now - e.t < ATTENTION_KEEP_MS).sort((a, b) => a.t - b.t)
}
