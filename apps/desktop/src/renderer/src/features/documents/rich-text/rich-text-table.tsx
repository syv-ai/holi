import { editorActivity } from '@/hooks/use-editor-activity'
import { useCallback } from 'react'
import { TableKit } from '@tiptap/extension-table'
import { findParentNodeClosestToPos, type Editor } from '@tiptap/react'
import { BubbleMenu } from '@tiptap/react/menus'
import { cn } from '@/lib/cn'

import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { RichTextBubbleBar } from './rich-text-bubble-bar'
import { addTableCaption, focusCodeCaption, removeCodeCaption } from './document-figure'
import type { RichTextSlashItem } from './rich-text-slash-menu'
import { useRichTextSelector } from './rich-text-state'
import {
  RichTextButton,
  RichTextToggle,
  RichTextToolbarGroup,
  RichTextToolbarSeparator,
} from './rich-text-toolbar'
import {
  TableIcon,
  BetweenHorizontalEndIcon,
  BetweenVerticalEndIcon,
  PanelTopIcon,
  Trash2Icon,
  Rows3Icon,
  Columns3Icon,
} from 'lucide-react'

/** Tables with draggable column edges; the header row comes from insertTable. */
export const RichTextTable = TableKit.configure({
  table: { resizable: true, cellMinWidth: 96 },
})

/** Table chrome from the host's table tokens, in the two looks `tableStyle`
 * offers, switched by `data-table-style` on the editor root. Tiptap ships
 * no table CSS, and its wrapper drops HTMLAttributes while resizable, hence
 * descendant classes.
 *
 * Banded: no lines, the header row on `--muted` and the body rows in two
 * quieter fills of it, the block's corners rounded, so a table never reads
 * as a code block (one muted fill, monospaced). Lines: no fills, a muted
 * smaller header over a `--border` line, `--divider` lines between rows, no
 * vertical lines, and the first column on the text's edge. */
export const RICH_TEXT_TABLE_PROSE = cn(
  // The top gap holds the table bar, so it never covers the line above.
  '[&_.tiptap_.tableWrapper]:mt-10 [&_.tiptap_.tableWrapper]:mb-6 [&_.tiptap_.tableWrapper]:overflow-x-auto',
  '[&_.tiptap_table]:w-full [&_.tiptap_table]:table-fixed [&_.tiptap_table]:text-sm',
  '[&_.tiptap_:is(td,th)]:relative [&_.tiptap_:is(td,th)]:px-3 [&_.tiptap_:is(td,th)]:py-2 [&_.tiptap_:is(td,th)]:text-start [&_.tiptap_:is(td,th)]:align-top',
  '[&_.tiptap_th]:font-medium',
  // Banded. The header is the table's first row, so the first body row is even.
  '[&[data-table-style=banded]_.tiptap_table]:border-separate [&[data-table-style=banded]_.tiptap_table]:border-spacing-0',
  // Rounded by its corner cells rather than clipped, so the last column's
  // resize handle still shows.
  '[&[data-table-style=banded]_.tiptap_tr:first-child>:first-child]:rounded-ss-lg [&[data-table-style=banded]_.tiptap_tr:first-child>:last-child]:rounded-se-lg [&[data-table-style=banded]_.tiptap_tr:last-child>:first-child]:rounded-es-lg [&[data-table-style=banded]_.tiptap_tr:last-child>:last-child]:rounded-ee-lg',
  '[&[data-table-style=banded]_.tiptap_th]:bg-muted',
  '[&[data-table-style=banded]_.tiptap_tr:nth-child(even)>td]:bg-muted/50 [&[data-table-style=banded]_.tiptap_tr:nth-child(odd)>td]:bg-muted/25',
  // Lines.
  '[&[data-table-style=lines]_.tiptap_table]:border-collapse',
  '[&[data-table-style=lines]_.tiptap_th]:text-muted-foreground [&[data-table-style=lines]_.tiptap_th]:border-border [&[data-table-style=lines]_.tiptap_th]:border-b [&[data-table-style=lines]_.tiptap_th]:text-xs',
  '[&[data-table-style=lines]_.tiptap_td]:border-divider [&[data-table-style=lines]_.tiptap_td]:border-b',
  '[&[data-table-style=lines]_.tiptap_:is(td,th):first-child]:ps-0',
  // A selected cell under a clear brand fill, still a fill and no line,
  // strong enough to read on the banded rows.
  '[&_.tiptap_.selectedCell]:after:bg-primary/25 [&_.tiptap_.selectedCell]:after:pointer-events-none [&_.tiptap_.selectedCell]:after:absolute [&_.tiptap_.selectedCell]:after:inset-0',
  '[&_.tiptap_.column-resize-handle]:bg-primary [&_.tiptap_.column-resize-handle]:pointer-events-none [&_.tiptap_.column-resize-handle]:absolute [&_.tiptap_.column-resize-handle]:inset-y-0 [&_.tiptap_.column-resize-handle]:-end-px [&_.tiptap_.column-resize-handle]:z-10 [&_.tiptap_.column-resize-handle]:w-0.5',
  '[&_.tiptap.resize-cursor]:cursor-col-resize',
)

