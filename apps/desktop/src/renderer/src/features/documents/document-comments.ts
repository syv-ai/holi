import { Extension, type Editor } from '@tiptap/react'
import type { Node as PMNode } from '@tiptap/pm/model'
import { Plugin, PluginKey, type EditorState } from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'
import {
  anchorAt,
  locateAnchor,
  type CommentAnchor,
  type CommentThread,
  type LineRange,
} from '@holi/shared'

const BASE = 0xe000
const MAX_RANGES = (0xf8ff - BASE + 1) / 2
const MARKS = /[-]/g

export interface PlacedRange {
  id: string
  from: number
  to: number
}

function markdownOf(editor: Editor, doc: PMNode): string | null {
  const manager = editor.markdown
  if (!manager) return null
  return manager.serialize(doc.toJSON())
}

function selectionInFile(
  editor: Editor,
  head: string,
): { text: string; from: number; to: number } | null {
  const { from, to } = editor.state.selection
  if (from >= to) return null
  const tr = editor.state.tr
  tr.insertText(String.fromCharCode(BASE + 1), to)
  tr.insertText(String.fromCharCode(BASE), from)
  const marked = markdownOf(editor, tr.doc)
  if (marked === null) return null
  const start = marked.indexOf(String.fromCharCode(BASE))
  const end = marked.indexOf(String.fromCharCode(BASE + 1))
  if (start === -1 || end === -1 || end < start) return null
  const body = marked.replace(MARKS, '')
  if (end - 1 <= start) return null
  return {
    text: head + body,
    from: head.length + start,
    to: head.length + end - 1,
  }
}

export function selectionAnchor(editor: Editor, head: string): CommentAnchor | null {
  const at = selectionInFile(editor, head)
  return at === null ? null : anchorAt(at.text, at.from, at.to)
}

export function selectionLines(editor: Editor, head: string): LineRange | null {
  const at = selectionInFile(editor, head)
  if (at === null) return null
  const lineOf = (offset: number) => at.text.slice(0, offset).split('\n').length
  const endsAtLineStart = at.to > at.from && at.text[at.to - 1] === '\n'
  const startLine = lineOf(at.from)
  const endLine = Math.max(startLine, lineOf(endsAtLineStart ? at.to - 1 : at.to))
  return { startLine, endLine }
}

