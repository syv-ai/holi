/**
 * How Radar hears at once that a conversation moved (docs/features/radar.md,
 * Conversations): a `Stop` hook in the person's own Claude Code settings
 * (`~/.claude/settings.json`), so it fires after every turn of every session
 * that reads them, whatever started it (a terminal, the desktop app, Dash).
 *
 * The hook only leaves a note: Claude Code's input for the hook (the session
 * and its transcript) as one small file in a folder of Holi's. It makes no
 * network call and needs no Holi running, prints nothing (a hook's output
 * can reach the agent's context), and always exits 0, so it never holds or
 * fails a turn. With the folder gone (Holi removed) it does nothing at all.
 * The notes are a trigger, not a record: what Radar reads is the transcript,
 * from where it last stopped, so a note lost costs a few minutes until the
 * next sweep finds the transcript grew.
 *
 * Installing it is the person's click, since the file is theirs and not the
 * vault's: the rest of the file is kept as it is, and Remove takes out only
 * the entry this wrote. No `electron` import: this loads under plain Node.
 */
import {
  mkdir,
  readFile,
  readdir,
  realpath,
  rename,
  stat,
  unlink,
  writeFile,
} from 'node:fs/promises'
import { dirname, join } from 'node:path'

/** What marks the entry as Radar's, in its command. */
const HOOK_MARK = '# holi-radar-heard'

/** How long a note is kept: past this the transcript sweep has found it. */
const NOTE_KEEP_MS = 24 * 60 * 60_000

/** The most of the hook's input kept: a session id and a path. */
const NOTE_BYTES = 64 * 1024

/** The hook's command: Claude Code's input into a fresh file in `spool`.
 *  @public kept for its test. */
export function hookCommand(spool: string): string {
  const quoted = `'${spool.replace(/'/g, `'\\''`)}'`
  return `d=${quoted}; [ -d "$d" ] && { f="$d/$(date +%s)-$$"; head -c ${NOTE_BYTES} > "$f.part" && mv "$f.part" "$f.json"; } >/dev/null 2>&1; exit 0 ${HOOK_MARK}`
}

/** Whether the hook is in the settings: writing to this Holi's folder
 *  (`on`), to another copy of Holi's (`elsewhere`), or not there. */
export type HookState = 'on' | 'off' | 'elsewhere'

interface HookEntry {
  hooks?: { type?: string; command?: string }[]
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

const isOurs = (entry: unknown): boolean =>
  isRecord(entry) &&
  Array.isArray((entry as HookEntry).hooks) &&
  (entry as HookEntry).hooks!.some((h) => h?.command?.includes(HOOK_MARK) === true)

/** The settings as an object; null text is no file yet. Throws on a file
 *  that is not a JSON object, which is never overwritten. */
function settingsOf(text: string | null): Record<string, unknown> {
  if (text === null || text.trim() === '') return {}
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    throw new Error('~/.claude/settings.json is not valid JSON, so Holi leaves it alone')
  }
  if (!isRecord(raw)) throw new Error('~/.claude/settings.json is not a JSON object')
  return raw
}

/** Whether the hook is in the settings: ours, somebody else's, or off.
 *  @public kept for its test. */
export function hookState(text: string | null, spool: string): HookState {
  let settings: Record<string, unknown>
  try {
    settings = settingsOf(text)
  } catch {
    return 'off'
  }
  const stop = isRecord(settings['hooks']) ? settings['hooks']['Stop'] : undefined
  if (!Array.isArray(stop)) return 'off'
  const ours = stop.filter(isOurs) as HookEntry[]
  if (ours.length === 0) return 'off'
  const command = hookCommand(spool)
  return ours.some((e) => e.hooks!.some((h) => h.command === command)) ? 'on' : 'elsewhere'
}

/** The settings with the hook in (`on`) or out, everything else as it was.
 *  @public kept for its test. */
export function withHook(text: string | null, spool: string, on: boolean): string {
  const settings = settingsOf(text)
  const hooks = isRecord(settings['hooks']) ? { ...settings['hooks'] } : {}
  const stop = (Array.isArray(hooks['Stop']) ? hooks['Stop'] : []).filter((e) => !isOurs(e))
  if (on) stop.push({ hooks: [{ type: 'command', command: hookCommand(spool), timeout: 5 }] })
  if (stop.length === 0) delete hooks['Stop']
  else hooks['Stop'] = stop
  const next = { ...settings }
  if (Object.keys(hooks).length === 0) delete next['hooks']
  else next['hooks'] = hooks
  return `${JSON.stringify(next, null, 2)}\n`
}

const readText = (path: string): Promise<string | null> =>
  readFile(path, 'utf8').catch((e: NodeJS.ErrnoException) => {
    if (e.code === 'ENOENT') return null
    throw e
  })

export function heardHook(settingsPath: string, spool: string) {
  return {
    spool,
    async state(): Promise<HookState> {
      return hookState(await readText(settingsPath), spool)
    },
    /** Put the hook in, or take it out. */
    async set(on: boolean): Promise<HookState> {
      if (on) await mkdir(spool, { recursive: true })
      // A linked settings file is written where it lives, keeping the link.
      const target = await realpath(settingsPath).catch(() => settingsPath)
      const text = withHook(await readText(target), spool, on)
      await mkdir(dirname(target), { recursive: true })
      const tmp = `${target}.holi-${process.pid}.tmp`
      await writeFile(tmp, text)
      await rename(tmp, target)
      return hookState(text, spool)
    },
    /** The transcripts the notes since `since` (ms) name, and the newest
     *  note's time. Notes older than a day go. */
    async heard(since: number, now: number): Promise<{ files: string[]; latest: number }> {
      const files = new Set<string>()
      let latest = since
      for (const name of await readdir(spool).catch(() => [] as string[])) {
        if (!name.endsWith('.json')) continue
        const path = join(spool, name)
        const info = await stat(path).catch(() => null)
        if (info === null) continue
        if (now - info.mtimeMs > NOTE_KEEP_MS) {
          await unlink(path).catch(() => undefined)
          continue
        }
        if (info.mtimeMs <= since) continue
        latest = Math.max(latest, info.mtimeMs)
        const note = await readFile(path, 'utf8').catch(() => '')
        try {
          const file = (JSON.parse(note) as { transcript_path?: unknown }).transcript_path
          if (typeof file === 'string' && file.endsWith('.jsonl')) files.add(file)
        } catch {
          // A note cut short says nothing; the sweep finds its transcript.
        }
      }
      return { files: [...files], latest }
    },
  }
}

export type HeardHook = ReturnType<typeof heardHook>