export const RICH_TEXT_TABLE_SLASH_ITEM: RichTextSlashItem = {
  id: 'table',
  group: 'Advanced',
  title: 'Table',
  hint: 'Rows and columns with a header',
  keywords: ['grid', 'rows', 'columns', 'spreadsheet'],
  icon: <TableIcon aria-hidden="true" />,
  // Cells accept blocks, so a table would nest inside a table.
  can: (editor) => !editor.isActive('table'),
  run: (editor, range) =>
    editor
      .chain()
      .focus()
      .deleteRange(range)
      .insertTable({ rows: 3, cols: 3, withHeaderRow: true })
      .run(),
}

interface TableSnapshot {
  headerRow: boolean
  canDeleteRow: boolean
  canDeleteColumn: boolean
  tablePosition?: number
  figurePosition?: number
  canAddCaption: boolean
}

const IDLE_TABLE: TableSnapshot = {
  headerRow: false,
  canDeleteRow: false,
  canDeleteColumn: false,
  canAddCaption: false,
}

function findTable(editor: Editor) {
  return findParentNodeClosestToPos(
    editor.state.selection.$from,
    (node) => node.type.name === 'table',
  )
}

// The engine reports the last row and column as deletable, then refuses.
function readTable(editor: Editor | null): TableSnapshot {
  const table = editor ? findTable(editor) : undefined
  const firstRow = table?.node.firstChild

  if (!editor || !table || !firstRow) return IDLE_TABLE

  let columns = 0
  firstRow.forEach((cell) => {
    columns += Number(cell.attrs.colspan ?? 1)
  })

  const figure = findParentNodeClosestToPos(
    editor.state.selection.$from,
    (node) => node.type.name === 'documentFigure',
  )
  const topLevelTable = table.depth === 1 || (table.depth === 2 && figure?.depth === 1)
  const figurePosition = topLevelTable && figure?.depth === 1 ? figure.pos : undefined

  return {
    headerRow: firstRow.firstChild?.type.name === 'tableHeader',
    canDeleteRow: table.node.childCount > 1,
    canDeleteColumn: columns > 1,
    tablePosition: table.pos,
    figurePosition,
    canAddCaption: topLevelTable && figurePosition === undefined,
  }
}

const TABLE_BUBBLE_KEY = 'richTextTableBubble'

const TABLE_BUBBLE_OPTIONS = { placement: 'top-start', offset: 4 } as const

function showInTable({ editor, element }: { editor: Editor; element: HTMLElement }) {
  return (
    editorActivity(editor).focused &&
    editor.isEditable &&
    editor.isActive('table') &&
    (editor.view.hasFocus() || element.contains(document.activeElement))
  )
}

interface RichTextTableBubbleProps {
  editor: Editor
  /** Deleting the whole table is the host's call: confirm it first. */
  onDeleteTable: () => void
}

