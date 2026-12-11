import type { BlockContext, LeafBlock, LeafBlockParser, MarkdownConfig } from '@lezer/markdown'

class EmptyTaskParser implements LeafBlockParser {
  nextLine(): boolean {
    return false
  }

  finish(cx: BlockContext, leaf: LeafBlock): boolean {
    cx.addLeafElement(
      leaf,
      cx.elt('Task', leaf.start, leaf.start + leaf.content.length, [
        cx.elt('TaskMarker', leaf.start, leaf.start + 2),
        ...cx.parser.parseInline(leaf.content.slice(2), leaf.start + 2),
      ]),
    )
    return true
  }
}

export const emptyTaskMarker: MarkdownConfig = {
  parseBlock: [
    {
      name: 'EmptyTask',
      leaf: (cx, leaf) =>
        /^\[\][ \t]/.test(leaf.content) && cx.parentType().name === 'ListItem'
          ? new EmptyTaskParser()
          : null,
      before: 'TaskList',
    },
  ],
}
