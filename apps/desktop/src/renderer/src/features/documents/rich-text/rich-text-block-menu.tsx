import { NodeSelection, Selection, TextSelection } from '@tiptap/pm/state'
import type { Editor } from '@tiptap/react'

import {
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
} from '@/components/ui/dropdown-menu'
import {
  blockCommand,
  blockTargetAtPos,
  blockTextRange,
  canMoveBlock,
  deleteBlock,
  duplicateBlock,
  moveBlockDown,
  moveBlockUp,
  type BlockTarget,
} from './rich-text-block-actions'
import { RICH_TEXT_BASIC_SLASH_ITEMS } from './rich-text-slash-menu'
import {
  addCodeCaption,
  addImageCaption,
  focusCodeCaption,
  removeCodeCaption,
} from './document-figure'
import { RICH_TEXT_TABLE_SLASH_ITEM } from './rich-text-table'
import { useShortcutLabel } from '@/composites/shortcut-keys'
import { useCopied } from '../use-copied'

const TURN_INTO_IDS = new Set([
  'text',
  'heading-1',
  'heading-2',
  'heading-3',
  'bullet-list',
  'numbered-list',
  'task-list',
  'quote',
  'code-block',
])

const TURN_INTO = RICH_TEXT_BASIC_SLASH_ITEMS.filter((item) => TURN_INTO_IDS.has(item.id))

const BLOCK_TITLES = new Map(
  [...RICH_TEXT_BASIC_SLASH_ITEMS, RICH_TEXT_TABLE_SLASH_ITEM].map((item) => [item.id, item.title]),
)
BLOCK_TITLES.set('documentFigure', 'Figure with caption')

const LIST_KINDS: Record<string, string> = {
  bulletList: 'bullet-list',
  orderedList: 'numbered-list',
  taskList: 'task-list',
}

const WRAPPERS = new Set(['blockquote', 'listItem', 'taskItem'])

function blockKind({ node, parent }: BlockTarget) {
  switch (node.type.name) {
    case 'paragraph':
      return 'text'
    case 'heading':
      return `heading-${String(node.attrs.level)}`
    case 'codeBlock':
      return 'code-block'
    case 'blockquote':
      return 'quote'
    case 'horizontalRule':
      return 'divider'
    case 'table':
      return 'table'
    default:
      return LIST_KINDS[parent.type.name] ?? node.type.name
  }
}

function unwrapBlock(editor: Editor) {
  for (let level = 0; level < 8; level++) {
    const item = ['taskItem', 'listItem'].find((name) => editor.isActive(name))
    const lifted = item
      ? editor.commands.liftListItem(item)
      : editor.isActive('blockquote') && editor.commands.lift('blockquote')
    if (!lifted) return
  }
}

export interface BlockMenuState {
  pos: number
  kind: string
  canUp: boolean
  canDown: boolean
  allowed: readonly string[]
  heading: boolean
}

export function blockMenuSelection(editor: Editor, target: BlockTarget) {
  const { doc } = editor.state
  if (target.node.type.name === 'documentFigure') return NodeSelection.create(doc, target.pos)
  const range = blockTextRange(target)
  if (range) return TextSelection.create(doc, range.from)
  if (target.node.isAtom) return NodeSelection.create(doc, target.pos)
  return Selection.findFrom(doc.resolve(target.pos + 1), 1, true)
}

export function readBlockMenu(editor: Editor, target: BlockTarget): BlockMenuState {
  const kind = blockKind(target)
  let allowed: string[] = []
  if (WRAPPERS.has(target.node.type.name)) {
    allowed = TURN_INTO.map((item) => item.id)
  } else if (TURN_INTO_IDS.has(kind)) {
    allowed = TURN_INTO.filter((item) => item.can(editor)).map((item) => item.id)
  }
  return {
    pos: target.pos,
    kind,
    canUp: canMoveBlock(target, -1),
    canDown: canMoveBlock(target, 1),
    allowed,
    heading: target.node.type.name === 'heading' && target.parent === editor.state.doc,
  }
}

function MenuShortcut({ keys }: { keys: readonly string[] }) {
  return <DropdownMenuShortcut>{useShortcutLabel(keys)}</DropdownMenuShortcut>
}

