import { completeTask } from '@holi/shared'
import { isTaskFilePath, parseTaskFile, serializeTaskFile } from '@holi/shared'
import { type VaultRelPath, vaultRelPath } from '@holi/shared'
import { type Task } from '@holi/shared'
import { resolveRelative } from '@holi/shared/path-safety-node'
import {
  CapabilityError,
  completionStatuses,
  readForChange,
  readVaultStatuses,
  typedVaultPath,
  writeAtomic,
} from '../../../main/plugin-api'

export type TaskDoneResult =
  | { ok: true; path: string; status: 'done' }
  | { ok: true; path: string; status: 'todo'; due: string; reminder?: string }
  | { ok: false; error: string }

export async function readTaskText(root: string, rel: VaultRelPath): Promise<string | null> {
  try {
    return (await readForChange(root, rel)).toString('utf8')
  } catch (error) {
    if (error instanceof CapabilityError) throw error
    return null
  }
}

export async function taskDoneOp(
  root: string,
  path: string,
  today: string,
  assertCurrent?: () => void,
): Promise<TaskDoneResult> {
  let rel: VaultRelPath
  try {
    rel = vaultRelPath(typedVaultPath(root, path))
    await resolveRelative(root, rel)
  } catch {
    return { ok: false, error: `${path} is not a path inside this vault` }
  }
  if (!isTaskFilePath(rel)) {
    return { ok: false, error: `${rel} is not a task file; a task is named task.<slug>.md` }
  }

  const text = await readTaskText(root, rel)
  if (text === null) return { ok: false, error: `no task at ${rel}` }

  let task: Task
  try {
    task = parseTaskFile(text, rel)
  } catch (error) {
    return { ok: false, error: `${rel}: ${(error as Error).message}` }
  }

  const statuses = await readVaultStatuses(root)
  const completion = completeTask(task, today, completionStatuses(statuses))
  await writeAtomic(root, rel, serializeTaskFile({ ...task, ...completion }), assertCurrent)

  if (completion.due === undefined) return { ok: true, path: rel, status: 'done' }
  return {
    ok: true,
    path: rel,
    status: 'todo',
    due: completion.due!,
    ...(completion.reminder !== undefined ? { reminder: completion.reminder } : {}),
  }
}
