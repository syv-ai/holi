import { EditorState, TextSelection } from '@tiptap/pm/state'
import { applyMutation, planLineRange, type Mutation } from './rich-text-vim-lines'
import {
  containerAt,
  graphemeBoundaries,
  logicalLineAt,
  logicalLines,
  normalCaret,
  safeRange,
  sameCell,
  STRUCTURAL_CONTAINERS,
  textBlocks,
} from './rich-text-vim-range'
import type { VimRegister } from './rich-text-vim-register'

type VimOperator = 'd' | 'c' | 'y'
type VimOperatorTarget =
  | {
      kind: 'motion'
      origin: number
      motion: 'w' | 'b' | 'e' | 'h' | 'l' | 'j' | 'k' | '0' | '^' | '$'
      count: number
    }
  | { kind: 'doubled'; origin: number; count: number }
  | { kind: 'visual'; anchor: number; cursor: number; linewise: boolean }

export type VimOperatorRequest = { operator: VimOperator; target: VimOperatorTarget }

export type VimOperatorPlan =
  | { kind: 'noop' }
  | { kind: 'rejected'; feedback: string }
  | {
      kind: 'ready'
      sourceDoc: EditorState['doc']
      operator: VimOperator
      contentRange: { from: number; to: number }
      register: VimRegister
      mutation: Mutation | null
      caret: { position: number; bias: -1 | 1; mode: 'normal' | 'insert' }
    }

const rejected = (scope: 'motion' | 'selection' = 'motion'): VimOperatorPlan => ({
  kind: 'rejected',
  feedback: `Vim ${scope} crosses a list or table; no text was changed`,
})
const countOf = (count: number) => Math.min(999, Math.max(1, count))
const wordPattern = /^[\p{L}\p{N}_][\p{L}\p{N}\p{M}_]*$/u

