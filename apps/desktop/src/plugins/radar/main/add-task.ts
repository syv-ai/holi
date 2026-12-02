/**
 * Adding work (docs/features/radar.md, Adding work): a task Radar makes is
 * a private Holi task tagged `radar`, in the task folder from settings, and
 * placed in the project it was made for, which beats the projects file and
 * the curator as a person's placement does.
 */
import type { TaskDraft } from '../shared/task-note'

export interface AddTaskDeps {
  createTask(args: {
    title: string
    folder?: string
    description?: string
    extra: Record<string, unknown>
  }): Promise<{ path: string }>
  taskFolder(): Promise<string>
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
    // The tasks source names a task's item by its path.
    if (project !== undefined) await deps.place(`tasks:${created.path}`, project)
    deps.sweep()
    return created
  }
}
