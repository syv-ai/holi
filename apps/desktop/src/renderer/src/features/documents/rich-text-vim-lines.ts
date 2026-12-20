import { Fragment, Slice, type Node as ProseMirrorNode } from '@tiptap/pm/model'
import { EditorState, TextSelection, type Transaction } from '@tiptap/pm/state'
import { logicalLineAt, normalCaret, sameCell, TABLE_CELLS } from './rich-text-vim-range'
import type { VimRegister } from './rich-text-vim-register'

type PrimitiveMutation =
  | { kind: 'delete'; range: { from: number; to: number }; replacement?: never }
  | { kind: 'replace'; range: { from: number; to: number }; replacement: Slice }
export type Mutation = PrimitiveMutation | { kind: 'sequence'; edits: readonly PrimitiveMutation[] }

function mutationSequence(edits: readonly PrimitiveMutation[]): Mutation {
  const ordered = [...edits].sort((left, right) => right.range.from - left.range.from)
  return ordered.length === 1 ? ordered[0]! : { kind: 'sequence', edits: ordered }
}

export function applyMutation(tr: Transaction, mutation: Mutation) {
  for (const edit of mutation.kind === 'sequence' ? mutation.edits : [mutation]) {
    if (edit.kind === 'delete') tr.delete(edit.range.from, edit.range.to)
    else tr.replace(edit.range.from, edit.range.to, edit.replacement)
  }
  return tr
}

type Line = NonNullable<ReturnType<typeof logicalLineAt>>
type Block = Line['block']
type Refusal = { kind: 'rejected'; feedback: string }
export type LineAction = { kind: 'y' | 'd' | 'c' } | { kind: 'p'; content: Slice }
export type LinePlan =
  | Refusal
  | {
      kind: 'ready'
      register: VimRegister
      contentRange: { from: number; to: number }
      mutation: Mutation | null
      caret: number
    }

const refuse = (feedback: string): Refusal => ({ kind: 'rejected', feedback })
const JOIN = 'Vim line range would join different kinds of block; no text was changed'
const LIST = 'Vim line range does not fit in this list; no text was changed'
export const CROSSES_CELL = 'Vim line range crosses a table cell; no text was changed'
const MISFIT = 'Vim register does not fit at this position; no text was changed'
const FIT = 'Vim line range does not fit here; no text was changed'
const LIST_ITEMS = ['listItem', 'taskItem']
const KIND_ATTRS = ['level', 'language']

function sameKind(left: ProseMirrorNode, right: ProseMirrorNode) {
  return (
    left.type === right.type && KIND_ATTRS.every((name) => left.attrs[name] === right.attrs[name])
  )
}

function joinable(state: EditorState, head: Block, tail: Block) {
  if (!sameKind(head.node, tail.node)) return false
  const $head = state.doc.resolve(head.from)
  const $tail = state.doc.resolve(tail.from)
  const shared = $head.sharedDepth(tail.from)
  if ($tail.depth === shared + 1)
    return $head.depth === shared + 1 || head.node.type.name === 'paragraph'
  if ($tail.depth !== $head.depth) return false
  for (let depth = shared + 1; depth < $tail.depth; depth++)
    if ($head.node(depth).type !== $tail.node(depth).type) return false
  return true
}

type Span = {
  first: Line
  last: Line
  head: Block
  tail: Block
  same: boolean
  headPartial: boolean
  tailPartial: boolean
}
type Planned = { edits: PrimitiveMutation[]; caret: number }
type Covered = { pos: number; node: ProseMirrorNode; parent: ProseMirrorNode; index: number }

const remove = (from: number, to: number): PrimitiveMutation => ({
  kind: 'delete',
  range: { from, to },
})
const replace = (from: number, to: number, slice: Slice): PrimitiveMutation => ({
  kind: 'replace',
  range: { from, to },
  replacement: slice,
})
const end = (item: Covered) => item.pos + item.node.nodeSize

