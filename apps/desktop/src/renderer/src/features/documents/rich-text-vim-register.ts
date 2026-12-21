import { Fragment, Slice } from '@tiptap/pm/model'
import type { Node as ProseMirrorNode, Schema } from '@tiptap/pm/model'
import { TextSelection, type EditorState, type Transaction } from '@tiptap/pm/state'
import { canJoin } from '@tiptap/pm/transform'
import type { EditorView } from '@tiptap/pm/view'
import { closeHistory } from '@tiptap/pm/history'
import {
  containerAt,
  graphemeBoundaries,
  logicalLineAt as lineAt,
  logicalLineSeparator,
  logicalLines,
  STRUCTURAL_CONTAINERS,
} from './rich-text-vim-range'
import { applyMutation, planLineRange } from './rich-text-vim-lines'

function cappedCount(count: number) {
  return Math.min(999, Math.max(1, count))
}

export type VimRegister = {
  content: Slice
  schema: Schema
  linewise: boolean
  linewiseTextblock?: 'codeBlock' | 'textLines'
  linewiseContainer?: 'listItem' | 'taskItem'
}

function repeatVimRegister(
  register: VimRegister,
  count: number,
  separator: ProseMirrorNode | null,
) {
  const repetitions = cappedCount(count)
  if (repetitions === 1) return register.content

  if (register.linewiseTextblock === 'codeBlock') {
    const first = register.content.content.firstChild
    if (first?.type.name !== 'codeBlock') {
      const value = register.content.content.textBetween(0, register.content.content.size, '\n')
      const repeated = Array.from({ length: repetitions }, () => value).join('\n')
      const content = repeated
        ? Fragment.from(register.schema.text(repeated, first?.marks))
        : Fragment.from(register.schema.text('\n'.repeat(repetitions - 1)))
      return new Slice(content, register.content.openStart, register.content.openEnd)
    }
  }

  if (register.linewiseTextblock === 'textLines') {
    if (separator) {
      const content = Array.from({ length: repetitions }, () => register.content.content).reduce(
        (combined, fragment, index) =>
          index === 0 ? fragment : combined.append(Fragment.from(separator!)).append(fragment),
        Fragment.empty,
      )
      return new Slice(content, register.content.openStart, register.content.openEnd)
    }
  }

  const nodes: ProseMirrorNode[] = []
  for (let repetition = 0; repetition < repetitions; repetition++)
    register.content.content.forEach((node) => {
      const before = nodes.at(-1)
      if (register.linewise && joinsList(before, node))
        nodes[nodes.length - 1] = before.copy(before.content.append(node.content))
      else nodes.push(node)
    })
  return new Slice(Fragment.from(nodes), register.content.openStart, register.content.openEnd)
}

function joinsList(
  before: ProseMirrorNode | null | undefined,
  after: ProseMirrorNode | null,
): before is ProseMirrorNode {
  return !!before?.type.isInGroup('list') && before.type === after?.type
}

function joinLists(tr: Transaction, from: number, to: number, steps: number) {
  const mapping = tr.mapping.slice(steps)
  const joined = tr.steps.length
  for (const at of [mapping.map(to, 1), mapping.map(from, -1)]) {
    const $at = tr.doc.resolve(at)
    if (joinsList($at.nodeBefore, $at.nodeAfter) && canJoin(tr.doc, at)) tr.join(at)
  }
  return tr.mapping.slice(joined)
}

function insertLines(tr: Transaction, pos: number, content: Slice) {
  const steps = tr.steps.length
  tr.replaceRange(pos, pos, content)
  if (!tr.docChanged) return pos
  return joinLists(tr, pos, pos, steps).map(pos)
}

function listItemsOf(register: VimRegister) {
  const lists = register.content.content.content
  if (!register.linewise || !lists.length || !lists.every((node) => node.type.isInGroup('list')))
    return null
  const items = lists.flatMap((list) => list.content.content)
  const types = new Set(items.map((item) => item.type.name))
  return {
    content: new Slice(Fragment.from(items), 0, 0),
    container: types.size === 1 ? [...types][0] : undefined,
  }
}

