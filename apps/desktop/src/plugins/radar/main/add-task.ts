/**
 * Adding work (docs/features/radar.md, Adding work): a task Radar makes is
 * a private Holi task tagged `radar`, in the task folder from settings, and
 * placed in the project it was made for, which beats the projects file and
 * the curator as a person's placement does. Who waits on it goes in its
 * frontmatter, where the tasks source reads it.
 */
import { editYamlMapping } from '@holi/shared'
import type { TaskDraft } from '../shared/task-note'
import { TASK_WHO } from './collectors/vault'

export interface AddTaskDeps {
  createTask(args: {
    title: string
    folder?: string
    description?: string
    extra: Record<string, unknown>
  }): Promise<{ path: string }>
  taskFolder(): Promise<string>
  /** Set keys in a task file's frontmatter, the rest kept as written
   *  (`withFrontmatter`). */
  annotate(path: string, fields: Record<string, string>): Promise<void>
  /** The person's placement of an item (`radar.place`). */
  place(itemId: string, project: string): Promise<unknown>
  /** Read the vault's tasks again, so the new one shows. */
  sweep(): void
}

export function taskAdder(deps: AddTaskDeps) {
  return async (draft: TaskDraft, project: string | undefined): Promise<{ path: string }> => {
    const folder = await deps.taskFolder()
    const description =
      draft.description ?? (draft.who === undefined ? undefined : `For ${draft.who}.`)
    const created = await deps.createTask({
      title: draft.title,
      ...(folder === '' ? {} : { folder }),
      ...(description === undefined ? {} : { description }),
      extra: {
        tags: ['radar'],
        ...(draft.urgent ? { priority: 'urgent' } : {}),
        ...(draft.due === undefined ? {} : { due: draft.due }),
      },
    })
    // `tasks.create` writes only the fields the tasks plugin knows.
    if (draft.who !== undefined) await deps.annotate(created.path, { [TASK_WHO]: draft.who })
    // The tasks source names a task's item by its path.
    if (project !== undefined) await deps.place(`tasks:${created.path}`, project)
    deps.sweep()
    return created
  }
}

/** A file's text with `fields` set in its frontmatter (one made when it has
 *  none), everything else exactly as written. */
export function withFrontmatter(text: string, fields: Record<string, string>): string {
  const t = text.replace(/\r\n/g, '\n')
  if (!t.startsWith('---\n')) return `---\n${editYamlMapping('', fields)}---\n${t}`
  const end = t.indexOf('\n---', 3)
  if (end === -1) return t
  return `---\n${editYamlMapping(t.slice(4, end + 1), fields)}${t.slice(end + 1)}`
}
