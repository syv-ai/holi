/**
 * A session's latest exchange, for the dock's small chat: the last thing the
 * person asked, the agent's reply to it so far, and what it is doing when it
 * has not replied yet. Read from the tail of Claude Code's transcript
 * (`<config dir>/projects/<cwd slug>/<conversation id>.jsonl`).
 *
 * The transcript is Claude Code's private format and changes between
 * releases, so this reads only what it needs, skips anything it does not
 * know, and never throws: a line it cannot read is a line it does not show.
 *
 * NOTE: no `electron` import, so this loads under vitest.
 */
import { open, readdir, stat } from 'node:fs/promises'
import { basename, join } from 'node:path'

export interface Exchange {
  /** The person's last prompt, or null when the tail holds none. */
  prompt: string | null
  /** The agent's latest words since that prompt: its last text block, which
   *  is its answer once the turn ends (the earlier ones narrate the work). */
  reply: string | null
  /** What it did last since its last words, as a short line ("Editing
   *  push.ts"), or null when its words are the last thing. */
  activity: string | null
}

/** How much of a transcript's end is read: a long turn's tool results are
 *  large, and the prompt is usually within this. */
const TAIL_BYTES = 512 * 1024
/** Kept short: the small chat shows a reply, not a document. */
const MAX_TEXT = 4000

type Block = { type?: unknown; text?: unknown; name?: unknown; input?: unknown }

function blocks(content: unknown): Block[] {
  if (typeof content === 'string') return [{ type: 'text', text: content }]
  return Array.isArray(content) ? (content as Block[]) : []
}

/** Text Claude Code wraps itself (commands, reminders, notifications) is not
 *  something the person typed. */
const WRAPPED = /^\s*<(command-|local-command|system-reminder|task-notification|bash-)/
const CAVEAT = /^\s*Caveat:/

/** The person's words in a user line, or null for a tool result, a meta line
 *  or text Claude Code wrote. */
function promptOf(line: Record<string, unknown>): string | null {
  if (line.isMeta === true || line.isSidechain === true || line.isCompactSummary === true) {
    return null
  }
  const origin = (line.origin as { kind?: unknown } | undefined)?.kind
  if (origin !== undefined && origin !== 'human') return null
  const content = (line.message as { content?: unknown } | undefined)?.content
  const texts = blocks(content)
  if (texts.some((b) => b.type === 'tool_result')) return null
  const text = texts
    .filter((b) => b.type === 'text' && typeof b.text === 'string')
    .map((b) => b.text as string)
    .join('\n')
    .trim()
  if (text === '' || WRAPPED.test(text) || CAVEAT.test(text)) return null
  return text
}

/** A tool call as a short line a person reads. */
function activityOf(block: Block): string {
  const name = typeof block.name === 'string' ? block.name : 'a tool'
  const input = (block.input ?? {}) as Record<string, unknown>
  const file = typeof input.file_path === 'string' ? basename(input.file_path) : null
  const str = (v: unknown) => (typeof v === 'string' ? v : null)
  switch (name) {
    case 'Read':
      return file === null ? 'Reading' : `Reading ${file}`
    case 'Edit':
    case 'MultiEdit':
    case 'Write':
    case 'NotebookEdit':
      return file === null ? 'Editing' : `Editing ${file}`
    case 'Bash': {
      const what = str(input.description) ?? str(input.command)?.split('\n')[0] ?? null
      return what === null ? 'Running a command' : `Running: ${what.slice(0, 60)}`
    }
    case 'Grep':
    case 'Glob':
      return 'Searching the vault'
    case 'WebSearch':
    case 'WebFetch':
      return 'Looking on the web'
    case 'Task':
    case 'Agent':
      return 'Working with a helper'
    case 'TodoWrite':
      return 'Planning'
    case 'AskUserQuestion':
      return 'Asking you something'
    default:
      return name.startsWith('mcp__') ? `Using ${name.split('__')[1] ?? 'a connector'}` : name
  }
}

const clip = (text: string): string =>
  text.length <= MAX_TEXT ? text : `${text.slice(0, MAX_TEXT).trimEnd()}…`

/**
 * The latest exchange in a transcript's lines, oldest first. Pure.
 * @public exported for its test
 */
export function readExchange(lines: readonly string[]): Exchange {
  let prompt: string | null = null
  let replies: string[] = []
  let activity: string | null = null
  for (const raw of lines) {
    let line: Record<string, unknown>
    try {
      const parsed: unknown = JSON.parse(raw)
      if (parsed === null || typeof parsed !== 'object') continue
      line = parsed as Record<string, unknown>
    } catch {
      continue
    }
    if (line.isSidechain === true) continue
    if (line.type === 'user') {
      const said = promptOf(line)
      if (said !== null) {
        prompt = said
        replies = []
        activity = null
      }
      continue
    }
    if (line.type !== 'assistant') continue
    for (const block of blocks((line.message as { content?: unknown } | undefined)?.content)) {
      if (block.type === 'text' && typeof block.text === 'string' && block.text.trim() !== '') {
        replies.push(block.text.trim())
        activity = null
      } else if (block.type === 'tool_use') {
        activity = activityOf(block)
      }
    }
  }
  return {
    prompt: prompt === null ? null : clip(prompt),
    reply: replies.length === 0 ? null : clip(replies[replies.length - 1]!),
    activity,
  }
}

/** The transcript of a conversation under a config directory, wherever its
 *  cwd slug put it, or null. */
async function findTranscript(configDir: string, conversationId: string): Promise<string | null> {
  if (!/^[A-Za-z0-9-]+$/.test(conversationId)) return null
  const projects = join(configDir, 'projects')
  let dirs: string[]
  try {
    dirs = await readdir(projects)
  } catch {
    return null
  }
  for (const dir of dirs) {
    const path = join(projects, dir, `${conversationId}.jsonl`)
    try {
      if ((await stat(path)).isFile()) return path
    } catch {
      // Not in this project.
    }
  }
  return null
}

/** The latest exchange of a conversation, or null when its transcript cannot
 *  be found or read. Never throws. */
export async function conversationExchange(
  configDir: string,
  conversationId: string,
): Promise<Exchange | null> {
  const path = await findTranscript(configDir, conversationId)
  if (path === null) return null
  try {
    const file = await open(path, 'r')
    try {
      const { size } = await file.stat()
      const start = Math.max(0, size - TAIL_BYTES)
      const buffer = Buffer.alloc(size - start)
      await file.read(buffer, 0, buffer.length, start)
      const lines = buffer.toString('utf8').split('\n')
      // A tail that starts mid-line drops that line.
      if (start > 0) lines.shift()
      return readExchange(lines)
    } finally {
      await file.close()
    }
  } catch {
    return null
  }
}