function words(state: EditorState) {
  const chars: { value: string; from: number; to: number }[] = []
  for (const block of textBlocks(state)) {
    const boundaries = graphemeBoundaries(state, block.from, block.to)
    for (let i = 0; i + 1 < boundaries.length; i++) {
      const from = boundaries[i]!
      const to = boundaries[i + 1]!
      chars.push({
        value: state.doc.textBetween(from, to, '\u0000', '\u0000') || '\u0000',
        from,
        to,
      })
    }
    chars.push({ value: ' ', from: block.to, to: block.to })
  }
  return chars
}
function wordDestination(state: EditorState, pos: number, motion: 'w' | 'b' | 'e') {
  const chars = words(state)
  const isWord = (index: number) => !!chars[index] && wordPattern.test(chars[index]!.value)
  const current = chars.findIndex((item) => item.from <= pos && pos < item.to)
  const firstAfter = chars.findIndex((item) => item.from >= pos)
  if (motion === 'w') {
    const start = current >= 0 ? current + 1 : firstAfter < 0 ? chars.length : firstAfter
    for (let i = start; i < chars.length; i++)
      if (isWord(i) && (i === 0 || !isWord(i - 1))) return chars[i]!.from
  } else if (motion === 'b') {
    for (let i = chars.length - 1; i >= 0; i--) {
      if (chars[i]!.from >= pos) continue
      if (isWord(i) && (i === 0 || !isWord(i - 1))) return chars[i]!.from
    }
    return chars.find((item) => item.from < pos)?.from ?? pos
  } else {
    const end = current >= 0 && isWord(current) && !isWord(current + 1)
    const start = current >= 0 ? current + Number(end) : firstAfter < 0 ? chars.length : firstAfter
    for (let i = start; i < chars.length; i++)
      if (isWord(i) && !isWord(i + 1)) return chars[i]!.from
  }
  return pos
}
function lineDestination(state: EditorState, pos: number, key: '0' | '^' | '$', count = 1) {
  const line = logicalLineAt(state, pos)
  if (!line) return pos
  const all = textBlocks(state).flatMap((block) => logicalLines(block))
  const container = containerAt(state, line.block.from, STRUCTURAL_CONTAINERS)
  const matching = all.filter((candidate) => {
    const other = containerAt(state, candidate.block.from, STRUCTURAL_CONTAINERS)
    return container ? container.pos === other?.pos && container.type === other.type : !other
  })
  const index = matching.findIndex((candidate) => candidate.from === line.from)
  const target =
    key === '$' ? (matching[Math.min(matching.length - 1, index + count - 1)] ?? line) : line
  const bounds = graphemeBoundaries(state, target.from, target.to)
  if (key === '0') return target.from
  if (key === '$') return bounds.length > 1 ? bounds.at(-2)! : target.from
  return (
    bounds.find((at) => state.doc.textBetween(at, bounds.find((next) => next > at) ?? at).trim()) ??
    target.to
  )
}
export function resolveVimMotion(
  state: EditorState,
  origin: number,
  motion: 'w' | 'b' | 'e' | 'h' | 'l' | 'j' | 'k' | '0' | '^' | '$',
  count: number,
) {
  let pos = origin
  if (motion === '$') return lineDestination(state, origin, '$', count)
  for (let i = 0; i < count; i++) {
    const line = logicalLineAt(state, pos)
    if (!line) break
    if (motion === 'w' || motion === 'b' || motion === 'e')
      pos = wordDestination(state, pos, motion)
    else if (motion === '0' || motion === '^') pos = lineDestination(state, pos, motion)
    else if (motion === 'h' || motion === 'l') {
      const bounds = graphemeBoundaries(state, line.from, line.to)
      pos =
        motion === 'h'
          ? ([...bounds].reverse().find((at) => at < pos) ?? pos)
          : (bounds.find((at) => at > pos && at < line.to) ?? pos)
    } else {
      const withinBlock =
        motion === 'j'
          ? line.to < line.block.to
            ? logicalLineAt(state, line.to + 1)
            : null
          : line.from > line.block.from
            ? logicalLineAt(state, line.from - 1)
            : null
      const all = textBlocks(state)
      const blockIndex = all.findIndex((block) => block.from === line.block.from)
      const target = all[blockIndex + (motion === 'j' ? 1 : -1)]
      const targetLine =
        withinBlock ??
        (target ? logicalLineAt(state, motion === 'j' ? target.from : target.to) : null)
      if (!targetLine) break
      const boundaries = graphemeBoundaries(state, targetLine.from, targetLine.to)
      const bounds = boundaries.length > 1 ? boundaries.slice(0, -1) : boundaries
      pos =
        bounds.find((at) => at >= targetLine.from + pos - line.from) ??
        bounds.at(-1) ??
        targetLine.from
    }
  }
  return pos
}
export function resolveVimVisualRange(
  state: EditorState,
  anchor: number,
  cursor: number,
  linewise: boolean,
) {
  if (!linewise) {
    const low = Math.min(anchor, cursor)
    const high = Math.max(anchor, cursor)
    const line = logicalLineAt(state, high)
    const end = line && graphemeBoundaries(state, line.from, line.to).find((at) => at > high)
    const to = end ?? high
    if (!safeRange(state, low, to)) return null
    return {
      from: low,
      to,
      anchor: cursor >= anchor ? anchor : to,
      head: cursor >= anchor ? to : low,
    }
  }
  const first = logicalLineAt(state, Math.min(anchor, cursor))
  const last = logicalLineAt(state, Math.max(anchor, cursor))
  if (!first || !last || !sameCell(state, first.block.from, last.block.from)) return null
  return {
    from: first.from,
    to: last.to,
    anchor: cursor >= anchor ? first.from : last.to,
    head: cursor >= anchor ? last.to : first.from,
  }
}

function registerFor(state: EditorState, from: number, to: number): VimRegister {
  return { content: state.doc.slice(from, to), schema: state.schema, linewise: false }
}

function result(
  state: EditorState,
  operator: VimOperator,
  contentRange: { from: number; to: number },
  register: VimRegister,
  mutation: Mutation | null,
  caretPosition: number,
): VimOperatorPlan {
  if (
    contentRange.from < 0 ||
    contentRange.to < contentRange.from ||
    contentRange.to > state.doc.content.size
  )
    return rejected()
  if (operator === 'd' && !mutation && contentRange.from === contentRange.to)
    return { kind: 'noop' }
  if (!safeRange(state, contentRange.from, contentRange.to)) return rejected()
  try {
    const tr = mutation ? applyMutation(state.tr, mutation) : state.tr
    tr.doc.check()
    const mapped = operator === 'c' ? caretPosition : tr.mapping.map(caretPosition, 1)
    const bounded = Math.max(0, Math.min(mapped, tr.doc.content.size))
    const position =
      operator === 'c'
        ? TextSelection.near(tr.doc.resolve(bounded), 1).head
        : normalCaret(EditorState.create({ doc: tr.doc }), bounded)
    return {
      kind: 'ready',
      sourceDoc: state.doc,
      operator,
      contentRange,
      register,
      mutation,
      caret: { position, bias: 1, mode: operator === 'c' ? 'insert' : 'normal' },
    }
  } catch {
    return rejected()
  }
}