/** Row, column and header controls above the table holding the caret. */
export function RichTextTableBubble({ editor, onDeleteTable }: RichTextTableBubbleProps) {
  const table = useRichTextSelector(editor, readTable)

  // Anchors to the whole table, so the bar holds still while the caret moves.
  const getTableRect = useCallback(() => {
    if (editor.isDestroyed || !editorActivity(editor).focused) return null
    const found = findTable(editor)
    const dom = found ? editor.view.nodeDOM(found.pos) : null

    if (!(dom instanceof HTMLElement)) return null

    return {
      getBoundingClientRect: () => dom.getBoundingClientRect(),
      getClientRects: () => [dom.getBoundingClientRect()],
      contextElement: dom,
    }
  }, [editor])

  return (
    <BubbleMenu
      editor={editor}
      pluginKey={TABLE_BUBBLE_KEY}
      shouldShow={showInTable}
      getReferencedVirtualElement={getTableRect}
      options={TABLE_BUBBLE_OPTIONS}
      className="z-50"
    >
      <RichTextBubbleBar editor={editor} pluginKey={TABLE_BUBBLE_KEY} label="Table">
        <RichTextToolbarGroup label="Insert">
          <RichTextButton
            label="Add row below"
            onClick={() => editor.chain().focus().addRowAfter().run()}
          >
            <BetweenHorizontalEndIcon aria-hidden="true" />
          </RichTextButton>
          <RichTextButton
            label="Add column right"
            onClick={() => editor.chain().focus().addColumnAfter().run()}
          >
            <BetweenVerticalEndIcon aria-hidden="true" />
          </RichTextButton>
        </RichTextToolbarGroup>
        <RichTextToolbarSeparator />
        <RichTextToggle
          label="Header row"
          pressed={table.headerRow}
          onToggle={() => editor.chain().focus().toggleHeaderRow().run()}
        >
          <PanelTopIcon aria-hidden="true" />
        </RichTextToggle>
        <RichTextToolbarSeparator />
        {table.figurePosition !== undefined ? (
          <>
            <RichTextButton
              label="Edit caption"
              onClick={() => {
                const current = readTable(editor)
                if (current.figurePosition !== undefined) {
                  focusCodeCaption(editor, current.figurePosition)
                }
              }}
            >
              <TableIcon aria-hidden="true" />
            </RichTextButton>
            <RichTextButton
              label="Remove caption"
              onClick={() => {
                const current = readTable(editor)
                if (current.figurePosition !== undefined) {
                  removeCodeCaption(editor, current.figurePosition)
                }
              }}
            >
              <TableIcon aria-hidden="true" />
            </RichTextButton>
          </>
        ) : table.canAddCaption ? (
          <RichTextButton
            label="Add caption"
            onClick={() => {
              const current = readTable(editor)
              if (current.canAddCaption && current.tablePosition !== undefined) {
                addTableCaption(editor, current.tablePosition)
              }
            }}
          >
            <TableIcon aria-hidden="true" />
          </RichTextButton>
        ) : null}
        <RichTextToolbarSeparator />
        <DropdownMenu>
          <Tooltip>
            {/* The span carries the tooltip, so the trigger keeps its own props. */}
            <TooltipTrigger asChild>
              <span className="flex shrink-0">
                <DropdownMenuTrigger asChild>
                  <Button
                    variant="ghost-destructive"
                    size="icon-sm"
                    aria-label="Delete"
                    data-toolbar-item=""
                  >
                    <Trash2Icon aria-hidden="true" />
                  </Button>
                </DropdownMenuTrigger>
              </span>
            </TooltipTrigger>
            <TooltipContent>Delete</TooltipContent>
          </Tooltip>
          <DropdownMenuContent
            align="start"
            className="w-auto"
            onCloseAutoFocus={(event) => {
              event.preventDefault()
              editor.view.focus()
            }}
          >
            <DropdownMenuGroup>
              <DropdownMenuLabel>Delete</DropdownMenuLabel>
              <DropdownMenuItem
                disabled={!table.canDeleteRow}
                onClick={() => editor.chain().focus().deleteRow().run()}
              >
                <Rows3Icon aria-hidden="true" />
                Delete Row
              </DropdownMenuItem>
              <DropdownMenuItem
                disabled={!table.canDeleteColumn}
                onClick={() => editor.chain().focus().deleteColumn().run()}
              >
                <Columns3Icon aria-hidden="true" />
                Delete Column
              </DropdownMenuItem>
            </DropdownMenuGroup>
            <DropdownMenuSeparator />
            <DropdownMenuItem variant="destructive" onClick={onDeleteTable}>
              <Trash2Icon aria-hidden="true" />
              Delete Table
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </RichTextBubbleBar>
    </BubbleMenu>
  )
}
