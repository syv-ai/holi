import { Fragment, Slice } from '@tiptap/pm/model'
import type { Node as ProseMirrorNode, Schema } from '@tiptap/pm/model'
import { TextSelection, type Transaction } from '@tiptap/pm/state'
import { canJoin } from '@tiptap/pm/transform'
import type { EditorView } from '@tiptap/pm/view'
import { closeHistory } from '@tiptap/pm/history'
import {
  containerAt,
  graphemeBoundaries,
  logicalLineAt as lineAt,
  logicalLineSeparator,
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

  const content = Array.from({ length: repetitions }, () => register.content.content).reduce(
    (combined, fragment) => combined.append(fragment),
    Fragment.empty,
  )
  return new Slice(content, register.content.openStart, register.content.openEnd)
}

function insertLines(tr: Transaction, pos: number, content: Slice) {
  tr.replaceRange(pos, pos, content)
  if (!tr.docChanged) return pos
  const inserted = tr.steps.length
  for (const at of [tr.mapping.map(pos, 1), tr.mapping.map(pos, -1)]) {
    const $at = tr.doc.resolve(at)
    if (
      $at.nodeBefore?.type.isInGroup('list') &&
      $at.nodeBefore.type === $at.nodeAfter?.type &&
      canJoin(tr.doc, at)
    )
      tr.join(at)
  }
  return tr.mapping.slice(inserted).map(pos)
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
  const head = lineAt(view.state, Math.min(anchor, cursor))?.block
  const content = repeatVimRegister(
    register,
    count,
    head ? logicalLineSeparator(view.state, head) : null,
  )
  const plan = planLineRange(view.state, anchor, cursor, { kind: 'p', content })
  if (plan.kind === 'rejected') return plan.feedback
  if (!plan.mutation) return 'Vim register does not fit at this position; no text was changed'
  const tr = closeHistory(applyMutation(view.state.tr, plan.mutation))
  tr.setSelection(TextSelection.near(tr.doc.resolve(plan.caret), 1)).scrollIntoView()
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
  const pasteRegister = { ...register, content }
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
    if (pasteRegister.linewiseContainer) {
      const item = line && containerAt(view.state, line.block.from, ['listItem', 'taskItem'])
      const node = item ? view.state.doc.nodeAt(item.pos) : null
      if (!item || item.type !== pasteRegister.linewiseContainer || !node) {
        onFeedback?.('Vim list register must be pasted into a matching list; no text was changed')
      } else {
        const insertAt = key === 'p' ? item.pos + node.nodeSize : item.pos
        const tr = closeHistory(
          view.state.tr.replaceRange(insertAt, insertAt, pasteRegister.content),
        )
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
