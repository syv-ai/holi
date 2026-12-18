import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, open, readdir, realpath } from 'node:fs/promises'
import { join } from 'node:path'

const MAX_FILES = 10000
const MAX_FILE_BYTES = 1024 * 1024

export async function readCompletedHistory({ provider, config, cwd, conversationId, markers }) {
  if (
    !['codex', 'pi'].includes(provider) ||
    !Array.isArray(markers) ||
    ![2, 4].includes(markers.length) ||
    markers.some((marker) => typeof marker !== 'string' || !marker || marker.length > 4096)
  )
    throw new Error('Invalid native history request')
  const expectedCwd = await realpath(cwd)
  const expectedConfig = await realpath(config)
  const sessions = join(expectedConfig, 'sessions')
  let sessionInfo
  try {
    sessionInfo = await lstat(sessions)
  } catch (error) {
    if (error.code === 'ENOENT') return null
    throw error
  }
  if (!sessionInfo.isDirectory() || sessionInfo.isSymbolicLink())
    throw new Error('Native history directory is invalid')
  const root = await realpath(sessions)
  if (root !== sessions) throw new Error('Native history directory escaped provider config')
  const files = []
  let visited = 0
  async function walk(directory, depth = 0) {
    if (depth > 16) throw new Error('Native history search exceeded its depth bound')
    const entries = await readdir(directory, { withFileTypes: true })
    visited += entries.length
    if (visited > MAX_FILES * 2) throw new Error('Native history search exceeded its bound')
    for (const entry of entries) {
      const path = join(directory, entry.name)
      const info = await lstat(path)
      if (info.isSymbolicLink()) throw new Error('Native history contains a symlink')
      if (info.isDirectory()) await walk(path, depth + 1)
      else if (info.isFile() && path.endsWith('.jsonl')) {
        files.push(path)
        if (files.length > MAX_FILES) throw new Error('Native history search exceeded its bound')
      }
    }
  }
  await walk(root)
  const matches = []
  for (const path of files) {
    const info = await lstat(path)
    if (!info.isFile() || info.nlink !== 1 || info.size > MAX_FILE_BYTES)
      throw new Error('Native history file is invalid')
    const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW)
    let text
    try {
      const current = await file.stat()
      if (
        !current.isFile() ||
        current.ino !== info.ino ||
        current.dev !== info.dev ||
        current.nlink !== 1
      )
        throw new Error('Native history file changed')
      text = await file.readFile({ encoding: 'utf8' })
      if (text.length > MAX_FILE_BYTES) throw new Error('Native history file exceeded its bound')
    } finally {
      await file.close()
    }
    const lines = text.split('\n')
    const trailing = lines.at(-1) === '' ? '' : lines.pop()
    let rows
    try {
      rows = lines.filter(Boolean).map((line) => JSON.parse(line))
      if (trailing) {
        try {
          JSON.parse(trailing)
        } catch {
          continue
        }
        rows.push(JSON.parse(trailing))
      }
    } catch {
      throw new Error('Native history contains malformed completed data')
    }
    if (!rows.every((row) => row && typeof row === 'object' && !Array.isArray(row)))
      throw new Error('Native history contains malformed rows')
    const textOf = (content) =>
      Array.isArray(content)
        ? content
            .filter(
              (part) =>
                part?.type === 'input_text' ||
                part?.type === 'output_text' ||
                part?.type === 'text',
            )
            .map((part) => part.text ?? '')
            .join('')
        : typeof content === 'string'
          ? content
          : ''
    let owned = false
    let sequence = []
    let completed = false
    let completedPosition = -1
    if (provider === 'codex') {
      for (const [position, row] of rows.entries()) {
        if (
          row.type === 'session_meta' &&
          row.payload?.id === conversationId &&
          row.payload?.cwd === expectedCwd
        )
          owned = true
        if (
          row.type === 'response_item' &&
          row.payload?.type === 'message' &&
          ['user', 'assistant'].includes(row.payload.role)
        )
          sequence.push({ role: row.payload.role, text: textOf(row.payload.content), position })
        if (row.type === 'event_msg' && row.payload?.type === 'task_complete') {
          completed = true
          completedPosition = position
        }
      }
    } else {
      const header = rows[0]
      owned =
        header?.type === 'session' && header.id === conversationId && header.cwd === expectedCwd
      const byId = new Map(
        rows
          .filter((row) => row.type !== 'session' && typeof row.id === 'string')
          .map((row) => [row.id, row]),
      )
      const active = []
      const visitedIds = new Set()
      let leaf = rows.at(-1)?.id
      while (leaf && byId.has(leaf)) {
        if (visitedIds.has(leaf)) throw new Error('Native history branch contains a cycle')
        visitedIds.add(leaf)
        const row = byId.get(leaf)
        active.push(row)
        leaf = row.parentId
      }
      for (const row of active.reverse()) {
        if (row.message?.role === 'user')
          sequence.push({ role: 'user', text: textOf(row.message.content) })
        if (row.message?.role === 'assistant' && row.message.stopReason === 'stop') {
          sequence.push({ role: 'assistant', text: textOf(row.message.content) })
          completed = true
        } else if (row.message?.role === 'assistant' && row.message.stopReason !== 'stop') {
          sequence.push({ role: 'invalid-assistant', text: '' })
        }
      }
    }
    const expected = markers.map((text, index) => ({
      role: index % 2 === 0 ? 'user' : 'assistant',
      text,
    }))
    const found = sequence.some(
      (_, index) =>
        (provider !== 'codex' ||
          sequence[index + expected.length - 1]?.position <= completedPosition) &&
        expected.every(
          (item, offset) =>
            sequence[index + offset]?.role === item.role &&
            sequence[index + offset]?.text.includes(item.text),
        ),
    )
    if (owned && completed && found)
      matches.push({
        path,
        sha256: createHash('sha256').update(text).digest('hex'),
        conversationId,
        content: text,
      })
  }
  if (matches.length > 1) throw new Error('Native history is ambiguous')
  return matches[0] ?? null
}
