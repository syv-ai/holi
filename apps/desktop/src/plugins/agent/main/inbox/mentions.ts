/**
 * A comment or a task that mentions the person, as an inbox entry
 * (docs/features/note-comments.md, docs/features/tasks.md). Core finds them
 * after a pull (`PluginCtx.onMention`); the inbox is where they wait to be read.
 */
import { commentByline, loginOf } from '@holi/shared'
import type { Mention } from '../../../../main/plugin-api'
import type { InboxNotice } from './rules'

const clip = (text: string, max: number): string => {
  const flat = text.replace(/\s+/g, ' ').trim()
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat
}

export function mentionNotice(m: Mention): InboxNotice {
  if (m.kind === 'task') {
    return {
      title: `${m.author} mentioned you in ${clip(m.title, 60)}`,
      line: clip(m.passage, 300),
      path: m.path,
    }
  }
  return {
    title: `${commentByline({ ...m.comment, author: loginOf(m.comment.author) })} mentioned you`,
    line: `On "${clip(m.quote, 60)}": ${clip(m.comment.body, 300)}`,
    path: m.path,
  }
}
