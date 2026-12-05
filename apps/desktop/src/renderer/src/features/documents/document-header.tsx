/**
 * The document's band, after the rich-text block's page header: its
 * breadcrumb from the vault down to its name, who has written it (GitHub),
 * then one cluster of quiet controls: the save state, History, the comments
 * and properties toggles, undo and redo, and the document menu.
 */
import { type Ref, useEffect, useRef, useState } from 'react'
import { useAtomValue, useSetAtom } from 'jotai'
import type { Editor } from '@tiptap/react'
import {
  AlertTriangleIcon,
  BotIcon,
  CheckIcon,
  MessagesSquareIcon,
  PanelRightIcon,
} from 'lucide-react'

import { RichTextHistory } from '@/features/documents/rich-text/rich-text-controls'
import { useRichTextState } from '@/features/documents/rich-text/rich-text-state'
import { RichTextToolbarSeparator } from '@/features/documents/rich-text/rich-text-toolbar'
import { Alert, AlertAction, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Toggle } from '@/components/ui/toggle'
import { SaveStatus } from '@/composites/save-status'
import { IconButton } from '@/composites/icon-button'
import {
  documentSessionAvailableAtom,
  documentSessionCleanupAtom,
  retryDocumentSessionCleanupAtom,
  startDocumentSessionAtom,
} from '@/state/agents-slots'
import { ViewHeader, ViewHeaderTitle } from '@/composites/view-header'
import { FaceStack } from '@/composites/person-avatar'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'

import { FileHistoryButton } from '../history/file-history-button'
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

  const label = `Written by ${new Intl.ListFormat('en-US').format(
    data.map((person) => person.login ?? person.name),
  )}`
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <FaceStack
          people={data.map((person) => ({ ...person, key: person.login ?? person.name }))}
          max={MAX_FACES}
          role="group"
          tabIndex={0}
          aria-label={label}
          // Gives way below a 576px pane: the History dialog names them too.
          className="hidden @xl/view-header:flex"
        />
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
  const sessionAvailable = useAtomValue(documentSessionAvailableAtom)
  const cleanup = useAtomValue(documentSessionCleanupAtom)(path)
  const retryCleanup = useSetAtom(retryDocumentSessionCleanupAtom)
  const startSession = useSetAtom(startDocumentSessionAtom)
  const request = useRef<symbol | null>(null)
  const [sessionPending, setSessionPending] = useState(false)
  const [sessionError, setSessionError] = useState<{
    path: string
    message: string
    cleanupUnconfirmed: boolean
  } | null>(null)

  useEffect(() => {
    setSessionPending(false)
    setSessionError(null)
    return () => {
      // A late result belongs to the document and visibility it started with.
      request.current = null
    }
  }, [path, visible])

  const sessionBlocked =
    !sessionAvailable || locked || !visible || sessionPending || cleanup !== null
  const sessionExplanation = !sessionAvailable
    ? 'The default agent does not support document-focused sessions.'
    : cleanup !== null
      ? 'Session cleanup is unconfirmed. Resolve the existing session before starting another.'
      : locked
        ? 'An agent is already editing this document.'
        : sessionPending
          ? 'Starting the document session…'
          : 'Open an agent terminal beside this document.'

  async function onStartSession() {
    if (sessionBlocked || request.current !== null) return
    const token = Symbol()
    request.current = token
    setSessionPending(true)
    setSessionError(null)
    try {
      const result = await startSession({ path })
      if (request.current !== token || result.ok || result.cleanupUnconfirmed) return
      setSessionError({
        path,
        message: result.message,
        cleanupUnconfirmed: result.cleanupUnconfirmed === true,
      })
    } catch (error) {
      if (request.current === token) {
        setSessionError({
          path,
          message: error instanceof Error ? error.message : String(error),
          cleanupUnconfirmed: false,
        })
      }
    } finally {
      if (request.current === token) {
        request.current = null
        setSessionPending(false)
      }
    }
  }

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
          {visible && path.endsWith('.md') ? (
            <IconButton
              type="button"
              label={sessionPending ? 'Starting document session…' : 'Start document session'}
              body={sessionExplanation}
              aria-disabled={sessionBlocked}
              aria-busy={sessionPending}
              onClick={() => void onStartSession()}
            >
              <BotIcon aria-hidden="true" />
            </IconButton>
          ) : null}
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
      {visible && (cleanup !== null || sessionError?.path === path) ? (
        <div className="max-w-3xl px-4 pt-3">
          <Alert>
            <AlertTriangleIcon aria-hidden="true" />
            <AlertTitle className="min-w-0">Could not start document session</AlertTitle>
            <AlertDescription className="min-w-0 wrap-anywhere">
              {cleanup?.message ?? sessionError?.message}
              {cleanup !== null ? (
                <span>
                  Session cleanup is unconfirmed. Resolve the existing session before starting
                  another. {cleanup.sessionId ? `Session: ${cleanup.sessionId}` : null}
                </span>
              ) : null}
            </AlertDescription>
            {cleanup?.canRetry || cleanup?.pending ? (
              <AlertAction>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={cleanup.pending}
                  onClick={() => void retryCleanup({ path })}
                >
                  {cleanup.pending ? 'Stopping…' : 'Retry cleanup'}
                </Button>
              </AlertAction>
            ) : cleanup === null ? (
              <AlertAction>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={sessionBlocked}
                  onClick={() => void onStartSession()}
                >
                  Retry
                </Button>
              </AlertAction>
            ) : null}
          </Alert>
        </div>
      ) : null}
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
