import { isAgentSurfacePath, isHiddenPath } from './path-safety'
import { isTaskFilePath } from './task-file'
import { DEFAULT_STATUSES } from './statuses'

export type FieldKind =
  | { readonly kind: 'enum'; readonly options: readonly string[] }
  | { readonly kind: 'stamp' }
  | { readonly kind: 'date' }
  | { readonly kind: 'list' }
  | { readonly kind: 'people' }
  | { readonly kind: 'recurrence' }
  | { readonly kind: 'text' }

export interface FieldSpec {
  readonly key: string
  readonly kind: FieldKind
  readonly hidden?: boolean
  readonly required?: boolean
}

const TASK_FIELDS: readonly FieldSpec[] = [
  {
    key: 'status',
    kind: { kind: 'enum', options: DEFAULT_STATUSES.map((s) => s.id) },
    required: true,
  },
  { key: 'priority', kind: { kind: 'enum', options: ['low', 'medium', 'high', 'urgent'] } },
  { key: 'start', kind: { kind: 'stamp' } },
  { key: 'due', kind: { kind: 'stamp' } },
  { key: 'estimate', kind: { kind: 'text' } },
  { key: 'reminder', kind: { kind: 'stamp' } },
  { key: 'recurrence', kind: { kind: 'recurrence' } },
  { key: 'tags', kind: { kind: 'list' } },
  { key: 'assignees', kind: { kind: 'people' } },
  { key: 'order', kind: { kind: 'text' }, hidden: true },
]

const NOTE_FIELDS: readonly FieldSpec[] = [{ key: 'tags', kind: { kind: 'list' } }]

export function frontmatterSchema(
  path: string,
  claimed?: readonly FieldSpec[],
): readonly FieldSpec[] | null {
  if (!path.endsWith('.md')) return null
  if (isAgentSurfacePath(path)) return null
  if (isHiddenPath(path)) return null
  return claimed ?? (isTaskFilePath(path) ? TASK_FIELDS : NOTE_FIELDS)
}

export function frontmatterRows(
  schema: readonly FieldSpec[],
  keys: readonly string[],
): readonly FieldSpec[] {
  const known = new Set(schema.map((f) => f.key))
  return [
    ...schema.filter((f) => f.hidden !== true),
    ...keys.filter((k) => !known.has(k)).map((key): FieldSpec => ({ key, kind: { kind: 'text' } })),
  ]
}

export function isFieldSet(value: unknown): boolean {
  if (value === undefined || value === null || value === '') return false
  return !Array.isArray(value) || value.length > 0
}

export function fieldList(value: unknown): string[] {
  if (Array.isArray(value)) return value.filter((v): v is string => typeof v === 'string')
  return typeof value === 'string' && value.trim() !== '' ? [value] : []
}

export function addableKey(
  raw: string,
  existing: readonly string[],
  schema: readonly FieldSpec[],
): string | null {
  const key = raw.trim()
  if (!/^[^\s:#\-?'"][^:\n]*$/.test(key)) return null
  if (existing.includes(key) || schema.some((f) => f.key === key)) return null
  return key
}

export function scalarFromText(text: string, previous: unknown): string | number | boolean {
  const trimmed = text.trim()
  if (typeof previous === 'number' && trimmed !== '' && Number.isFinite(Number(trimmed))) {
    return Number(trimmed)
  }
  if (typeof previous === 'boolean' && (trimmed === 'true' || trimmed === 'false')) {
    return trimmed === 'true'
  }
  return text
}

export function isRowEditable(value: unknown): boolean {
  if (value === undefined || value === null) return true
  if (Array.isArray(value)) return value.every((v) => typeof v === 'string')
  return typeof value !== 'object'
}
