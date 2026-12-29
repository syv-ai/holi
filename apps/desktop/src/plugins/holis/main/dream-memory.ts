import {
  fitMemoryBudget,
  isMemoryFact,
  memoryEntry,
  memoryOverBudget,
  MEMORY_ARCHIVE,
  MEMORY_FILE,
  MEMORY_TOPICS_DIR,
  redactAddedLines,
  redactSecrets,
} from '@holi/shared'
import { diskFiles, FILE_MAX } from './files'
import { holiMemory } from './memory'

export interface DreamPreview {
  before: string
  after: string
  archived: string[]
  reply: string
  date: string
}

const MAX_REPLY_BYTES = 8 * 1024
const memoryPath = (dir: string): string => `${dir}/${MEMORY_FILE}`
const archivePath = (dir: string): string => `${dir}/${MEMORY_TOPICS_DIR}/${MEMORY_ARCHIVE}.md`

export async function dreamInput(
  root: string,
  dir: string,
): Promise<{ memory: string; archive: string }> {
  const [memory, archive] = await Promise.all([
    diskFiles.readHead(root, memoryPath(dir)),
    diskFiles.readHead(root, archivePath(dir)),
  ])
  if (memory.over || archive.over) throw new Error('Holi memory file is too large.')
  return { memory: memory.text, archive: archive.text }
}

export function previewDream(memory: string, reply: string, date: string): DreamPreview | null {
  if (Buffer.byteLength(reply) > MAX_REPLY_BYTES || Buffer.byteLength(memory) > FILE_MAX)
    return null
  try {
    memoryEntry('date check', date)
  } catch {
    return null
  }
  const safeReply = redactSecrets(reply)
  let parsed: unknown
  try {
    parsed = JSON.parse(safeReply)
  } catch {
    return null
  }
  if (
    parsed === null ||
    typeof parsed !== 'object' ||
    Array.isArray(parsed) ||
    Object.keys(parsed).sort().join(',') !== 'add,archive'
  )
    return null
  const result = parsed as { archive?: unknown; add?: unknown }
  if (
    !Array.isArray(result.archive) ||
    !Array.isArray(result.add) ||
    result.archive.length > 200 ||
    result.add.length > 200 ||
    result.add.some((line) => typeof line !== 'string') ||
    result.archive.some((index) => !Number.isInteger(index))
  )
    return null
  const original =
    memory === ''
      ? []
      : memory.endsWith('\n')
        ? memory.slice(0, -1).split('\n')
        : memory.split('\n')
  const selected = result.archive as number[]
  if (
    selected.some(
      (index) => index < 0 || index >= original.length || !isMemoryFact(original[index]!),
    ) ||
    new Set(selected).size !== selected.length
  )
    return null
  let additions: string[]
  try {
    additions = (result.add as string[]).map((fact) => memoryEntry(fact, date))
  } catch {
    return null
  }
  const redactedOriginal = redactAddedLines(memory, '', true).split('\n')
  const archived = selected.map((index) => redactedOriginal[index]!)
  const removed = new Set(selected)
  if (selected.length === 0 && additions.length === 0) return null
  const after = [...original.filter((_, index) => !removed.has(index)), ...additions]
  const text = after.length === 0 ? '' : `${after.join('\n')}\n`
  const redacted = redactAddedLines(text, memory, memoryOverBudget(text))
  const fitted = fitMemoryBudget(redacted, undefined, date)
  const normalized = fitted.text
  if (Buffer.byteLength(normalized) > FILE_MAX) return null
  return {
    before: memory,
    after: normalized,
    archived: [...archived, ...fitted.moved],
    reply: safeReply,
    date,
  }
}

export async function applyDream(root: string, dir: string, preview: DreamPreview): Promise<void> {
  const memory = holiMemory()
  return memory.withSerial(root, dir, async () => {
    const found = await diskFiles.readFound(root, memoryPath(dir))
    const before = found ?? ''
    if (before !== preview.before) throw new Error('Holi memory changed; preview it again.')
    const current = previewDream(before, preview.reply, preview.date)
    if (
      current === null ||
      current.after !== preview.after ||
      current.archived.join('\n') !== preview.archived.join('\n')
    )
      throw new Error('Holi memory preview is invalid.')
    await memory.archiveMoved(root, dir, preview.archived, preview.date)
    if (found === null) {
      if (!(await diskFiles.createText(root, memoryPath(dir), preview.after)))
        throw new Error('Holi memory changed; preview it again.')
      return
    }
    await diskFiles.writeText(root, memoryPath(dir), preview.after, before)
  })
}

export function parseDreamPreview(raw: unknown): DreamPreview | undefined {
  if (
    raw === null ||
    typeof raw !== 'object' ||
    Array.isArray(raw) ||
    Object.keys(raw).some(
      (key) => !['after', 'archived', 'before', 'date', 'id', 'reply'].includes(key),
    ) ||
    !['after', 'archived', 'before', 'date', 'reply'].every((key) => key in raw)
  )
    return undefined
  const value = raw as Partial<DreamPreview>
  if (
    typeof value.before !== 'string' ||
    typeof value.after !== 'string' ||
    typeof value.reply !== 'string' ||
    typeof value.date !== 'string' ||
    !Array.isArray(value.archived) ||
    value.archived.some((line) => typeof line !== 'string')
  )
    return undefined
  const preview = previewDream(value.before, value.reply, value.date)
  return preview !== null &&
    preview.after === value.after &&
    preview.archived.join('\n') === value.archived.join('\n')
    ? preview
    : undefined
}
