import { parse as parseYaml } from 'yaml'
import type { TaskStatus } from './types'

export const STATUSES_FILE = '.holi/statuses.yaml'

export type StatusCategory = 'backlog' | 'unstarted' | 'started' | 'review' | 'completed'

export const STATUS_CATEGORIES: readonly StatusCategory[] = [
  'backlog',
  'unstarted',
  'started',
  'review',
  'completed',
]

export interface StatusDef {
  id: TaskStatus
  name: string
  category: StatusCategory
}

export const DEFAULT_STATUSES: readonly StatusDef[] = [
  { id: 'backlog', name: 'Backlog', category: 'backlog' },
  { id: 'todo', name: 'To do', category: 'unstarted' },
  { id: 'doing', name: 'In progress', category: 'started' },
  { id: 'review', name: 'Review', category: 'review' },
  { id: 'done', name: 'Done', category: 'completed' },
]

const STATUS_ID = /^[a-z0-9][a-z0-9-]*$/

export const isStatusId = (value: string): boolean => STATUS_ID.test(value)

export interface ResolvedStatuses {
  statuses: StatusDef[]
  warnings: string[]
}

export function parseStatusesFile(text: string | null): ResolvedStatuses {
  const defaults = (warnings: string[]): ResolvedStatuses => ({
    statuses: DEFAULT_STATUSES.map((s) => ({ ...s })),
    warnings,
  })
  if (text === null || text.trim() === '') return defaults([])

  let raw: unknown
  try {
    raw = parseYaml(text)
  } catch (err) {
    return defaults([`${STATUSES_FILE} is not valid YAML: ${(err as Error).message}`])
  }
  const list = (raw as { statuses?: unknown } | null)?.statuses
  if (!Array.isArray(list)) return defaults([`${STATUSES_FILE} has no \`statuses\` list`])

  const warnings: string[] = []
  const statuses: StatusDef[] = []
  list.forEach((entry: unknown, index) => {
    const at = `${STATUSES_FILE} statuses[${index}]`
    if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) {
      warnings.push(`${at} is not a map`)
      return
    }
    const { id, name, category } = entry as Record<string, unknown>
    if (typeof id !== 'string' || !isStatusId(id)) {
      warnings.push(`${at}: id must be lower-case letters, digits and dashes`)
      return
    }
    if (statuses.some((s) => s.id === id)) {
      warnings.push(`${at}: ${id} is listed twice`)
      return
    }
    if (typeof category !== 'string' || !STATUS_CATEGORIES.includes(category as StatusCategory)) {
      warnings.push(`${at}: category must be one of ${STATUS_CATEGORIES.join(' | ')}`)
      return
    }
    const label = typeof name === 'string' && name.trim() !== '' ? name.trim() : id
    statuses.push({ id, name: label, category: category as StatusCategory })
  })

  for (const needed of ['unstarted', 'completed'] as const) {
    if (!statuses.some((s) => s.category === needed)) {
      return defaults([...warnings, `${STATUSES_FILE} has no ${needed} status`])
    }
  }
  return { statuses, warnings }
}

export function firstOfCategory(
  statuses: readonly StatusDef[],
  category: StatusCategory,
): StatusDef | undefined {
  return statuses.find((s) => s.category === category)
}

export function openingStatus(statuses: readonly StatusDef[]): StatusDef {
  return firstOfCategory(statuses, 'unstarted') ?? DEFAULT_STATUSES[1]!
}

export function completedStatus(statuses: readonly StatusDef[]): StatusDef {
  return firstOfCategory(statuses, 'completed') ?? DEFAULT_STATUSES[4]!
}

const LEGACY_CATEGORY: Record<string, StatusCategory> = {
  todo: 'unstarted',
  doing: 'started',
  done: 'completed',
}

export function columnFor(statuses: readonly StatusDef[], status: TaskStatus): StatusDef {
  const own = statuses.find((s) => s.id === status)
  if (own !== undefined) return own
  const legacy = LEGACY_CATEGORY[status]
  return (legacy && firstOfCategory(statuses, legacy)) || openingStatus(statuses)
}

export function categoryOf(statuses: readonly StatusDef[], status: TaskStatus): StatusCategory {
  return columnFor(statuses, status).category
}

export function isClosedStatus(statuses: readonly StatusDef[], status: TaskStatus): boolean {
  return categoryOf(statuses, status) === 'completed'
}