function lineOperator(
  state: EditorState,
  operator: VimOperator,
  anchor: number,
  cursor: number,
  yankCaret?: number,
): VimOperatorPlan {
  const plan = planLineRange(state, anchor, cursor, { kind: operator })
  if (plan.kind === 'rejected') return plan
  return {
    kind: 'ready',
    sourceDoc: state.doc,
    operator,
    contentRange: plan.contentRange,
    register: plan.register,
    mutation: plan.mutation,
    caret: {
      position: operator === 'y' ? normalCaret(state, yankCaret ?? plan.caret) : plan.caret,
      bias: 1,
      mode: operator === 'c' ? 'insert' : 'normal',
    },
  }
}

export function planVimOperator(state: EditorState, request: VimOperatorRequest): VimOperatorPlan {
  const { operator, target } = request
  const removal = operator !== 'y'
  if (target.kind === 'doubled') {
    const line = logicalLineAt(state, target.origin)
    if (!line) return { kind: 'noop' }
    const all = textBlocks(state).flatMap((block) => logicalLines(block))
    const index = all.findIndex((candidate) => candidate.from === line.from)
    const last = all[Math.min(all.length - 1, index + countOf(target.count) - 1)]!
    return lineOperator(state, operator, line.from, last.from, target.origin)
  }
  if (target.kind === 'visual') {
    if (target.linewise) return lineOperator(state, operator, target.anchor, target.cursor)
    const range = resolveVimVisualRange(state, target.anchor, target.cursor, false)
    if (!range) return rejected('selection')
    return result(
      state,
      operator,
      { from: range.from, to: range.to },
      registerFor(state, range.from, range.to),
      removal && range.to > range.from
        ? { kind: 'delete', range: { from: range.from, to: range.to } }
        : null,
      range.from,
    )
  }
  const origin = target.origin
  const count = countOf(target.count)
  const line = logicalLineAt(state, origin)
  if (!line) return { kind: 'noop' }
  if (target.motion === 'j' || target.motion === 'k') {
    let cursor = origin
    for (let index = 0; index < count; index++) {
      const next = resolveVimMotion(state, cursor, target.motion, 1)
      if (next === cursor) {
        if (index > 0) return rejected()
        return { kind: 'noop' }
      }
      cursor = next
    }
    return lineOperator(state, operator, origin, cursor, origin)
  }
  let destination = resolveVimMotion(state, origin, target.motion, count)
  let from = Math.min(origin, destination)
  let to = Math.max(origin, destination)
  if (target.motion === 'l') {
    const bounds = graphemeBoundaries(state, line.from, line.to)
    const index = Math.max(
      0,
      bounds.findIndex((at) => at >= origin),
    )
    destination = bounds[Math.min(bounds.length - 1, index + count)] ?? destination
    from = Math.min(origin, destination)
    to = Math.max(origin, destination)
  }
  if (target.motion === 'w') {
    const chars = words(state)
    const wordSegments: { from: number; to: number }[] = []
    for (let i = 0; i < chars.length; i++) {
      if (!wordPattern.test(chars[i]!.value)) continue
      if (!wordPattern.test(chars[i - 1]?.value ?? ''))
        wordSegments.push({ from: chars[i]!.from, to: chars[i]!.to })
      else wordSegments.at(-1)!.to = chars[i]!.to
    }
    const index = wordSegments.findIndex((item) => item.from <= origin && origin < item.to)
    to =
      index >= 0
        ? (wordSegments[index + count]?.from ?? wordSegments.at(-1)?.to ?? line.to)
        : destination === origin
          ? line.to
          : to
  }
  if (operator === 'c' && target.motion === 'w') {
    const chars = words(state)
    const start = chars.findIndex((item) => item.from <= origin && origin < item.to)
    if (start >= 0 && wordPattern.test(chars[start]!.value)) {
      let i = start
      let countWords = 1
      while (i + 1 < chars.length && countWords < count) {
        i++
        if (wordPattern.test(chars[i]!.value) && !wordPattern.test(chars[i - 1]!.value))
          countWords++
      }
      while (i + 1 < chars.length && wordPattern.test(chars[i + 1]!.value)) i++
      to = chars[i]!.to
    }
  }
  if (target.motion === 'e' && destination === origin)
    to = graphemeBoundaries(state, line.from, line.to).find((at) => at > destination) ?? to
  if (target.motion === 'b' && destination === origin) from = Math.min(origin, to)
  const destinationLine = logicalLineAt(state, destination)
  if (target.motion === '$') {
    if (destinationLine) to = destinationLine.to
  }
  if (target.motion === 'e')
    to =
      graphemeBoundaries(
        state,
        destinationLine?.from ?? line.from,
        destinationLine?.to ?? line.to,
      ).find((at) => at > destination) ?? to
  if (!safeRange(state, from, to)) return rejected()
  return result(
    state,
    operator,
    { from, to },
    registerFor(state, from, to),
    removal && to > from ? { kind: 'delete', range: { from, to } } : null,
    operator === 'y' ? origin : from,
  )
}
