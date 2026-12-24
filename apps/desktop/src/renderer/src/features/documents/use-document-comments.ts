import { useEffect, useRef, useState } from 'react'
import { useEditorActivity } from '@/hooks/use-editor-activity'
import { isResolved, type CommentAnchor } from '@holi/shared'
import { useAtomValue, useSetAtom } from 'jotai'
import type { Editor } from '@tiptap/react'
import { toast } from '@/lib/toast'

import {
  addThreadAtom,
  refreshThreadsAtom,
  replyThreadAtom,
  resolveThreadAtom,
  threadsLoadAtom,
} from '@/state/comments'

import {
  placeThreads,
  selectionAnchor,
  setCommentRanges,
  type PlacedRange,
} from './document-comments'
import { useRichTextSelector } from './rich-text/rich-text-state'

export function useDocumentComments({
  editor,
  path,
  docs,
  head,
  save,
}: {
  editor: Editor | null
  path: string
  docs: readonly { path: string }[]
  head: React.RefObject<string>
  save: () => Promise<void>
}) {
  const activity = useEditorActivity(editor)
  const threadsLoad = useAtomValue(threadsLoadAtom)(path)
  const refreshThreads = useSetAtom(refreshThreadsAtom)
  const addThread = useSetAtom(addThreadAtom)
  const replyThread = useSetAtom(replyThreadAtom)
  const resolveThread = useSetAtom(resolveThreadAtom)
  const [commentsOpen, setCommentsOpen] = useState(false)
  const [draft, setDraft] = useState<CommentAnchor | null>(null)
  const [activeThread, setActiveThread] = useState<string | null>(null)
  const [placed, setPlaced] = useState<ReadonlySet<string>>(new Set())
  const threads = threadsLoad.state === 'ready' ? threadsLoad.threads : null
  const commentable = threadsLoad.state !== 'unavailable'
  const hasSelection = useRichTextSelector(editor, (current) =>
    current ? !current.state.selection.empty : false,
  )

  useEffect(() => {
    void refreshThreads(path)
  }, [refreshThreads, path, docs])

  const placeRef = useRef(() => undefined as void)
  placeRef.current = () => {
    if (!editor || editor.isDestroyed || threads === null) return
    const ranges: PlacedRange[] = placeThreads(editor, head.current, threads)
    setPlaced(new Set(ranges.map((range) => range.id)))
    const open = new Set(threads.filter((t) => !isResolved(t)).map((t) => t.id))
    setCommentRanges(editor, {
      ranges: ranges.filter((range) => open.has(range.id)),
    })
  }
  useEffect(() => placeRef.current(), [editor, threads])
  useEffect(() => {
    if (editor) setCommentRanges(editor, { active: activeThread })
  }, [editor, activeThread])

  function showThread(id: string) {
    if (!activity.focused) return
    setActiveThread(id)
    const thread = threads?.find((t) => t.id === id)
    if (!editor || !thread) return
    const [range] = placeThreads(editor, head.current, [thread])
    if (!range) return
    const { node } = editor.view.domAtPos(range.from)
    const element = node instanceof Element ? node : node.parentElement
    element?.scrollIntoView({ block: 'center' })
  }

  async function commentOnSelection() {
    if (!activity.focused || !editor || !commentable) return
    const current = activity.capture()
    await save()
    if (!current() || editor.isDestroyed) return
    const anchor = selectionAnchor(editor, head.current)
    if (anchor === null) {
      toast.error('That passage can’t take a comment', {
        description: 'Select text in the note, outside images and raw HTML.',
      })
      return
    }
    setDraft(anchor)
    setActiveThread(null)
    setCommentsOpen(true)
  }

  async function commentWrite(what: string, run: () => Promise<unknown>) {
    try {
      await run()
    } catch (err) {
      toast.error(what, {
        description: err instanceof Error ? err.message : String(err),
      })
      throw err
    }
  }

  const pressThread = (id: string) => {
    if (!activity.displayed) return
    setCommentsOpen(true)
    setActiveThread(id)
  }

  return {
    threadsLoad,
    threads,
    commentable,
    commentsOpen,
    setCommentsOpen,
    draft,
    setDraft,
    activeThread,
    setActiveThread,
    placed,
    hasSelection,
    placeRef,
    pressThread,
    showThread,
    commentOnSelection,
    commentWrite,
    addThread,
    replyThread,
    resolveThread,
    refreshThreads,
  }
}
