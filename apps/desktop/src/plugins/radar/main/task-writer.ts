/**
 * New task's runs (docs/features/radar.md, Adding work): a Claude Code
 * background session per note, which looks up what the note names and
 * answers once with `holi radar task`. The task is made in the project the
 * person chose. A note no agent writes (another agent, a run that would not
 * start, one that stopped without answering) is saved as it stands, so
 * nothing the person typed is lost.
 *
 * Like the curator it may read and search, never write, and of Holi's
 * commands only search and read mail and the agenda.
 */
import { CapabilityError } from '../../../main/plugin-api'
import { draftOfNote, parseTaskDraft, TASK_NOTE_SYSTEM, type TaskDraft } from '../shared/task-note'
import type { Launched } from './triage'

const WRITE_ALLOW = [
  'Bash(holi radar task:*)',
  'Bash(holi google search:*)',
  'Bash(holi google read:*)',
  'Bash(holi google agenda:*)',
  'Read',
  'Grep',
  'Glob',
]

const WRITE_DENY = [
  'Edit',
  'Write',
  'NotebookEdit',
  'Edit(//**)',
  'WebFetch',
  'WebSearch',
  'Agent',
  'Task',
  'Monitor',
]

/** How long a run may look things up before the note is saved as it stands. */
const RUN_LIMIT_MS = 4 * 60_000

/** A note being written into a task, for the window. */
export interface Writing {
  key: string
  note: string
  project?: string
  at: string
}

export interface TaskWriterDeps {
  launch(args: {
    name: string
    prompt: string
    system: string
    allow: string[]
    deny: string[]
    model?: string
  }): Promise<Launched>
  stop(session: string): Promise<unknown>
  provider(): Promise<string>
  model(): Promise<string>
  /** The prompt for a note in a project (`taskNotePrompt`). */
  prompt(note: string, project: string | undefined): Promise<string>
  /** Make the task, in the project. */
  create(draft: TaskDraft, project: string | undefined): Promise<{ path: string }>
  now(): number
  changed(): void
  log(message: string): void
}

interface Run extends Writing {
  session: string | null
  timer: ReturnType<typeof setTimeout> | null
}

export interface TaskWriter {
  /** Start writing a note into a task; saved as it stands when no agent can. */
  write(note: string, project: string | undefined): Promise<void>
  /** A run's answer (`holi radar task`). */
  answer(session: string, json: string): Promise<{ path: string; title: string }>
  turnEnded(session: string): void
  pending(): Writing[]
  dispose(): void
}

export function createTaskWriter(deps: TaskWriterDeps): TaskWriter {
  const runs = new Map<string, Run>()
  let n = 0

  /** The note saved as it stands, once, and the run forgotten. */
  async function saveAsWritten(r: Run, why: string): Promise<void> {
    if (!runs.delete(r.key)) return
    if (r.timer !== null) clearTimeout(r.timer)
    if (r.session !== null) await deps.stop(r.session).catch(() => undefined)
    deps.log(`Radar: the note was saved as written (${why})`)
    try {
      await deps.create(draftOfNote(r.note), r.project)
    } catch (e) {
      deps.log(`Radar: could not save the note: ${e instanceof Error ? e.message : String(e)}`)
    }
    deps.changed()
  }

  return {
    async write(note, project) {
      const key = `w${++n}`
      const r: Run = {
        key,
        note,
        at: new Date(deps.now()).toISOString(),
        session: null,
        timer: null,
        ...(project === undefined ? {} : { project }),
      }
      runs.set(key, r)
      deps.changed()
      if ((await deps.provider()) !== 'claude') {
        return saveAsWritten(r, 'tasks are written on Claude Code')
      }
      const model = (await deps.model()).trim()
      const res = await deps
        .launch({
          name: `Radar · new task`,
          system: TASK_NOTE_SYSTEM,
          prompt: await deps.prompt(note, project),
          allow: WRITE_ALLOW,
          deny: WRITE_DENY,
          ...(model === '' ? {} : { model }),
        })
        .catch((e: unknown): Launched => ({
          ok: false,
          message: e instanceof Error ? e.message : String(e),
        }))
      if (!res.ok) return saveAsWritten(r, res.message)
      r.session = res.sessionId
      r.timer = setTimeout(() => void saveAsWritten(r, 'the run took too long'), RUN_LIMIT_MS)
    },

    async answer(session, json) {
      const r = [...runs.values()].find((x) => x.session === session)
      if (r === undefined) {
        throw new CapabilityError(
          'FORBIDDEN',
          'only a run Radar started to write a task answers here',
        )
      }
      let draft: TaskDraft
      try {
        draft = parseTaskDraft(json)
      } catch (e) {
        throw new CapabilityError('BAD_REQUEST', (e as Error).message)
      }
      runs.delete(r.key)
      if (r.timer !== null) clearTimeout(r.timer)
      const created = await deps.create(draft, r.project)
      void deps.stop(session).catch(() => undefined)
      deps.changed()
      return { path: created.path, title: draft.title }
    },

    turnEnded(session) {
      const r = [...runs.values()].find((x) => x.session === session)
      if (r !== undefined) void saveAsWritten(r, 'the run stopped without answering')
    },

    pending: () =>
      [...runs.values()].map(({ key, note, project, at }) => ({
        key,
        note,
        at,
        ...(project === undefined ? {} : { project }),
      })),

    dispose() {
      // Closing the vault mid-write still keeps the note.
      for (const r of [...runs.values()]) void saveAsWritten(r, 'the vault closed')
    },
  }
}
