import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  completedStatus,
  isClosedStatus,
  openingStatus,
  parseStatusesFile,
  STATUSES_FILE,
  type CompletionStatuses,
  type StatusDef,
  type TaskStatus,
} from '@holi/shared'

export async function readVaultStatuses(
  root: string,
  options: { failOnReadError?: boolean } = {},
): Promise<StatusDef[]> {
  let text: string | null
  try {
    text = await readFile(join(root, STATUSES_FILE), 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT' && options.failOnReadError) throw error
    text = null
  }
  return parseStatusesFile(text).statuses
}

export function completionStatuses(
  statuses: readonly StatusDef[],
  status?: TaskStatus,
): CompletionStatuses {
  return {
    done:
      status !== undefined && isClosedStatus(statuses, status)
        ? status
        : completedStatus(statuses).id,
    reopen: openingStatus(statuses).id,
  }
}