function coverage(state: EditorState, { first, last }: Span, kept: Block | null) {
  const wholeItem = (node: ProseMirrorNode, pos: number) =>
    LIST_ITEMS.includes(node.type.name) &&
    !!node.firstChild?.isTextblock &&
    node.content.content.slice(1).every((child) => child.type.isInGroup('list')) &&
    last.to <= pos + node.firstChild.nodeSize &&
    inside(node.firstChild, pos + 1)
  const inside = (node: ProseMirrorNode, pos: number): boolean => {
    if (node.isTextblock)
      return pos + 1 !== kept?.from && pos + 1 >= first.from && pos + node.nodeSize - 1 <= last.to
    if (wholeItem(node, pos)) return true
    let textblocks = 0
    let all = true
    node.descendants((child, offset) => {
      if (!all || !(child.isTextblock || LIST_ITEMS.includes(child.type.name))) return all
      textblocks++
      all = inside(child, pos + 1 + offset)
      return false
    })
    return textblocks ? all : pos >= first.from && pos + node.nodeSize <= last.to
  }
  const $first = state.doc.resolve(first.block.from)
  let depth = Math.min($first.sharedDepth(last.block.from), $first.depth - 1)
  while (
    depth > 0 &&
    !TABLE_CELLS.includes($first.node(depth).type.name) &&
    inside($first.node(depth), $first.before(depth))
  )
    depth--
  const nodes: Covered[] = []
  const walk = (parent: ProseMirrorNode, start: number) => {
    parent.forEach((node, offset, index) => {
      const pos = start + offset
      if (pos >= last.to || pos + node.nodeSize <= first.from) return
      if (inside(node, pos)) nodes.push({ pos, node, parent, index })
      else if (!node.isTextblock) walk(node, pos + 1)
    })
  }
  walk($first.node(depth), $first.start(depth))
  return nodes
}

function removeCovered(nodes: Covered[], fill: Block): PrimitiveMutation[] | Refusal {
  const edits: PrimitiveMutation[] = []
  const groups = new Map<ProseMirrorNode, Covered[]>()
  for (const item of nodes) groups.set(item.parent, [...(groups.get(item.parent) ?? []), item])
  for (const [parent, group] of groups) {
    const from = group[0]!.pos
    const to = end(group.at(-1)!)
    const empty = Fragment.from(fill.node.type.create(fill.node.attrs, null, fill.node.marks))
    if (parent.canReplace(group[0]!.index, group.at(-1)!.index + 1)) edits.push(remove(from, to))
    else if (group.length === parent.childCount && parent.canReplace(0, group.length, empty))
      edits.push(replace(from, to, new Slice(empty, 0, 0)))
    else return refuse(LIST_ITEMS.includes(parent.type.name) ? LIST : FIT)
  }
  return edits
}

function finish(
  state: EditorState,
  span: Span,
  own: PrimitiveMutation[],
  kept: Block | null,
  caret: (nodes: Covered[]) => number,
): Planned | Refusal {
  const nodes = coverage(state, span, kept)
  let unhighlightedSubtree = false
  state.doc.descendants((node, pos) => {
    if (!LIST_ITEMS.includes(node.type.name) || !node.firstChild?.isTextblock) return
    const itemEnd = pos + node.nodeSize
    const textEnd = pos + 1 + node.firstChild.nodeSize
    if (
      span.first.block.from < pos &&
      span.last.block.from >= pos + 1 &&
      span.last.to <= textEnd &&
      node.childCount > 1 &&
      span.last.to < itemEnd
    )
      unhighlightedSubtree = true
  })
  if (unhighlightedSubtree) return refuse(LIST)
  const outside = nodes.filter(
    (node) => !own.some(({ range }) => range.from <= node.pos && end(node) <= range.to),
  )
  const removed = removeCovered(outside, span.head)
  if ('feedback' in removed) return removed
  return { edits: [...own, ...removed], caret: caret(nodes) }
}

function registerOf(state: EditorState, span: Span): VimRegister {
  const { first, last, same, headPartial, tailPartial } = span
  const code = first.block.node.type.name === 'codeBlock'
  if (same && (headPartial || tailPartial))
    return {
      content: state.doc.slice(first.from, last.to),
      schema: state.schema,
      linewise: true,
      linewiseTextblock: code ? 'codeBlock' : 'textLines',
    }
  const nodes = coverage(state, span, null)
  if (nodes.length === 1 && nodes[0]!.node.type.name === 'blockquote') {
    const paragraph = nodes[0]!.node.firstChild
    if (paragraph?.isTextblock) {
      return {
        content: new Slice(Fragment.from(paragraph), 0, 0),
        schema: state.schema,
        linewise: true,
        linewiseTextblock: 'textLines',
      }
    }
  }
  const from = headPartial ? first.from : nodes[0]!.pos
  const to = tailPartial ? last.to : end(nodes.at(-1)!)
  const content = state.doc.slice(from, to).content
  const kinds = new Set<string>()
  content.forEach((node) => kinds.add(node.type.name))
  const [only] = kinds
  return {
    content: new Slice(content, 0, 0),
    schema: state.schema,
    linewise: true,
    linewiseTextblock: same && code ? 'codeBlock' : undefined,
    linewiseContainer:
      kinds.size === 1 && (only === 'listItem' || only === 'taskItem') ? only : undefined,
  }
}

