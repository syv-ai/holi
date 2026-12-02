/**
 * An item's whole text (docs/features/radar.md, What the person touches),
 * read from its source when the person opens the item and never kept, so
 * Radar holds no more of a mail than triage needs:
 *
 * - a task: its file's description;
 * - a note's checkbox: the part of the note it stands in, heading to heading;
 * - a meeting: its minutes;
 * - a mail: the thread's last three messages;
 * - a pull request, review or issue: its description on GitHub;
 * - a conversation's card: what its reading said, and the conversation's
 *   last turns from its transcript, with the command that resumes it.
 *
 * Other sources (Dash, calendar, branches, Discord, connected tools) have no
 * text beyond what the item already says, so they have none here.
 */
import { parseTaskFile } from '@holi/shared'
import { readingText, resumeCommand, type Progress, type Turn } from '../shared/progress'
import type { Item } from '../shared/rank'
import { threadText, type CallCapability, type Thread } from './collectors/google'

export interface ItemDetails {
  /** Where the text is from, in words. */
  from: string
  text: string
  /** Markdown, to be shown formatted; a mail is plain text, its line
   *  breaks its own. */
  markdown: boolean
  /** The shell command that takes a conversation up again. */
  resume?: string
}

export interface DetailsDeps {
  /** A vault file's text, or null when it is not there. */
  readVault(path: string): Promise<string | null>
  call: CallCapability
  /** A pull request's or issue's description by its GitHub node id; null
   *  when not signed in or GitHub has none. */
  githubBody(nodeId: string): Promise<string | null>
  /** A conversation's last reading and its transcript's last turns, or
   *  null when Radar has no reading of it. */
  reading(session: string): Promise<{ progress: Progress; turns: Turn[] } | null>
}

/** Enough to read; a longer text is cut, with the source one click away. */
const MAX_TEXT = 20_000

const HEADING = /^(#{1,6})\s/

/** A task file's description: its body without the heading that is its title. */
function taskDescription(file: string, path: string): string {
  return parseTaskFile(file, path)
    .description.replace(/^\s*#{1,6}\s[^\n]*\n?/, '')
    .trim()
}

/** The part of a note a checkbox stands in: from the heading above it to the
 *  next heading at that level or higher (the whole note without one). */
function sectionOf(note: string, box: string): string {
  const lines = note.split('\n')
  const at = lines.findIndex((l) => /^\s*[-*+] \[ \]/.test(l) && l.includes(box))
  if (at === -1) return box
  let start = at
  while (start > 0 && !HEADING.test(lines[start]!)) start--
  const level = HEADING.exec(lines[start]!)?.[1]?.length ?? 0
  let end = at + 1
  while (end < lines.length) {
    const h = HEADING.exec(lines[end]!)
    if (h !== null && (level === 0 || h[1]!.length <= level)) break
    end++
  }
  return lines.slice(start, end).join('\n').trim()
}

/** Runs of blank lines (a mail's signature and quoting) made one, and a
 *  long text cut. */
function tidy(text: string): string {
  const t = text
    .replace(/\r\n?/g, '\n')
    .replace(/[^\S\n]+$/gm, '')
    .replace(/\n{3,}/g, '\n\n')
  return t.length > MAX_TEXT ? `${t.slice(0, MAX_TEXT)}\n\n…` : t
}

export function detailsReader(deps: DetailsDeps) {
  return async (item: Item): Promise<ItemDetails | null> => {
    const sid = item.signalId
    const found = await (async (): Promise<ItemDetails | null> => {
      if (item.source === 'tasks' && item.path !== undefined) {
        const file = await deps.readVault(item.path)
        const text = file === null ? '' : taskDescription(file, item.path)
        return text === '' ? null : { from: 'The task', text, markdown: true }
      }
      if (item.source === 'notes' && item.path !== undefined) {
        const note = await deps.readVault(item.path)
        return note === null
          ? null
          : { from: 'The note', text: sectionOf(note, item.title), markdown: true }
      }
      if (item.source === 'meetings' && item.path !== undefined) {
        const minutes =
          (await deps.readVault(`${item.path}/minutes.md`)) ??
          (await deps.readVault(`${item.path}/minutes.local.md`))
        return minutes === null
          ? null
          : { from: 'The minutes', text: minutes.trim(), markdown: true }
      }
      if (item.source === 'mail') {
        const id = sid.replace(/^mail:(sent:)?/, '')
        const thread = (await deps.call('google.thread', { id })) as Thread
        return { from: 'The latest mail', text: threadText(thread, MAX_TEXT), markdown: false }
      }
      if (item.source === 'github') {
        const body = await deps.githubBody(sid.replace(/^github:(review:)?/, ''))
        const text = body?.trim() ?? ''
        return text === '' ? null : { from: 'On GitHub', text, markdown: true }
      }
      if (item.source === 'chats') {
        const r = await deps.reading(sid.replace(/^chats:/, ''))
        return r === null
          ? null
          : {
              from: 'The conversation',
              text: readingText(r.progress, r.turns),
              markdown: true,
              resume: resumeCommand(r.progress),
            }
      }
      return null
    })()
    return found === null ? null : { ...found, text: tidy(found.text) }
  }
}