interface RichTextBlockMenuItemsProps {
  editor: Editor
  menu: BlockMenuState
  onDeleteTable: () => void
  headingLink?: (() => string | null) | null
}

export function RichTextBlockMenuItems({
  editor,
  menu,
  onDeleteTable,
  headingLink = null,
}: RichTextBlockMenuItemsProps) {
  const { copied, copy } = useCopied<'heading-link'>()

  function runOnBlock(action: Parameters<typeof blockCommand>[0]) {
    editor.chain().focus().command(blockCommand(action, menu.pos)).run()
  }

  function removeBlock() {
    if (menu.kind === 'table') onDeleteTable()
    else runOnBlock(deleteBlock)
  }

  function turnInto(id: string) {
    const item = TURN_INTO.find((option) => option.id === id)
    const target = blockTargetAtPos(editor.state.doc, menu.pos)
    const range = target ? blockTextRange(target) : null
    if (!item || !target || !range) return

    editor.chain().focus().setTextSelection(range).run()
    if (WRAPPERS.has(target.node.type.name)) unwrapBlock(editor)
    const { from } = editor.state.selection
    item.run(editor, { from, to: from })
    editor.commands.setTextSelection(editor.state.selection.from)
  }

  return (
    <>
      <DropdownMenuGroup>
        <DropdownMenuLabel>{BLOCK_TITLES.get(menu.kind) ?? 'Block'}</DropdownMenuLabel>
        {menu.kind === 'image' ? (
          <DropdownMenuItem onClick={() => addImageCaption(editor, menu.pos)}>
            Add caption
          </DropdownMenuItem>
        ) : null}
        {menu.kind === 'code-block' ? (
          <DropdownMenuItem onClick={() => addCodeCaption(editor, menu.pos)}>
            Add caption
          </DropdownMenuItem>
        ) : null}
        {menu.kind === 'documentFigure' ? (
          <>
            <DropdownMenuItem onClick={() => focusCodeCaption(editor, menu.pos)}>
              Edit caption
            </DropdownMenuItem>
            <DropdownMenuItem onClick={() => removeCodeCaption(editor, menu.pos)}>
              Remove caption
            </DropdownMenuItem>
          </>
        ) : null}
        {menu.allowed.length ? (
          <DropdownMenuSub>
            <DropdownMenuSubTrigger>Turn Into</DropdownMenuSubTrigger>
            <DropdownMenuSubContent>
              <DropdownMenuRadioGroup
                value={menu.kind}
                onValueChange={(value) => {
                  if (typeof value === 'string' && value !== menu.kind) {
                    turnInto(value)
                  }
                }}
              >
                {TURN_INTO.map((item) => (
                  <DropdownMenuRadioItem
                    key={item.id}
                    value={item.id}
                    disabled={item.id !== menu.kind && !menu.allowed.includes(item.id)}
                  >
                    {item.icon}
                    {item.title}
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
            </DropdownMenuSubContent>
          </DropdownMenuSub>
        ) : null}
        <DropdownMenuItem onClick={() => runOnBlock(duplicateBlock)}>
          Duplicate
          <MenuShortcut keys={['shift', 'alt', '↓']} />
        </DropdownMenuItem>
        <DropdownMenuItem disabled={!menu.canUp} onClick={() => runOnBlock(moveBlockUp)}>
          Move Up
          <MenuShortcut keys={['mod', 'shift', '↑']} />
        </DropdownMenuItem>
        <DropdownMenuItem disabled={!menu.canDown} onClick={() => runOnBlock(moveBlockDown)}>
          Move Down
          <MenuShortcut keys={['mod', 'shift', '↓']} />
        </DropdownMenuItem>
        {menu.heading && headingLink ? (
          <DropdownMenuItem
            onSelect={(event) => event.preventDefault()}
            onClick={() => void copy('heading-link', headingLink())}
          >
            {copied === 'heading-link' ? 'Copied' : 'Copy link to heading'}
          </DropdownMenuItem>
        ) : null}
      </DropdownMenuGroup>
      <DropdownMenuSeparator />
      <DropdownMenuItem variant="destructive" onClick={removeBlock}>
        Delete
      </DropdownMenuItem>
    </>
  )
}
