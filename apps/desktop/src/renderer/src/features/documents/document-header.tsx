/**
 * The document's band, after the rich-text block's page header: its
 * breadcrumb from the vault down to its name, who has written it (GitHub),
 * then one cluster of quiet controls: the save state, History, the comments
 * and properties toggles, undo and redo, and the document menu.
 */
import { type Ref } from 'react'
import type { Editor } from '@tiptap/react'
import { AlertTriangleIcon, CheckIcon, MessagesSquareIcon, PanelRightIcon } from 'lucide-react'

import { RichTextHistory } from '@/features/documents/rich-text/rich-text-controls'
import { useRichTextState } from '@/features/documents/rich-text/rich-text-state'
import { RichTextToolbarSeparator } from '@/features/documents/rich-text/rich-text-toolbar'
import { Alert, AlertAction, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Toggle } from '@/components/ui/toggle'
import { SaveStatus } from '@/composites/save-status'
import { ViewHeader, ViewHeaderTitle } from '@/composites/view-header'
import {
  Avatar,
  AvatarFallback,
  AvatarGroup,
  AvatarGroupCount,
  AvatarImage,
} from '@/components/ui/avatar'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'

import { FileHistoryButton } from '../history/file-history-button'
import { initials } from '../history/commit-format'
import { useFileAuthors } from '../history/use-file-history'

import { DocumentActions, type DocumentActionsProps } from './document-actions'

export type SaveState = 'saved' | 'saving' | 'error'

const SAVE_LABEL: Record<SaveState, string> = {
  saved: 'Saved',
  saving: 'Saving…',
  error: 'Not saved',
}

/** Faces shown before the rest fold into "+N". */
const MAX_FACES = 4
const VIM_MODE_LABELS: Record<string, string> = {
  normal: 'normal',
  insert: 'insert',
  visual: 'Visual',
  'visual-line': 'Visual Line',
}

/** Who has written the file: GitHub accounts where commits link to one. */
function Contributors({ path }: { path: string }) {
  const data = useFileAuthors(path)
  if (data.length === 0) return null

  const shown = data.slice(0, MAX_FACES)
  const label = `Written by ${new Intl.ListFormat('en-US').format(
    data.map((person) => person.login ?? person.name),
  )}`
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <AvatarGroup
          role="group"
          tabIndex={0}
          aria-label={label}
          // Gives way below a 576px pane: the History dialog names them too.
          className="hidden @xl/view-header:flex"
        >
          {shown.map((person) => (
            <Avatar key={person.login ?? person.name} size="sm">
              {person.avatarUrl ? <AvatarImage src={person.avatarUrl} alt={person.name} /> : null}
              <AvatarFallback>{initials(person.name)}</AvatarFallback>
            </Avatar>
          ))}
          {data.length > MAX_FACES ? (
            <AvatarGroupCount>+{data.length - MAX_FACES}</AvatarGroupCount>
          ) : null}
        </AvatarGroup>
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  )
}

interface DocumentHeaderProps extends Omit<DocumentActionsProps, 'editor'> {
  ref?: Ref<HTMLElement>
  editor: Editor | null
  path: string
  title: string
  saveState: SaveState
  vimMode?: 'normal' | 'insert' | 'visual' | 'visual-line' | ''
  taskDone?: { pending: boolean; error: string | null; onDone: () => void }
  /** An agent run is editing the document. */
  locked: boolean
  /** The comments panel's toggle, with the open threads' count; null for a
   *  file that takes no comments. */
  comments?: {
    count: number
    open: boolean
    onOpenChange: (open: boolean) => void
  } | null
  /** Whether a document's properties sit in a sidebar (`propertiesLayout`);
   *  null for a document that has none. */
  properties?: {
    disabled: boolean
    sidebar: boolean
    onSidebarChange: (sidebar: boolean) => void
  } | null
  visible?: boolean
  compact?: boolean
}

export function DocumentHeader({
  ref,
  editor,
  path,
  title,
  saveState,
  vimMode = '',
  taskDone,
  locked,
  comments = null,
  properties = null,
  compact = false,
  visible = true,
  ...actions
}: DocumentHeaderProps) {
  const state = useRichTextState(editor)
  const commentsLabel =
    comments && comments.count > 0 ? `Comments, ${comments.count} open` : 'Comments'

  // One row at every width (`ViewHeader`): as the pane narrows the
  // breadcrumb's folders go first, then the faces and undo and redo (⌘Z
  // still works); the title truncates and the menu always stays.
  return (
    <>
      <ViewHeader ref={ref}>
        <ViewHeaderTitle
          path={path}
          title={title}
          badge={
            <>
              {locked ? (
                <Badge variant="secondary" className="shrink-0 font-normal">
                  Locked
                </Badge>
              ) : null}
              {vimMode ? (
                <Badge variant="secondary" className="shrink-0">
                  Vim {VIM_MODE_LABELS[vimMode] ?? vimMode}
                </Badge>
              ) : null}
            </>
          }
        />

        <Contributors path={path} />
        <div className="flex shrink-0 items-center gap-1">
          <SaveStatus kind={saveState} label={SAVE_LABEL[saveState]} name={title} />
          <FileHistoryButton path={path} visible={visible} />
          {comments ? (
            <Tooltip>
              <TooltipTrigger asChild>
                <Toggle
                  size="sm"
                  pressed={comments.open}
                  onPressedChange={comments.onOpenChange}
                  aria-label={commentsLabel}
                  className="shrink-0"
                >
                  <MessagesSquareIcon aria-hidden="true" />
                  {comments.count > 0 ? (
                    <span className="tabular-nums">{comments.count}</span>
                  ) : null}
                </Toggle>
              </TooltipTrigger>
              <TooltipContent>{commentsLabel}</TooltipContent>
            </Tooltip>
          ) : null}
          {properties ? (
            <Tooltip>
              <TooltipTrigger asChild>
                <Toggle
                  size="sm"
                  pressed={properties.sidebar}
                  disabled={properties.disabled}
                  onPressedChange={properties.onSidebarChange}
                  aria-label="Properties in a sidebar"
                  className="shrink-0"
                >
                  <PanelRightIcon aria-hidden="true" />
                </Toggle>
              </TooltipTrigger>
              <TooltipContent>Properties in a sidebar</TooltipContent>
            </Tooltip>
          ) : null}
          <div className="hidden items-center gap-1 @md/view-header:flex">
            <RichTextHistory editor={editor} state={state} />
            <RichTextToolbarSeparator />
          </div>
          <DocumentActions editor={editor} path={path} compact={compact} {...actions} />
          {taskDone ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={taskDone.pending || locked || !editor?.isEditable}
              onClick={taskDone.onDone}
            >
              <CheckIcon aria-hidden="true" />
              {taskDone.pending ? 'Saving…' : 'Done'}
            </Button>
          ) : null}
        </div>
      </ViewHeader>
      {taskDone?.error ? (
        <div className="max-w-3xl px-4 pt-3">
          <Alert>
            <AlertTriangleIcon aria-hidden="true" />
            <AlertTitle className="min-w-0">Could not finish editing</AlertTitle>
            <AlertDescription className="min-w-0 wrap-anywhere">{taskDone.error}</AlertDescription>
            <AlertAction>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={taskDone.pending || locked || !editor?.isEditable}
                onClick={taskDone.onDone}
              >
                Retry
              </Button>
            </AlertAction>
          </Alert>
        </div>
      ) : null}
    </>
  )
}
