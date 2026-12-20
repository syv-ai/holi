import { TextSelection, type EditorState } from '@tiptap/pm/state'

export const TABLE_CELLS = ['tableCell', 'tableHeader']
export const STRUCTURAL_CONTAINERS = [...TABLE_CELLS, 'listItem', 'taskItem']

export function textBlocks(state: EditorState) {
  const result: { from: number; to: number; node: typeof state.doc }[] = []
  state.doc.descendants((node, pos) => {
    if (node.isTextblock) result.push({ from: pos + 1, to: pos + node.nodeSize - 1, node })
  })
  return result
}

export function graphemeParts(value: string): string[] {
  if (typeof Intl.Segmenter === 'function') {
    return [...new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(value)].map(
      ({ segment }) => segment,
    )
  }
  return Array.from(value)
}

export function graphemeBoundaries(state: EditorState, from: number, to: number) {
  const positions = new Set<number>([from, to])
  let runText = ''
  let runStart = 0
  let runEnd = 0
  const flushText = () => {
    if (!runText) return
    let offset = 0
    for (const part of graphemeParts(runText)) {
      offset += part.length
      positions.add(runStart + offset)
    }
    runText = ''
  }
  state.doc.nodesBetween(from, to, (node, pos) => {
    if (node.isText) {
      if (runText && pos !== runEnd) flushText()
      if (!runText) runStart = pos
      runText += node.text ?? ''
      runEnd = pos + node.nodeSize
    } else if (node.isInline && !node.isText) {
      flushText()
      positions.add(pos)
      positions.add(pos + node.nodeSize)
    }
  })
  flushText()
  return [...positions].filter((pos) => pos >= from && pos <= to).sort((a, b) => a - b)
}

export function logicalLines(block: ReturnType<typeof textBlocks>[number]) {
  const breaks: number[] = []
  block.node.descendants((node, offset) => {
    if (node.type.name === 'hardBreak') breaks.push(block.from + offset)
    if (node.isText) {
      for (let index = 0; index < (node.text ?? '').length; index++)
        if (node.text?.[index] === '\n') breaks.push(block.from + offset + index)
    }
  })
  const lines: { block: typeof block; from: number; to: number }[] = []
  let from = block.from
  for (const at of breaks) {
    lines.push({ block, from, to: at })
    from = at + 1
  }
  lines.push({ block, from, to: block.to })
  return lines
}

export function logicalLineSeparator(
  state: EditorState,
  block: ReturnType<typeof textBlocks>[number],
) {
  let hardBreak = cellAt(state, block.from) !== null
  if (!block.node.textContent.includes('\n'))
    block.node.descendants((node) => {
      if (node.type.name === 'hardBreak') hardBreak = true
      return !hardBreak
    })
  return block.node.type.name === 'codeBlock' || !hardBreak
    ? state.schema.text('\n')
    : (state.schema.nodes.hardBreak?.create() ?? null)
}

export function logicalLineAt(state: EditorState, pos: number) {
  const block = textBlocks(state).find(({ from, to }) => pos >= from && pos <= to)
  return block
    ? (logicalLines(block).find((line) => pos >= line.from && pos <= line.to) ?? null)
    : null
}

export function normalCaret(state: EditorState, position: number) {
  const bounded = Math.max(0, Math.min(position, state.doc.content.size))
  const head = TextSelection.near(state.doc.resolve(bounded), 1).head
  const line = logicalLineAt(state, head)
  if (!line) return head
  const boundaries = graphemeBoundaries(state, line.from, line.to)
  const target = boundaries.find((at) => at >= head) ?? line.to
  return target === line.to && boundaries.length > 1 ? boundaries.at(-2)! : target
}

export function containerAt(state: EditorState, pos: number, names = STRUCTURAL_CONTAINERS) {
  const $pos = state.doc.resolve(Math.max(0, Math.min(pos, state.doc.content.size)))
  for (let depth = $pos.depth; depth > 0; depth--) {
    const node = $pos.node(depth)
    if (!STRUCTURAL_CONTAINERS.includes(node.type.name)) continue
    return names.includes(node.type.name) ? { type: node.type.name, pos: $pos.before(depth) } : null
  }
  return null
}

export function safeRange(state: EditorState, from: number, to: number) {
  const touched = textBlocks(state).filter((block) => block.from <= to && block.to >= from)
  const origin = containerAt(state, from)
  return touched.every((block) => {
    const nested = containerAt(state, block.from)
    return origin?.pos === nested?.pos && origin?.type === nested?.type
  })
}

function cellAt(state: EditorState, pos: number) {
  const $pos = state.doc.resolve(pos)
  for (let depth = $pos.depth; depth > 0; depth--)
    if (TABLE_CELLS.includes($pos.node(depth).type.name)) return $pos.before(depth)
  return null
}

export function sameCell(state: EditorState, from: number, to: number) {
  return cellAt(state, from) === cellAt(state, to)
}