type Line = NonNullable<ReturnType<typeof lineAt>>

function paragraphsOf(schema: Schema, blocks: Fragment) {
  const paragraph = schema.nodes.paragraph!
  const lines: ProseMirrorNode[] = []
  blocks.forEach((node) => {
    if (!node.isTextblock) lines.push(node)
    else
      for (const { from, to } of logicalLines({ from: 0, to: node.content.size, node }))
        lines.push(paragraph.create(null, node.content.cut(from, to)))
  })
  return Fragment.from(lines)
}

function quoteDepth(state: EditorState, line: Line) {
  const $line = state.doc.resolve(line.block.from)
  let depth = 0
  while (depth < $line.depth - 1 && $line.node(-1 - depth).type.name === 'blockquote') depth++
  return depth
}

function quotedLinesAt(
  state: EditorState,
  first: Line,
  last: Line,
  content: Slice,
  joins: boolean,
) {
  const inItem = !!containerAt(state, first.block.from, ['listItem', 'taskItem'])
  const sameParent =
    state.doc.resolve(first.block.from).start(-1) === state.doc.resolve(last.block.from).start(-1)
  let levels = joins || inItem ? Infinity : sameParent ? quoteDepth(state, first) : 0
  let lines = content.content
  while (
    levels-- > 0 &&
    lines.childCount &&
    lines.content.every((node) => node.type.name === 'blockquote')
  )
    lines = Fragment.from(lines.content.flatMap((quote) => quote.content.content))
  if (lines === content.content) return content
  return new Slice(inItem ? paragraphsOf(state.schema, lines) : lines, 0, 0)
}

export function replaceVimRegisterSelection(
  view: EditorView,
  from: number,
  to: number,
  register: VimRegister,
  count: number,
  closeHistoryBoundary: () => void,
) {
  const head = (lineAt(view.state, from) ?? lineAt(view.state, from + 1))?.block
  const content = repeatVimRegister(
    register,
    count,
    head ? logicalLineSeparator(view.state, head) : null,
  )
  const tr = closeHistory(view.state.tr.replaceRange(from, to, content))
  try {
    tr.doc.check()
    if (!tr.docChanged) return false
    tr.setSelection(TextSelection.near(tr.doc.resolve(from), 1)).scrollIntoView()
    view.dispatch(tr)
    closeHistoryBoundary()
    return true
  } catch {
    return false
  }
}

export function putVimLines(
  view: EditorView,
  anchor: number,
  cursor: number,
  register: VimRegister,
  count: number,
  closeHistoryBoundary: () => void,
): true | string {
  const first = lineAt(view.state, Math.min(anchor, cursor))
  const last = lineAt(view.state, Math.max(anchor, cursor))
  const repeated = repeatVimRegister(
    register,
    count,
    first ? logicalLineSeparator(view.state, first.block) : null,
  )
  const content =
    first && last
      ? quotedLinesAt(
          view.state,
          first,
          last,
          repeated,
          first.from > first.block.from || last.to < last.block.to,
        )
      : repeated
  const plan = planLineRange(view.state, anchor, cursor, { kind: 'p', content })
  if (plan.kind === 'rejected') return plan.feedback
  if (!plan.mutation) return 'Vim register does not fit at this position; no text was changed'
  const tr = closeHistory(applyMutation(view.state.tr, plan.mutation))
  const edits = plan.mutation.kind === 'sequence' ? plan.mutation.edits : [plan.mutation]
  const caret = joinLists(
    tr,
    Math.min(...edits.map((edit) => edit.range.from)),
    Math.max(...edits.map((edit) => edit.range.to)),
    0,
  ).map(plan.caret)
  tr.setSelection(TextSelection.near(tr.doc.resolve(caret), 1)).scrollIntoView()
  view.dispatch(tr)
  closeHistoryBoundary()
  return true
}

