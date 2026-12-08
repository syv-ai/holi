/**
 * What the open vault holds (docs/features/radar.md, Sources), read from its
 * snapshot and its files:
 *
 * - Tasks: every open task that is mine. A private task is mine; a shared
 *   one is mine when it names me, or names nobody and is due within a week
 *   or marked high.
 * - Notes: the open checkboxes in notes changed in the last month. Done in
 *   Radar ticks the box in the note.
 * - Meetings: each meeting of the last two weeks whose minutes are final,
 *   as one message for triage: the minutes (decisions, action points, open
 *   questions, discussion) and what I said (the mic's lines), from which
 *   triage lists what I promised and the changes the meeting asked of my work. The minutes are rewritten
 *   by the scribe, so a tick there would not hold: Done in Radar is the way.
 *
 * A meeting folder's files are named as the meetings plugin names them
 * (docs/features/meetings.md); Radar reads them and never writes them.
 */
import { readFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import {
  estimateMinutes,
  isClosedStatus,
  isLocalOnlyPath,
  openCheckboxes,
  snapshotTasks,
  type StatusDef,
  type Task,
  type VaultSnapshot,
} from '@holi/shared'
import { isCasePath } from '../../shared/cases'
import { shortHash, type Signal, type Urgency } from '../../shared/signal'
import { MEETING_TEXT_LIMIT } from '../../shared/triage'
import { MINUTE, why, type Collector } from './types'

const DAY = 24 * 60 * MINUTE

/** The frontmatter key of a task that names who waits on me for it, which
 *  `radar add --who` writes (`add-task.ts`): its item is somebody held up
 *  until I act. */
export const TASK_WHO = 'who'

export interface VaultDeps {
  root: string
  snapshot(): VaultSnapshot | null
  statuses(): Promise<readonly StatusDef[]>
  /** The GitHub login signed in, which a shared task names to be mine. */
  viewer(): string | null
  readText?(abs: string): Promise<string>
}

const read = (deps: VaultDeps, rel: string): Promise<string> =>
  (deps.readText ?? ((abs: string) => readFile(abs, 'utf8')))(join(deps.root, rel))

/** Whether a task is mine to do. */
function isMine(t: Task, viewer: string | null, now: number): boolean {
  if (t.assignees.length > 0) {
    return viewer !== null && t.assignees.some((a) => a.toLowerCase() === viewer.toLowerCase())
  }
  if (isLocalOnlyPath(t.path)) return true
  if (t.priority === 'high' || t.priority === 'urgent') return true
  return t.due !== undefined && Date.parse(t.due.slice(0, 10)) - now < 7 * DAY
}

export function tasksCollector(deps: VaultDeps): Collector {
  return {
    source: 'tasks',
    everyMs: MINUTE,
    async sweep({ now, previous }) {
      const snapshot = deps.snapshot()
      if (snapshot === null) return { ok: false, error: 'The vault has not been read yet' }
      try {
        const statuses = await deps.statuses()
        const viewer = deps.viewer()
        const signals = snapshotTasks(snapshot)
          .items.filter((t) => !isClosedStatus(statuses, t.status) && isMine(t, viewer, now))
          .map((t): Signal => {
            const id = `tasks:${t.path}`
            const said = t.extra?.[TASK_WHO]
            const who = typeof said === 'string' && said.trim() !== '' ? said.trim() : undefined
            const version = shortHash(
              [
                t.title,
                t.status,
                t.due,
                t.priority,
                t.estimate,
                ...(who === undefined ? [] : [who]),
              ].join('|'),
            )
            const minutes = estimateMinutes(t.estimate)
            // A task tagged waiting is something I wait for: "Waiting on
            // Anna: the numbers", which a blocked focus block makes.
            if (t.tags.includes('waiting')) {
              const m = /^Waiting on ([^:]+):\s*(.+)$/.exec(t.title)
              return {
                id,
                source: 'tasks',
                kind: 'follow-up',
                title: m?.[2] ?? t.title,
                path: t.path,
                at: previous.find((p) => p.id === id)?.at ?? new Date(now).toISOString(),
                version,
                waiting: true,
                ...(m === null ? {} : { who: m[1]!.trim() }),
                ...(t.due === undefined ? {} : { due: t.due }),
              }
            }
            return {
              id,
              source: 'tasks',
              kind: 'task',
              title: t.title,
              path: t.path,
              // A task says when it is due, not when it was made: it is as old
              // as Radar has known it.
              at: previous.find((p) => p.id === id)?.at ?? new Date(now).toISOString(),
              version,
              detail: t.status === 'todo' ? 'A task' : `A task, ${t.status}`,
              ...(who === undefined ? {} : { who, blocking: true }),
              ...(t.due === undefined ? {} : { due: t.due }),
              ...(t.priority === undefined ? {} : { urgency: t.priority as Urgency }),
              ...(minutes === null ? {} : { minutes }),
            }
          })
        return { ok: true, signals }
      } catch (e) {
        return { ok: false, error: why(e) }
      }
    },
  }
}

const isMeetingPath = (path: string): boolean => path.split('/').some((s) => s.endsWith('.meeting'))

/** The open checkboxes of a note, as signals. */
function noteSignals(path: string, text: string, updatedAt: string): Signal[] {
  return openCheckboxes(text).map((box) => ({
    id: `notes:${path}#${shortHash(box.text)}:${box.occurrence}`,
    source: 'notes',
    kind: 'checkbox',
    title: box.text,
    path,
    at: updatedAt,
    detail: `In ${basename(path, '.md')}`,
    // Ticking it is the only way it changes: the text is its identity.
    version: '1',
  }))
}

export function notesCollector(deps: VaultDeps): Collector {
  /** What each note said when last read, by path: a note that has not
   *  changed is not read again. */
  const cache = new Map<string, { updatedAt: string; signals: Signal[] }>()
  return {
    source: 'notes',
    everyMs: MINUTE,
    async sweep({ now }) {
      const snapshot = deps.snapshot()
      if (snapshot === null) return { ok: false, error: 'The vault has not been read yet' }
      try {
        const signals: Signal[] = []
        const seen = new Set<string>()
        for (const doc of snapshot.docs) {
          // A case's steps are its own, shown on the case (`shared/cases.ts`).
          if (
            now - Date.parse(doc.updatedAt) > 30 * DAY ||
            isMeetingPath(doc.path) ||
            isCasePath(doc.path)
          )
            continue
          seen.add(doc.path)
          const hit = cache.get(doc.path)
          if (hit?.updatedAt === doc.updatedAt) {
            signals.push(...hit.signals)
            continue
          }
          const text = await read(deps, doc.path).catch(() => null)
          if (text === null) continue
          const found = noteSignals(doc.path, text, doc.updatedAt)
          cache.set(doc.path, { updatedAt: doc.updatedAt, signals: found })
          signals.push(...found)
        }
        for (const path of cache.keys()) if (!seen.has(path)) cache.delete(path)
        return { ok: true, signals }
      } catch (e) {
        return { ok: false, error: why(e) }
      }
    },
  }
}

/** The meeting's files, named as the meetings plugin names them. */
const MINUTES = /(?:^|\/)([^/]+\.meeting)\/minutes(?:\.local)?\.md$/
const TRANSCRIPT = 'transcript.local.md'
const DRAFT = /^> (Draft|Udkast):/m
/** A topic's keyword line, in either language the scribe writes. */
const KEYWORDS = /^(Keywords|Nøgleord):/

/** The minutes as triage reads them: who was there, the decisions, action
 *  points, open questions and each topic's discussion, without the title,
 *  the keyword lines or blank lines. Feedback on the work is said in the
 *  discussion more often than it is made an action point. */
function minutesText(minutes: string): string {
  return minutes
    .split('\n')
    .filter((line) => {
      const t = line.trim()
      return t !== '' && !/^# /.test(t) && !KEYWORDS.test(t) && !/^> /.test(t)
    })
    .join('\n')
}

/** What the person said: the mic's turns in the transcript.
 *  @public exported for its test */
export function micLines(transcript: string): string {
  const out: string[] = []
  let mine = false
  for (const line of transcript.split('\n')) {
    const speaker = /^\*\*(.+?)\*\* · /.exec(line)
    if (speaker !== null) {
      mine = speaker[1] === 'Mic audio'
      continue
    }
    if (/^#/.test(line)) {
      mine = false
      continue
    }
    if (mine && line.trim() !== '') out.push(line.trim())
  }
  return out.join('\n')
}

export function meetingsCollector(deps: VaultDeps): Collector {
  return {
    source: 'meetings',
    everyMs: 5 * MINUTE,
    async sweep({ now, previous }) {
      const snapshot = deps.snapshot()
      if (snapshot === null) return { ok: false, error: 'The vault has not been read yet' }
      try {
        const signals: Signal[] = []
        const files = [...snapshot.docs, ...snapshot.files]
        for (const file of files) {
          const m = MINUTES.exec(file.path)
          if (m === null || now - Date.parse(file.updatedAt) > 14 * DAY) continue
          const folder = dirname(file.path)
          const id = `meetings:${folder}`
          if (signals.some((s) => s.id === id)) continue
          const minutes = await read(deps, file.path).catch(() => null)
          if (minutes === null || DRAFT.test(minutes)) continue
          const said = micLines((await read(deps, `${folder}/${TRANSCRIPT}`).catch(() => '')) ?? '')
          const body = minutesText(minutes)
          if (!body.includes('## ') && said === '') continue
          const text = [
            body === '' ? '' : `The minutes:\n${body}`,
            said === '' ? '' : `What this person said in the meeting:\n${said}`,
          ]
            .filter((p) => p !== '')
            .join('\n\n')
            .slice(0, MEETING_TEXT_LIMIT)
          const version = shortHash(text)
          const before = previous.find((p) => p.id === id)
          const title = /^# (.+)$/m.exec(minutes)?.[1]?.trim() ?? m[1]!.replace(/\.meeting$/, '')
          signals.push({
            id,
            source: 'meetings',
            kind: 'message',
            title,
            path: folder,
            at: file.updatedAt,
            version,
            // Its text is dropped once triage read this version.
            ...(before?.version === version && before.text === undefined ? {} : { text }),
          })
        }
        return { ok: true, signals }
      } catch (e) {
        return { ok: false, error: why(e) }
      }
    },
  }
}