const LINE_SYNTAX = /^(?: {0,3}(?:#{1,6} |>\s?|[-*+] (?:\[[ xX]\] )?|\d{1,9}[.)] ))+/

function startAt(body: string, at: number): number {
  if (at !== 0 && body[at - 1] !== '\n') return at
  const syntax = LINE_SYNTAX.exec(body.slice(at, at + 64))
  return syntax ? at + syntax[0].length : at
}

function endAt(body: string, at: number, from: number): number {
  let end = at
  while (end > from && body[end - 1] === '\n') end--
  return end
}

export function placeThreads(
  editor: Editor,
  head: string,
  threads: readonly CommentThread[],
): PlacedRange[] {
  const manager = editor.markdown
  if (!manager || threads.length === 0) return []
  const body = editor.getMarkdown()
  const text = head + body
  const marks: { at: number; char: string }[] = []
  const ids: string[] = []
  for (const thread of threads.slice(0, MAX_RANGES)) {
    const found = locateAnchor(text, thread.anchor)
    if (found === null || found.from < head.length) continue
    const from = startAt(body, found.from - head.length)
    const to = endAt(body, found.to - head.length, from)
    if (to <= from) continue
    const i = ids.length
    ids.push(thread.id)
    marks.push({ at: from, char: String.fromCharCode(BASE + 2 * i) })
    marks.push({ at: to, char: String.fromCharCode(BASE + 2 * i + 1) })
  }
  if (ids.length === 0) return []

  let marked = body
  for (const mark of [...marks].sort((a, b) => b.at - a.at)) {
    marked = marked.slice(0, mark.at) + mark.char + marked.slice(mark.at)
  }
  let doc: PMNode
  try {
    doc = editor.schema.nodeFromJSON(manager.parse(marked))
  } catch {
    return []
  }

  const starts = new Map<number, number>()
  const ends = new Map<number, number>()
  let seen = 0
  doc.descendants((node, pos) => {
    if (!node.isText || node.text === undefined) return
    const value = node.text
    for (let i = 0; i < value.length; i++) {
      const code = value.charCodeAt(i)
      if (code < BASE || code > 0xf8ff) continue
      const range = (code - BASE) >> 1
      const at = pos + i - seen
      if ((code - BASE) % 2 === 0) starts.set(range, at)
      else ends.set(range, at)
      seen++
    }
  })

  const size = editor.state.doc.content.size
  const placed: PlacedRange[] = []
  ids.forEach((id, i) => {
    const from = starts.get(i)
    const to = ends.get(i)
    if (from === undefined || to === undefined || to <= from) return
    if (to > size) return
    placed.push({ id, from, to })
  })
  return placed
}

interface PendingChangeRange {
  id: string
  from: number
  to: number
}

interface CommentsState {
  ranges: readonly PlacedRange[]
  active: string | null
  decorations: DecorationSet
  pendingChangeRanges: readonly PendingChangeRange[]
}

type CommentsMeta = { ranges?: readonly PlacedRange[]; active?: string | null }

const documentCommentsKey = new PluginKey<CommentsState>('documentComments')

function decorate(
  doc: PMNode,
  ranges: readonly PlacedRange[],
  active: string | null,
): DecorationSet {
  return DecorationSet.create(
    doc,
    ranges.map((range) =>
      Decoration.inline(
        range.from,
        range.to,
        {
          class: range.id === active ? 'holi-comment holi-comment-active' : 'holi-comment',
          'data-comment-thread': range.id,
        },
        { id: range.id },
      ),
    ),
  )
}

export function setCommentRanges(editor: Editor, meta: CommentsMeta): void {
  if (editor.isDestroyed) return
  editor.view.dispatch(editor.state.tr.setMeta(documentCommentsKey, meta))
}

/** @public */
export function threadsAt(state: EditorState, pos: number): string[] {
  const set = documentCommentsKey.getState(state)?.decorations
  if (!set) return []
  return set
    .find(pos, pos)
    .filter((d) => d.from <= pos && pos < d.to)
    .map((d) => (d.spec as { id: string }).id)
}

export const DocumentComments = Extension.create<{
  onPress: (id: string) => void
}>({
  name: 'documentComments',

  addOptions() {
    return { onPress: () => undefined }
  },

  addProseMirrorPlugins() {
    const onPress = (id: string) => this.options.onPress(id)
    return [
      new Plugin<CommentsState>({
        key: documentCommentsKey,
        state: {
          init: () => ({
            ranges: [],
            active: null,
            decorations: DecorationSet.empty,
            pendingChangeRanges: [],
          }),
          apply(tr, value, _old, state) {
            const meta = tr.getMeta(documentCommentsKey) as CommentsMeta | undefined
            if (meta !== undefined) {
              const ranges = meta.ranges ?? value.ranges
              const active = meta.active === undefined ? value.active : meta.active
              return {
                ranges,
                active,
                decorations: decorate(state.doc, ranges, active),
                pendingChangeRanges: [],
              }
            }
            if (!tr.docChanged) {
              const pendingChangeRanges = tr.selectionSet
                ? value.pendingChangeRanges.filter((pending) => {
                    const to = tr.mapping.map(pending.to, 1)
                    return tr.selection.empty && tr.selection.head === to
                  })
                : value.pendingChangeRanges
              return pendingChangeRanges === value.pendingChangeRanges
                ? value
                : { ...value, pendingChangeRanges }
            }

            const decorations = value.decorations.map(tr.mapping, tr.doc)
            const ranges = decorations.find().map((d) => ({
              id: (d.spec as { id: string }).id,
              from: d.from,
              to: d.to,
            }))
            const pendingChangeRanges: PendingChangeRange[] = []
            for (const pending of value.pendingChangeRanges) {
              const from = tr.mapping.map(pending.from, -1)
              const beforeEnd = tr.mapping.map(pending.to, -1)
              const to = tr.mapping.map(pending.to, 1)
              const appended = to > beforeEnd
              if (appended && tr.selection.empty && tr.selection.head === to) {
                for (let index = ranges.length - 1; index >= 0; index -= 1) {
                  if (ranges[index]!.id === pending.id) ranges.splice(index, 1)
                }
                ranges.push({ id: pending.id, from, to })
                pendingChangeRanges.push({ id: pending.id, from, to })
              }
            }
            if (tr.getMeta('vimChangeInsert')) {
              const pos = tr.selection.head
              for (const range of value.ranges) {
                if (ranges.some((mapped) => mapped.id === range.id)) continue
                const from = tr.mapping.map(range.from, -1)
                const to = tr.mapping.map(range.to, 1)
                if (from > pos || to < pos) continue
                pendingChangeRanges.push({ id: range.id, from: pos, to: pos })
              }
            }
            return {
              active: value.active,
              ranges,
              decorations: decorate(state.doc, ranges, value.active),
              pendingChangeRanges,
            }
          },
        },
        props: {
          decorations(state) {
            return documentCommentsKey.getState(state)?.decorations
          },
          handleDOMEvents: {
            blur(view) {
              view.dispatch(view.state.tr.setMeta(documentCommentsKey, {}))
              return false
            },
          },
          handleClick(view, pos) {
            const ids = threadsAt(view.state, pos)
            const id = ids.at(-1)
            if (id === undefined) return false
            onPress(id)
            return false
          },
        },
      }),
    ]
  },
})