export function pasteVimRegister(
  view: EditorView,
  key: 'p' | 'P',
  register: VimRegister,
  count: number,
  editable: () => boolean,
  onFeedback: ((message: string) => void) | undefined,
  updateCount: () => void,
  closeHistoryBoundary: () => void,
) {
  const repetitions = cappedCount(count)
  const line = lineAt(view.state, view.state.selection.head)
  const separator = line ? logicalLineSeparator(view.state, line.block) : null
  const content = repeatVimRegister(register, repetitions, separator)
  const pasteRegister = {
    ...register,
    content:
      register.linewise && line ? quotedLinesAt(view.state, line, line, content, false) : content,
  }
  if (count) updateCount()
  if (editable()) {
    const nested = line && containerAt(view.state, line.block.from, STRUCTURAL_CONTAINERS)
    const at =
      pasteRegister.linewise && line
        ? nested
          ? nested.type === 'tableCell' || nested.type === 'tableHeader'
            ? key === 'p'
              ? line.block.to + 1
              : line.block.from - 1
            : key === 'p'
              ? line.block.to
              : line.block.from
          : key === 'p'
            ? line.block.to + 1
            : line.block.from - 1
        : key === 'p' && !pasteRegister.linewise
          ? (graphemeBoundaries(view.state, line?.from ?? 0, line?.to ?? 0).find(
              (at) => at > view.state.selection.head,
            ) ?? view.state.selection.head)
          : view.state.selection.head
    const pos = Math.max(0, Math.min(at, view.state.doc.content.size))
    const item = line && containerAt(view.state, line.block.from, ['listItem', 'taskItem'])
    const registerBlocks = pasteRegister.content.content.content
    const mixedListRegister =
      pasteRegister.linewise &&
      registerBlocks.some((block) => block.type.isInGroup('list')) &&
      !registerBlocks.every((block) => block.type.isInGroup('list'))
    const items = pasteRegister.linewiseContainer
      ? { content, container: pasteRegister.linewiseContainer }
      : item && listItemsOf(pasteRegister)
    if (mixedListRegister && item) {
      onFeedback?.('Vim list register must be pasted into a matching list; no text was changed')
    } else if (items) {
      const node = item ? view.state.doc.nodeAt(item.pos) : null
      if (!item || item.type !== items.container || !node) {
        onFeedback?.('Vim list register must be pasted into a matching list; no text was changed')
      } else {
        const insertAt = key === 'p' ? item.pos + node.nodeSize : item.pos
        const tr = closeHistory(view.state.tr.replaceRange(insertAt, insertAt, items.content))
        try {
          tr.doc.check()
          if (!tr.docChanged) throw new Error('empty replacement')
          view.dispatch(
            tr.setSelection(TextSelection.near(tr.doc.resolve(insertAt), 1)).scrollIntoView(),
          )
          closeHistoryBoundary()
          updateCount()
        } catch {
          onFeedback?.('Vim register does not fit at this position; no text was changed')
        }
      }
    } else if (
      line &&
      pasteRegister.linewise &&
      pasteRegister.linewiseTextblock !== 'codeBlock' &&
      line.block.node.type.name === 'codeBlock'
    ) {
      onFeedback?.('Vim register does not fit in a code block; no text was changed')
    } else if (
      line &&
      pasteRegister.linewiseTextblock === 'codeBlock' &&
      line.block.node.type.name === 'codeBlock'
    ) {
      const repeated = content.content.textBetween(0, content.content.size, '\n')
      const insertion = key === 'p' ? `\n${repeated}` : `${repeated}\n`
      const atLine = key === 'p' ? line.to : line.from
      const tr = closeHistory(view.state.tr.insertText(insertion, atLine))
      if (tr.docChanged) {
        const caret = atLine + (key === 'p' ? 1 : 0)
        view.dispatch(
          tr.setSelection(TextSelection.near(tr.doc.resolve(caret), 1)).scrollIntoView(),
        )
        closeHistoryBoundary()
        updateCount()
      }
    } else if (
      line &&
      nested?.type === 'taskItem' &&
      pasteRegister.linewiseTextblock === 'textLines'
    ) {
      const paragraph = view.state.schema.nodes.paragraph!
      const lines = logicalLines(line.block)
      const blocks = lines.map(({ from, to }) =>
        paragraph.create(
          null,
          line.block.node.content.cut(from - line.block.from, to - line.block.from),
        ),
      )
      const pasted = paragraphsOf(
        view.state.schema,
        content.content.firstChild?.isBlock
          ? content.content
          : Fragment.from(paragraph.create(null, content.content)),
      ).content
      const index = lines.findIndex(({ from }) => from === line.from) + (key === 'p' ? 1 : 0)
      blocks.splice(index, 0, ...pasted)
      const tr = closeHistory(
        view.state.tr.replaceWith(line.block.from - 1, line.block.to + 1, blocks),
      )
      const caret =
        line.block.from + blocks.slice(0, index).reduce((size, node) => size + node.nodeSize, 0)
      try {
        tr.doc.check()
        view.dispatch(
          tr.setSelection(TextSelection.near(tr.doc.resolve(caret), 1)).scrollIntoView(),
        )
        closeHistoryBoundary()
        updateCount()
      } catch {
        onFeedback?.('Vim register does not fit at this position; no text was changed')
      }
    } else if (
      line &&
      pasteRegister.linewiseTextblock === 'textLines' &&
      line.block.node.type.name !== 'codeBlock'
    ) {
      if (separator) {
        const repeated = content.content
        const heading = line.block.node.type.name === 'heading'
        const fragment = heading
          ? Fragment.from(view.state.schema.nodes.paragraph!.create(null, repeated))
          : key === 'p'
            ? Fragment.from(separator).append(repeated)
            : repeated.append(Fragment.from(separator))
        const atLine = heading
          ? key === 'p'
            ? line.block.to + 1
            : line.block.from - 1
          : key === 'p'
            ? line.to
            : line.from
        const tr = closeHistory(view.state.tr.insert(atLine, fragment))
        try {
          tr.doc.check()
          view.dispatch(
            tr
              .setSelection(
                TextSelection.near(tr.doc.resolve(atLine + (heading || key === 'p' ? 1 : 0)), 1),
              )
              .scrollIntoView(),
          )
          closeHistoryBoundary()
          updateCount()
        } catch {
          onFeedback?.('Vim register does not fit at this position; no text was changed')
        }
      }
    } else if (line && pasteRegister.linewise && nested) {
      const tr = closeHistory(view.state.tr)
      const caret = insertLines(tr, pos, pasteRegister.content)
      try {
        tr.doc.check()
        if (!tr.docChanged) throw new Error('empty replacement')
        closeHistoryBoundary()
        view.dispatch(
          tr
            .setSelection(
              TextSelection.near(tr.doc.resolve(Math.min(caret, tr.doc.content.size)), 1),
            )
            .scrollIntoView(),
        )
        updateCount()
      } catch {
        onFeedback?.('Vim register does not fit at this position; no text was changed')
      }
    } else {
      closeHistoryBoundary()
      const tr = closeHistory(view.state.tr)
      const caret = insertLines(tr, pos, pasteRegister.content)
      try {
        tr.doc.check()
        if (!tr.docChanged) throw new Error('empty replacement')
        view.dispatch(
          tr.setSelection(TextSelection.near(tr.doc.resolve(caret), 1)).scrollIntoView(),
        )
        closeHistoryBoundary()
        updateCount()
      } catch {
        onFeedback?.('Vim register does not fit at this position; no text was changed')
      }
    }
  }
  return true
}