function cut(state: EditorState, span: Span, operator: 'd' | 'c'): Planned | Refusal {
  const { first, last, head, tail, same, headPartial, tailPartial } = span
  const joins = headPartial && tailPartial
  if (joins && !same && !joinable(state, head, tail)) return refuse(JOIN)
  if (operator === 'c') {
    const from = headPartial ? first.from : head.from
    const own =
      same || joins
        ? [remove(from, tailPartial ? last.to : tail.to)]
        : [remove(from, head.to), ...(tailPartial ? [remove(tail.from, last.to + 1)] : [])]
    return finish(state, span, own, headPartial ? null : head, () => from)
  }
  const own = joins
    ? [remove(first.from, last.to + 1)]
    : [
        ...(headPartial ? [remove(first.from - 1, head.to)] : []),
        ...(tailPartial ? [remove(tail.from, last.to + 1)] : []),
      ]
  return finish(state, span, own, null, (nodes) =>
    tailPartial
      ? last.to + 1
      : nodes.length
        ? Math.max(...nodes.map(end))
        : logicalLineAt(state, first.from - 1)!.from,
  )
}

function blocksIn(state: EditorState, span: Span, lines: Fragment) {
  const nodes = coverage(state, span, null)
  const spans = [
    { from: span.head.from - 1, to: span.tail.to + 1 },
    { from: nodes[0]!.pos, to: end(nodes.at(-1)!) },
  ]
  for (const { from, to } of spans) {
    const $from = state.doc.resolve(from)
    const $to = state.doc.resolve(to)
    if ($from.parent === $to.parent && $from.parent.canReplace($from.index(), $to.index(), lines))
      return replace(from, to, new Slice(lines, 0, 0))
  }
  return null
}

function put(state: EditorState, span: Span, content: Slice): Planned | Refusal {
  const { first, last, head, tail, same, headPartial, tailPartial } = span
  if (headPartial && tailPartial && !same && !joinable(state, head, tail)) return refuse(JOIN)
  let lines = content.content
  const landing = headPartial ? head : tailPartial ? tail : null
  if (landing && lines.childCount === 1 && lines.firstChild!.isTextblock) {
    if (!sameKind(lines.firstChild!, landing.node)) return refuse(JOIN)
    lines = lines.firstChild!.content
  }
  const inline = !lines.firstChild?.isBlock
  if (
    !inline &&
    ((headPartial && !sameKind(lines.firstChild!, head.node)) ||
      (tailPartial && !sameKind(lines.lastChild!, tail.node)) ||
      (headPartial &&
        tailPartial &&
        state.doc.resolve(head.from - 1).parent !== state.doc.resolve(tail.from - 1).parent))
  )
    return refuse(JOIN)
  if (!inline && !headPartial && !tailPartial) {
    const whole = blocksIn(state, span, lines)
    return whole ? { edits: [whole], caret: whole.range.from } : refuse(MISFIT)
  }
  const block = inline ? 0 : 1
  const from = headPartial ? first.from : (tailPartial ? tail.from : head.from) - block
  const to = tailPartial ? last.to : head.to + block
  const slice = new Slice(lines, headPartial ? block : 0, tailPartial ? block : 0)
  const kept = headPartial || tailPartial ? null : head
  return finish(state, span, [replace(from, to, slice)], kept, () => from)
}

export function planLineRange(
  state: EditorState,
  anchor: number,
  cursor: number,
  action: LineAction,
): LinePlan {
  const first = logicalLineAt(state, Math.min(anchor, cursor))
  const last = logicalLineAt(state, Math.max(anchor, cursor))
  if (!first || !last) return refuse(FIT)
  if (!sameCell(state, first.block.from, last.block.from)) return refuse(CROSSES_CELL)
  const span: Span = {
    first,
    last,
    head: first.block,
    tail: last.block,
    same: first.block.from === last.block.from,
    headPartial: first.from > first.block.from,
    tailPartial: last.to < last.block.to,
  }
  const register = registerOf(state, span)
  const contentRange = { from: first.from, to: last.to }
  if (action.kind === 'y')
    return { kind: 'ready', register, contentRange, mutation: null, caret: first.from }
  const planned =
    action.kind === 'p' ? put(state, span, action.content) : cut(state, span, action.kind)
  if ('feedback' in planned) return planned
  const mutation = mutationSequence(planned.edits)
  try {
    const tr = applyMutation(state.tr, mutation)
    tr.doc.check()
    const mapped = tr.mapping.map(planned.caret, action.kind === 'd' ? 1 : -1)
    const bounded = Math.max(0, Math.min(mapped, tr.doc.content.size))
    const caret =
      action.kind === 'd'
        ? normalCaret(EditorState.create({ doc: tr.doc }), bounded)
        : TextSelection.near(tr.doc.resolve(bounded), 1).head
    return { kind: 'ready', register, contentRange, mutation, caret }
  } catch {
    return refuse(action.kind === 'p' ? MISFIT : FIT)
  }
}
