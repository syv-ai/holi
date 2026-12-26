import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { toast } from '@/lib/toast'
import {
  differsBeyondTidy,
  merge3WithMarkers,
  readMergeConflicts,
  fileRefreshToken,
  headYaml,
  holiWebLink,
  isHoliLinkable,
  isSecretPath,
  isResolved,
  parseTaskFile,
  SCRATCHPAD_PATH,
  TASKS_CLAIM,
  type VaultSnapshot,
  withHeadYaml,
} from '@holi/shared'
import { useAtomValue, useSetAtom, useStore } from 'jotai'
import { findNext, findPrev } from 'prosemirror-search'
import { EditorContent, Extension, useEditor } from '@tiptap/react'
import { Plugin } from '@tiptap/pm/state'

import { DeleteTableDialog } from '@/features/documents/rich-text/delete-table-dialog'
import { RichTextBlockActions } from '@/features/documents/rich-text/rich-text-block-actions'
import { RichTextBlockGutter } from '@/features/documents/rich-text/rich-text-block-gutter'
import { setRichTextBubble } from '@/features/documents/rich-text/rich-text-bubble-bar'
import { RICH_TEXT_PROSE } from '@/features/documents/rich-text/rich-text-content'
import { RichTextLinkBubble } from '@/features/documents/rich-text/rich-text-link'
import {
  RICH_TEXT_BASIC_SLASH_ITEMS,
  RichTextSlashCommand,
  type SlashAgentLabelSource,
  type RichTextSlashItem,
} from '@/features/documents/rich-text/rich-text-slash-menu'
import { useRichTextSelector } from '@/features/documents/rich-text/rich-text-state'
import {
  RICH_TEXT_TABLE_PROSE,
  RICH_TEXT_TABLE_SLASH_ITEM,
  RichTextTable,
  RichTextTableBubble,
} from '@/features/documents/rich-text/rich-text-table'
import { Button } from '@/components/ui/button'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { ConfirmDialog } from '@/composites/confirm-dialog'
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { useVimField } from '@/hooks/use-vim-field'
import { useShortcutHandlers } from '@/hooks/use-shortcuts'
import { useDisplayedRevision } from '@/hooks/use-displayed-revision'
import { VimFieldMode } from '@/composites/vim-field-mode'
import { registerBuffer } from '@/lib/buffer-registry'
import { cn } from '@/lib/cn'
import { TaskProperties, useHasTaskProperties } from '@/features/planning/task-properties'
import { useSettingsWrite } from '@/features/settings/use-vault-settings'
import { trpc } from '@/lib/trpc'
import { sawText } from '@/state/doc-changes'
import { pendingHeadingAtom } from '@/state/open-document'
import { canStartConversationAtom, startConversationAtom } from '@/state/agents-slots'
import {
  documentRunsAtom,
  agentCapability,
  documentUpgradesAtom,
  isRunLive,
  useAgentLabel,
} from '@/state/document-runs'
import { agentProviderSettingAtom } from '@/state/settings'
import { claimsAtom } from '@/state/plugins'
import { activeVaultSettingsAtom, useAppSetting } from '@/state/settings'
import { shellWorkspaceAtom } from '@/state/shell-tabs'
import { closeTab, entryOf, focusedView, type ShellWorkspace } from '@/state/shell-workspace'
import { tabKey, tabPath } from '@/state/tab-descriptor'
import { activeRemoteAtom, moveNotesAtom, snapshotAtom } from '@/state/vaults'

import { AgentPrompt, AgentStatus } from './agent-prompt'
import { askAiSlashItem } from './ask-ai-slash'
import { applyReload } from './apply-reload'
import { useDocumentAgent } from './document-agent'
import { locksDocument } from '@/state/document-runs'
import { parentOf } from '@/lib/tree-paths'
import { CommentsPanel } from './comments-panel'
import { DocumentComments } from './document-comments'
import { createDocumentExtensions } from './document-extensions'
import { headingAtCaret } from './document-headings'
import { DocumentFindBar } from './document-find-bar'
import { resolveLink, resolveMarkdownHref } from './resolve-link'
import { mdxUpgradeMove } from './upgrade-mdx'
import { DocumentSkeleton } from './document-skeleton'
import { useDocumentAgentPrompt } from './use-document-agent-prompt'
import { useDocumentComments } from './use-document-comments'
import { useDocumentFind } from './use-document-find'
import { useDocumentPosition } from './use-document-position'
import { useSelectionReport } from './use-selection-report'
import { DocumentFormatBubble } from './document-format-bubble'
import { DocumentFrontmatter } from './document-frontmatter'
import { DocumentHeader, type SaveState } from './document-header'
import { configureRichTextVim, RichTextVim, type RichTextVimMode } from './rich-text-vim'
import { vimCodeEditingAtom } from '@/state/preferences'
import { documentTitle, joinDocument, splitDocument } from './markdown'
import { ErrorState } from '@/composites/empty-state'
import {
  bindEditorActivity,
  EditorActivityContext,
  useDocumentActivity,
  useEditorActivity,
} from '@/hooks/use-editor-activity'

function BatchInstructionInput({
  id,
  index,
  value,
  disabled,
  onChange,
}: {
  id: string
  index: number
  value: string
  disabled: boolean
  onChange: (value: string) => void
}) {
  const vim = useVimField(`rewrite-batch-${id}`, value)
  return (
    <div className="min-w-0 flex-1 basis-full sm:max-w-56 sm:basis-auto">
      <Input
        aria-label={`Request for target ${index + 1}`}
        value={value}
        placeholder="Change this passage…"
        onChange={(event) => onChange(event.target.value)}
        disabled={disabled}
        className="w-full"
        {...vim.vimFieldProps}
      />
      <VimFieldMode mode={vim.vimFieldMode} />
    </div>
  )
}

function isTaskPath(path: string): boolean {
  return /(?:^|\/)task\.[^/]+\.md$/.test(path)
}

const SAVE_DELAY_MS = 600

const DROP_LINE =
  '[&_.prosemirror-dropcursor-block]:text-primary [&_.prosemirror-dropcursor-block]:h-0.5! [&_.prosemirror-dropcursor-block]:rounded-full'

const SIDEBAR_FITS = {
  alone: { sidebar: 'hidden @4xl/document:flex', inline: '@4xl/document:hidden' },
  besideComments: { sidebar: 'hidden @7xl/document:flex', inline: '@7xl/document:hidden' },
} as const

type Load =
  | { kind: 'loading'; identity: string }
  | { kind: 'ready'; identity: string; head: string; body: string; text: string }
  | { kind: 'error'; identity: string; message: string }

export function DocumentView({
  path,
  onOpen,
  onMoved,
  visible = true,
  focused = visible,
}: {
  path: string
  onOpen: (path: string) => void
  onMoved?: (from: string, to: string) => void
  visible?: boolean
  focused?: boolean
}) {
  const activity = useDocumentActivity(visible, visible && focused)
  const remote = useAtomValue(activeRemoteAtom)
  const snapshot = useAtomValue(snapshotAtom)
  const docs = snapshot.docs
  const mdxFiles = snapshot.files.filter((file) => file.path.toLowerCase().endsWith('.mdx'))
  const docMeta = docs.find((doc) => doc.path === path)
  const localMarkdownMeta =
    path !== SCRATCHPAD_PATH &&
    path.endsWith('.md') &&
    /\.local\./.test(path) &&
    !isSecretPath(path)
      ? snapshot.files.find((file) => file.path === path)
      : undefined
  const scratchMeta =
    path === SCRATCHPAD_PATH
      ? snapshot.files.find((file) => file.path === SCRATCHPAD_PATH)
      : undefined
  const mtime =
    docMeta?.updatedAt ??
    localMarkdownMeta?.updatedAt ??
    scratchMeta?.updatedAt ??
    JSON.stringify(snapshot.claimed[TASKS_CLAIM]?.items.find((item) => item.path === path) ?? null)
  const refreshMeta = docMeta ?? localMarkdownMeta ?? scratchMeta
  const refreshToken = fileRefreshToken(refreshMeta) ?? mtime
  const identity = `${remote ?? ''}:${path}`
  const [load, setLoad] = useState<Load>({ kind: 'loading', identity })
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    if (remote === null) return
    let live = true
    setLoad({ kind: 'loading', identity })
    trpc.notes.read
      .query({ remote, path })
      .then((text) => {
        if (!live) return
        const { head, body } = splitDocument(text)
        setLoad({ kind: 'ready', identity, head, body, text })
      })
      .catch((err: unknown) => {
        if (live)
          setLoad({
            kind: 'error',
            identity,
            message: err instanceof Error ? err.message : String(err),
          })
      })
    return () => {
      live = false
    }
  }, [remote, path, attempt, identity])

  if (load.identity !== identity || load.kind === 'loading') return <DocumentSkeleton />
  if (load.kind === 'error' || remote === null)
    return (
      <ErrorState
        title={`Couldn’t open ${documentTitle(path)}`}
        message={load.kind === 'error' ? load.message : 'No vault is open.'}
        onRetry={() => setAttempt((n) => n + 1)}
      />
    )

  return (
    <EditorActivityContext value={activity}>
      <DocumentEditor
        key={`${remote}:${path}`}
        path={path}
        remote={remote}
        initial={load}
        mtime={mtime}
        refreshToken={refreshToken}
        docs={docs}
        mdxFiles={mdxFiles}
        snapshot={snapshot}
        onOpen={onOpen}
        onMoved={onMoved}
        visible={visible}
        focused={visible && focused}
      />
    </EditorActivityContext>
  )
}

function DocumentEditor({
  path,
  remote,
  initial,
  mtime,
  refreshToken,
  docs,
  mdxFiles,
  snapshot,
  onOpen,
  onMoved,
  visible,
  focused,
}: {
  path: string
  remote: string
  initial: { head: string; body: string; text: string }
  mtime: string | undefined
  refreshToken: string | undefined
  docs: readonly { path: string }[]
  mdxFiles: readonly { path: string }[]
  snapshot: VaultSnapshot
  onOpen: (path: string) => void
  onMoved?: (from: string, to: string) => void
  visible: boolean
  focused: boolean
}) {
  const activity = useEditorActivity()
  useShortcutHandlers({ 'document.reload': focused ? () => void requestReload() : undefined })
  const [displayVersion, setDisplayVersion] = useState(0)
  const agent = useDocumentAgent(path, focused)
  const agentLabel = useAgentLabel(useAtomValue(agentProviderSettingAtom)) ?? 'AI'
  const agentLabelRef = useRef(agentLabel)
  agentLabelRef.current = agentLabel
  const labelListeners = useRef(new Set<() => void>())
  const labelSource = useMemo<SlashAgentLabelSource>(
    () => ({
      get: () => agentLabelRef.current,
      subscribe: (listener) => {
        labelListeners.current.add(listener)
        return () => labelListeners.current.delete(listener)
      },
    }),
    [],
  )
  useEffect(() => {
    for (const listener of labelListeners.current) listener()
  }, [agentLabel])
  const store = useStore()
  const locked = locksDocument(agent.run)
  const upgrades = useAtomValue(documentUpgradesAtom)
  const upgradePending = upgrades.has(path)
  const [saveState, setSaveState] = useState<SaveState>('saved')
  const [saveFailure, setSaveFailure] = useState<{
    operation: 'read' | 'write'
    message: string
  } | null>(null)
  const [discardIntent, setDiscardIntent] = useState<{
    remote: string
    workspace: ShellWorkspace
  } | null>(null)
  const discardRequested = useRef(false)
  const discardCommitted = useRef(false)
  const discardFreeze = useRef(false)
  const [donePending, setDonePending] = useState(false)
  const upgradeInFlight = useRef(false)
  const [doneError, setDoneError] = useState<string | null>(null)
  const doneInFlight = useRef(false)
  const [linkOpen, setLinkOpen] = useState(false)
  const [deleteTableOpen, setDeleteTableOpen] = useState(false)
  const [fullWidth, setFullWidth] = useState(false)
  const [smallText, setSmallText] = useState(false)
  const vimEnabled = useAtomValue(vimCodeEditingAtom)
  const [vimMode, setVimMode] = useState<RichTextVimMode>('')
  const vimModeCallback = useRef<(mode: RichTextVimMode) => void>(() => {})
  vimModeCallback.current = (mode) => setVimMode(mode)
  const findOpenRef = useRef(false)
  const openFindRef = useRef<() => void>(() => {})
  const navigateFindRef = useRef<(reverse: boolean) => void>(() => {})
  const closeFindRef = useRef<() => void>(() => {})
  const tableStyle = useAppSetting('tableStyle')
  const propertiesLayout = useAppSetting('propertiesLayout')
  const hasProperties = useHasTaskProperties(path)
  const settingsRead = useAtomValue(activeVaultSettingsAtom) !== null
  const writeSetting = useSettingsWrite()
  const [promptBox] = useState(() => {
    const box = document.createElement('div')
    box.contentEditable = 'false'
    box.className = 'my-1'
    return box
  })
  useEffect(() => {
    promptBox.hidden = !focused
  }, [promptBox, focused])
  const pageRef = useRef<HTMLDivElement>(null)
  const scrollerRef = useRef<HTMLDivElement>(null)
  const viewRef = useRef<HTMLDivElement>(null)
  const [compactView, setCompactView] = useState(false)
  useEffect(() => {
    const view = viewRef.current
    if (!view) return
    const measure = () => setCompactView(view.getBoundingClientRect().width < 640)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(view)
    return () => observer.disconnect()
  }, [])
  const head = useRef(initial.head)
  const [headText, setHeadText] = useState(initial.head)
  function setHead(next: string) {
    head.current = next
    setHeadText(next)
  }
  const lastText = useRef(initial.text)
  const saveTimer = useRef<number | undefined>(undefined)
  const dirty = useRef(false)
  const bodyDirty = useRef(false)
  const metadataDirty = useRef(false)
  const writing = useRef<Promise<void>>(Promise.resolve())
  const conflictGeneration = useRef(0)
  const conflictLocalBody = useRef<string | null>(null)
  const conflictMergedBody = useRef<string | null>(null)
  const reloadPending = useRef<Promise<void>>(Promise.resolve())
  const reloadGeneration = useRef(0)
  const reloadFailed = useRef(false)
  const frozen = useRef(false)
  const doneFreeze = useRef(false)
  const batchFreeze = useRef(false)
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  const lockedRef = useRef(locked)
  lockedRef.current = locked
  const visibleRef = useRef(visible)
  visibleRef.current = visible
  const focusedRef = useRef(focused)
  focusedRef.current = focused

  const handlers = useRef({
    openLink: (_target: string) => undefined as void,
    trigger: (_pos: number, _instruction?: string) => undefined as void,
    pressThread: (_id: string) => undefined as void,
    pluginItems: (): readonly RichTextSlashItem[] => [],
  })
  handlers.current.openLink = (target) => {
    if (!activity.displayed) return
    const found = resolveLink(target, path, docs, mdxFiles)
    if (found) onOpen(found)
  }

  const editorRef = useRef<import('@tiptap/react').Editor | null>(null)
  const mapTargetsRef = useRef<
    (
      _mapping: import('@tiptap/pm/transform').Mapping,
      _doc: import('@tiptap/pm/model').Node,
      _externalReload?: boolean,
    ) => void
  >(() => {})

  const extensions = useMemo(
    () => [
      RichTextVim.configure({
        enabled: false,
        active: true,
        editable: () => editorRef.current?.isEditable ?? false,
        onModeChange: (mode) => queueMicrotask(() => vimModeCallback.current(mode)),
        escapeOwned: () => findOpenRef.current,
        onEscapeOwned: () => closeFindRef.current(),
        onFind: () => openFindRef.current(),
        onFindNext: (reverse) => navigateFindRef.current(reverse),
        onFeedback: (message) => toast.error(message),
      }),
      Extension.create({
        name: 'saveFreeze',
        onBeforeCreate() {
          bindEditorActivity(this.editor, activity)
        },
        addProseMirrorPlugins: () => [
          new Plugin({
            filterTransaction: (transaction) =>
              (!frozen.current &&
                !doneFreeze.current &&
                !batchFreeze.current &&
                !discardFreeze.current) ||
              !transaction.docChanged ||
              transaction.getMeta('preventUpdate') === true,
          }),
        ],
      }),
      ...createDocumentExtensions({
        folder: parentOf(path),
        placeholder: 'Type / for commands, or Space to ask AI',
        onOpenLink: (target) => handlers.current.openLink(target),
        onAgentTrigger: (pos) => handlers.current.trigger(pos),
        promptContainer: promptBox,
      }),
      RichTextTable,
      DocumentComments.configure({
        onPress: (id) => handlers.current.pressThread(id),
      }),
      RichTextBlockActions,
      RichTextSlashCommand.configure({
        items: [
          ...RICH_TEXT_BASIC_SLASH_ITEMS,
          RICH_TEXT_TABLE_SLASH_ITEM,
          askAiSlashItem((pos) => handlers.current.trigger(pos), agentLabelRef.current),
        ],
        more: () => handlers.current.pluginItems(),
        labelSource,
      }),
    ],
    [path, promptBox, labelSource, activity],
  )

  const editor = useEditor(
    {
      extensions,
      content: initial.body,
      contentType: 'markdown',
      immediatelyRender: false,
      editorProps: {
        attributes: {
          role: 'textbox',
          'aria-label': `${documentTitle(path)} document`,
          'aria-multiline': 'true',
        },
      },
      onTransaction: ({ transaction }) => {
        if (transaction.docChanged) setDisplayVersion((version) => version + 1)
        if (transaction.docChanged)
          mapTargetsRef.current(
            transaction.mapping,
            transaction.doc,
            transaction.getMeta('externalDocumentReload') === true,
          )
      },
      onUpdate: ({ transaction }) => {
        if (!transaction.docChanged || transaction.getMeta('preventUpdate')) return
        dirty.current = true
        bodyDirty.current = true
        setSaveState('saving')
        window.clearTimeout(saveTimer.current)
        saveTimer.current = window.setTimeout(
          () => void save().catch(() => undefined),
          SAVE_DELAY_MS,
        )
      },
    },
    [extensions],
  )

  editorRef.current = editor
  const editable = useRichTextSelector(editor, (current) => current?.isEditable ?? true)

  useDisplayedRevision({
    remote,
    path,
    displayed: visible && !locked && !upgradePending && editable && editor !== null,
    version: `${displayVersion}:${headText}`,
    matches: (text) => {
      if (
        !editor ||
        editor.isDestroyed ||
        frozen.current ||
        doneFreeze.current ||
        batchFreeze.current ||
        discardFreeze.current ||
        lockedRef.current
      )
        return false
      const captured = splitDocument(text)
      const manager = editor.markdown
      if (!manager || differsBeyondTidy(captured.head, head.current, path)) return false
      const body = manager.serialize(manager.parse(captured.body))
      return !differsBeyondTidy(body, editor.getMarkdown(), path)
    },
  })

  const {
    promptOpen,
    promptInitial,
    closePrompt,
    sendPrompt,
    quickCommand,
    createVaultApp,
    rewriteQueue,
    addToBatch,
    submitBatch,
    removeFromBatch,
    editBatchItem,
    reselection,
    mapTargets,
    batchSubmitting,
    batchError,
  } = useDocumentAgentPrompt({ editor, path, agent, handlers, save, freeze: freezeBatch })
  mapTargetsRef.current = mapTargets

  const comments = useDocumentComments({ editor, path, docs, head, save })
  const {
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
    showThread,
    commentOnSelection,
    commentWrite,
    addThread,
    replyThread,
    resolveThread,
    refreshThreads,
  } = comments

  useSelectionReport(editor, path, head, focused)

  const claims = useAtomValue(claimsAtom)
  const claimsRef = useRef(claims)
  claimsRef.current = claims
  const Banner = claims.find((claim) => claim.banner !== undefined && claim.match(path))?.banner
  useDocumentPosition({ editor, remote, path, scrollerRef, markdown, active: focused })

  const holiLinks = isHoliLinkable(path)
    ? {
        file: () => holiWebLink({ remote, path }),
        heading: () => {
          if (
            !editor ||
            editor.state.selection.$from.depth !== 1 ||
            editor.state.selection.$from.parent.type.name !== 'heading'
          )
            return null
          const heading = headingAtCaret(editor, markdown())
          return heading === null ? null : holiWebLink({ remote, path, heading })
        },
      }
    : null

  handlers.current.pressThread = comments.pressThread

  const applyEditorEditability = useCallback(
    (value: boolean) => {
      if (!editor || editor.isDestroyed) return
      editor.setEditable(value)
      configureRichTextVim(
        editor.view,
        store.get(vimCodeEditingAtom),
        visibleRef.current && focusedRef.current,
        () => editor.isEditable,
      )
    },
    [editor, store],
  )

  function freezeBatch(value: boolean) {
    batchFreeze.current = value
    setDisplayVersion((version) => version + 1)
    applyEditorEditability(
      !value &&
        !lockedRef.current &&
        visibleRef.current &&
        !frozen.current &&
        !doneFreeze.current &&
        !discardFreeze.current,
    )
  }

  function markdown(): string {
    return editor ? joinDocument(head.current, editor.getMarkdown()) : lastText.current
  }

  function save(editHead?: (head: string) => string, cleanup = false): Promise<void> {
    if (discardRequested.current) {
      if (
        discardCommitted.current &&
        entryOf(store.get(shellWorkspaceAtom), tabKey({ kind: 'doc', path })) === null
      )
        return Promise.resolve()
      return Promise.reject(new Error(`Discard of ${path} is still pending`))
    }
    window.clearTimeout(saveTimer.current)
    saveTimer.current = undefined
    const capturedBodyDirty = bodyDirty.current
    const capturedConflictGeneration = conflictGeneration.current
    const body = editor ? editor.getMarkdown() : splitDocument(lastText.current).body
    const hasPendingWork = dirty.current || metadataDirty.current || editHead !== undefined
    const done = writing.current
      .then(async () => {
        if (discardRequested.current) {
          if (
            discardCommitted.current &&
            entryOf(store.get(shellWorkspaceAtom), tabKey({ kind: 'doc', path })) === null
          )
            return
          throw new Error(`Discard of ${path} is still pending`)
        }
        if (!hasPendingWork) return
        const conflicted = cleanup && conflictGeneration.current !== capturedConflictGeneration
        if (conflicted && body === conflictLocalBody.current) return
        if (reloadFailed.current) await requestReload()
        let pending: Promise<void>
        do {
          pending = reloadPending.current
          await pending
        } while (pending !== reloadPending.current)
        if (discardRequested.current) {
          if (
            discardCommitted.current &&
            entryOf(store.get(shellWorkspaceAtom), tabKey({ kind: 'doc', path })) === null
          )
            return
          throw new Error(`Discard of ${path} is still pending`)
        }
        if (editHead !== undefined) {
          setHead(editHead(head.current))
          metadataDirty.current = true
          dirty.current = true
        }
        let bodyToWrite =
          editor && !editor.isDestroyed
            ? editor.getMarkdown()
            : capturedBodyDirty
              ? body
              : splitDocument(lastText.current).body
        if (conflicted && conflictLocalBody.current !== null && conflictMergedBody.current !== null)
          bodyToWrite = merge3WithMarkers(
            conflictLocalBody.current,
            bodyToWrite,
            conflictMergedBody.current,
          ).text
        if (dirty.current || metadataDirty.current) {
          await write(joinDocument(head.current, bodyToWrite), true, lastText.current)
          metadataDirty.current = false
        }
      })
      .catch((error: unknown) => {
        setSaveState('error')
        throw error
      })
    writing.current = done.catch(() => undefined)
    return done
  }

  async function write(
    text: string,
    captured = false,
    expectedText = lastText.current,
  ): Promise<void> {
    if (
      (!dirty.current && !captured) ||
      !differsBeyondTidy(lastText.current, text, path, claimsRef.current)
    ) {
      dirty.current =
        mounted.current && editor !== null && !editor.isDestroyed
          ? differsBeyondTidy(lastText.current, markdown(), path, claimsRef.current)
          : false
      bodyDirty.current =
        mounted.current && editor !== null && !editor.isDestroyed
          ? differsBeyondTidy(
              splitDocument(lastText.current).body,
              editor.getMarkdown(),
              path,
              claimsRef.current,
            )
          : false
      setSaveState(dirty.current ? 'saving' : 'saved')
      if (!dirty.current)
        setSaveFailure((failure) => (failure?.operation === 'write' ? null : failure))
      return
    }
    setSaveState('saving')
    let attemptedText = text
    let expected = expectedText
    for (let attempt = 0; attempt < 4; attempt++) {
      try {
        await trpc.notes.write.mutate({
          remote,
          path,
          text: attemptedText,
          mustExist: true,
          expectedText: expected,
        })
        reloadGeneration.current++
        lastText.current = attemptedText
        setSaveFailure(null)
        dirty.current =
          mounted.current && editor !== null && !editor.isDestroyed
            ? differsBeyondTidy(attemptedText, markdown(), path, claimsRef.current)
            : dirty.current
        bodyDirty.current =
          mounted.current && editor !== null && !editor.isDestroyed
            ? differsBeyondTidy(
                splitDocument(attemptedText).body,
                editor.getMarkdown(),
                path,
                claimsRef.current,
              )
            : bodyDirty.current
        setSaveState(dirty.current ? 'saving' : 'saved')
        if (mounted.current) placeRef.current()
        return
      } catch (error) {
        if ((error as { data?: { code?: string } })?.data?.code !== 'CONFLICT') {
          setSaveState('error')
          setSaveFailure({ operation: 'write', message: errorMessage(error) })
          throw error
        }
        try {
          const generation = ++reloadGeneration.current
          const incoming = await trpc.notes.read.query({ remote, path })
          conflictGeneration.current++
          const base = splitDocument(expected)
          const fresh = splitDocument(incoming)
          const localBody =
            editor && !editor.isDestroyed ? editor.getMarkdown() : splitDocument(attemptedText).body
          const merged = merge3WithMarkers(base.body, localBody, fresh.body)
          conflictLocalBody.current = localBody
          conflictMergedBody.current = merged.text
          if (generation === reloadGeneration.current) {
            if (!metadataDirty.current) {
              head.current = fresh.head
              setHeadText(fresh.head)
            }
            if (editor && !editor.isDestroyed && mounted.current) applyReload(editor, merged.text)
            lastText.current = incoming
          }
          attemptedText = joinDocument(head.current, merged.text)
          expected = incoming
          dirty.current = true
          bodyDirty.current = true
          setSaveState('saving')
        } catch (readError) {
          setSaveState('error')
          setSaveFailure({ operation: 'write', message: errorMessage(readError) })
          throw readError
        }
      }
    }
    const error = new Error('The document kept changing while it was being saved.')
    setSaveState('error')
    setSaveFailure({ operation: 'write', message: error.message })
    throw error
  }

  function errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error)
  }

  function reconcileReload(text: string) {
    if (!editor || editor.isDestroyed || !mounted.current) {
      head.current = splitDocument(text).head
      return
    }
    if (text === lastText.current) {
      reloadFailed.current = false
      const hasUnsavedWork =
        dirty.current && differsBeyondTidy(text, markdown(), path, claimsRef.current)
      if (!hasUnsavedWork) {
        dirty.current = metadataDirty.current
        setSaveFailure(null)
        setSaveState(metadataDirty.current ? 'saving' : 'saved')
      }
      return
    }
    if (!differsBeyondTidy(lastText.current, text, path, claimsRef.current)) {
      lastText.current = text
      const hasUnsavedWork =
        dirty.current && differsBeyondTidy(text, markdown(), path, claimsRef.current)
      if (!hasUnsavedWork) {
        dirty.current = metadataDirty.current
        setSaveFailure(null)
        setSaveState(metadataDirty.current ? 'saving' : 'saved')
      }
      return
    }
    const next = splitDocument(text)
    if (bodyDirty.current && !lockedRef.current) {
      const base = splitDocument(lastText.current)
      const localBody = editor.getMarkdown()
      const merged = merge3WithMarkers(base.body, localBody, next.body)
      applyReload(editor, merged.text)
      if (!metadataDirty.current) {
        head.current = next.head
        setHeadText(next.head)
      }
      lastText.current = text
      dirty.current = true
      bodyDirty.current = true
      setSaveState('saving')
      return
    }
    const changed = applyReload(editor, next.body)
    if (!metadataDirty.current) {
      head.current = next.head
      setHeadText(next.head)
    }
    lastText.current = text
    if (changed) placeRef.current()
    reloadFailed.current = false
    setSaveFailure((failure) => (failure?.operation === 'read' ? null : failure))
    setSaveState('saved')
  }

  function requestReload(reconcile = reconcileReload): Promise<void> {
    const generation = ++reloadGeneration.current
    const pending = trpc.notes.read.query({ remote, path }).then(
      (text) => {
        if (generation !== reloadGeneration.current) return
        reconcile(text)
      },
      (error: unknown) => {
        if (generation !== reloadGeneration.current) return reloadPending.current
        reloadFailed.current = true
        setSaveState('error')
        setSaveFailure({ operation: 'read', message: errorMessage(error) })
        throw error
      },
    )
    reloadPending.current = pending
    reloadFailed.current = false
    return pending
  }

  async function retrySaveFailure() {
    if (saveFailure?.operation === 'read') {
      try {
        await requestReload()
        if (dirty.current) await saveRef.current()
      } catch {}
      return
    }
    await saveRef.current().catch(() => undefined)
  }

  async function copyMarkdown() {
    try {
      await navigator.clipboard.writeText(markdown())
    } catch (error) {
      toast.error('Could not copy Markdown.', { description: errorMessage(error) })
    }
  }

  async function discardAndClose() {
    const intent = discardIntent
    if (
      !intent ||
      store.get(activeRemoteAtom) !== intent.remote ||
      store.get(shellWorkspaceAtom) !== intent.workspace ||
      entryOf(intent.workspace, tabKey({ kind: 'doc', path })) === null
    )
      return false

    discardRequested.current = true
    discardFreeze.current = true
    applyEditorEditability(false)
    window.clearTimeout(saveTimer.current)
    saveTimer.current = undefined
    await writing.current
    if (
      store.get(activeRemoteAtom) !== intent.remote ||
      store.get(shellWorkspaceAtom) !== intent.workspace ||
      entryOf(store.get(shellWorkspaceAtom), tabKey({ kind: 'doc', path })) === null
    ) {
      discardRequested.current = false
      discardFreeze.current = false
      applyEditorEditability(
        !lockedRef.current &&
          visibleRef.current &&
          !frozen.current &&
          !doneFreeze.current &&
          !discardFreeze.current,
      )
      return false
    }
    const key = tabKey({ kind: 'doc', path })
    const proposed = closeTab(intent.workspace, key, true)
    if (entryOf(proposed, key) !== null) {
      discardRequested.current = false
      discardFreeze.current = false
      applyEditorEditability(
        !lockedRef.current &&
          visibleRef.current &&
          !frozen.current &&
          !doneFreeze.current &&
          !discardFreeze.current,
      )
      return false
    }
    sawText(remote, path, lastText.current)
    store.set(shellWorkspaceAtom, (workspace) =>
      workspace === intent.workspace ? proposed : workspace,
    )
    discardCommitted.current = true
    dirty.current = false
    return true
  }

  const saveRef = useRef(save)
  saveRef.current = save
  const attemptedMergeBodies = useRef(new Set<string>())
  const mergeRequest = useRef<AbortController | null>(null)
  const mergeBody = editor?.getMarkdown() ?? initial.body

  useEffect(() => {
    const conflicts = readMergeConflicts(mergeBody)
    if (conflicts.length === 0 || editor === null || attemptedMergeBodies.current.has(mergeBody))
      return
    attemptedMergeBodies.current.add(mergeBody)
    const controller = new AbortController()
    mergeRequest.current = controller
    void (async () => {
      try {
        await saveRef.current()
        const persistedText = lastText.current
        if (
          controller.signal.aborted ||
          joinDocument('', splitDocument(persistedText).body) !== joinDocument('', mergeBody)
        )
          return
        const result = await agentCapability<{ text: string }>(remote, 'agent.merge', {
          text: mergeBody,
        })
        if (
          controller.signal.aborted ||
          !mounted.current ||
          mergeRequest.current !== controller ||
          editor === null ||
          editor.isDestroyed ||
          editor.getMarkdown() !== mergeBody ||
          lastText.current !== persistedText ||
          store.get(activeRemoteAtom) !== remote
        )
          return
        applyReload(editor, result.text)
        dirty.current = true
        bodyDirty.current = true
        await saveRef.current()
      } catch {
      } finally {
        if (mergeRequest.current === controller) mergeRequest.current = null
      }
    })()
    return () => controller.abort()
  }, [mergeBody, remote, path, editor, store])

  useEffect(
    () =>
      registerBuffer(
        () => saveRef.current(),
        undefined,
        (value) => {
          frozen.current = value
          setDisplayVersion((version) => version + 1)
          applyEditorEditability(
            !value &&
              visibleRef.current &&
              !doneFreeze.current &&
              !batchFreeze.current &&
              !lockedRef.current,
          )
        },
        { remote, path },
      ),
    [editor, applyEditorEditability, remote, path],
  )

  useEffect(() => {
    if (visible) return
    const pending = dirty.current
    const live = editor !== null && !editor.isDestroyed
    sawText(remote, path, pending && live ? markdown() : lastText.current)
    if (pending) void save().catch(() => undefined)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible])

  useEffect(
    () => () => {
      const pending = dirty.current
      const live = editor !== null && !editor.isDestroyed
      sawText(remote, path, pending && live ? markdown() : lastText.current)
      if (pending) void save(undefined, true).catch(() => undefined)
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [editor],
  )

  useEffect(() => {
    if (!editor || mtime === undefined) return
    void requestReload((text) => {
      try {
        reconcileReload(text)
      } catch {
        setSaveState('error')
      }
    }).catch(() => undefined)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refreshToken, editor])

  useEffect(() => {
    if (!editor || editor.isDestroyed) return
    applyEditorEditability(
      !locked &&
        !upgradePending &&
        visible &&
        !frozen.current &&
        !doneFreeze.current &&
        !batchFreeze.current &&
        !discardFreeze.current,
    )
  }, [applyEditorEditability, editor, locked, upgradePending, visible, focused, vimEnabled])

  useEffect(() => {
    const run = agent.run
    if (!focused || !activity.focused || !run || run.status !== 'done') return
    if (run.kind === 'vault-app') {
      if (run.away || run.opened || run.appPath === undefined || run.message !== undefined) return
      if (tabPath(focusedView(store.get(shellWorkspaceAtom))) !== path) return
      agent.markOpened()
      onOpen(run.appPath)
      return
    }
    const timer = window.setTimeout(agent.dismiss, 1500)
    return () => window.clearTimeout(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [agent.run, agent.dismiss, path, store, focused, activity])

  function pressPage(event: React.MouseEvent<HTMLDivElement>) {
    if (!editor || !editor.isEditable || event.button !== 0) return
    const target = event.target
    if (
      target !== event.currentTarget &&
      target !== pageRef.current &&
      target !== editor.view.dom.parentElement
    )
      return
    event.preventDefault()
    const text = editor.view.dom.getBoundingClientRect()
    if (event.clientY > text.bottom) {
      const { doc, schema } = editor.state
      const last = doc.lastChild
      const emptyLast = last?.type.name === 'paragraph' && last.content.size === 0
      if (!emptyLast) {
        editor
          .chain()
          .insertContentAt(doc.content.size, { type: schema.nodes.paragraph!.name })
          .run()
      }
      editor.commands.focus('end')
      return
    }
    const x = Math.min(Math.max(event.clientX, text.left + 1), text.right - 1)
    const at = editor.view.posAtCoords({ left: x, top: event.clientY })
    editor.commands.focus(at?.pos ?? 'end')
  }

  function openLinkEditor() {
    if (!editor?.isEditable || !editor.can().toggleBold()) return
    if (editor.isActive('link')) editor.chain().extendMarkRange('link').run()
    setRichTextBubble(editor, 'documentFormatBubble', 'show')
    setLinkOpen(true)
  }

  const { find, setFind, apple, isFindKey, openFind, cancelFind, nextVimMatch } = useDocumentFind(
    editor,
    viewRef,
    focused,
  )
  findOpenRef.current = find !== null
  openFindRef.current = () => openFind(true)
  navigateFindRef.current = nextVimMatch
  closeFindRef.current = cancelFind

  async function finishTask() {
    if (doneInFlight.current || lockedRef.current || frozen.current || !editor?.isEditable) return
    const remoteAtStart = store.get(activeRemoteAtom)
    const workspaceAtStart = store.get(shellWorkspaceAtom)
    const key = tabKey({ kind: 'doc', path })
    if (remoteAtStart !== remote || entryOf(workspaceAtStart, key) === null || !isTaskPath(path))
      return

    const currentVisit = activity.capture()
    doneInFlight.current = true
    doneFreeze.current = true
    applyEditorEditability(false)
    setDonePending(true)
    setDoneError(null)
    try {
      await saveRef.current()
      parseTaskFile(markdown(), path)
      if (
        !currentVisit() ||
        store.get(activeRemoteAtom) !== remoteAtStart ||
        store.get(shellWorkspaceAtom) !== workspaceAtStart ||
        frozen.current ||
        entryOf(store.get(shellWorkspaceAtom), key) === null
      )
        return
      store.set(shellWorkspaceAtom, (workspace) =>
        workspace === workspaceAtStart && entryOf(workspace, key) !== null
          ? closeTab(workspace, key)
          : workspace,
      )
    } catch (error) {
      setDoneError(error instanceof Error ? error.message : String(error))
    } finally {
      doneInFlight.current = false
      if (!editor.isDestroyed) {
        doneFreeze.current = false
        applyEditorEditability(
          !lockedRef.current && activity.displayed && !frozen.current && !batchFreeze.current,
        )
      }
      setDonePending(false)
    }
  }

  function handleViewKeyDown(event: React.KeyboardEvent<HTMLDivElement>) {
    if (!focusedRef.current || !editor || event.defaultPrevented) return
    const mod = apple ? event.metaKey : event.ctrlKey
    const key = event.key.toLowerCase()
    if (mod && event.altKey && !event.shiftKey && event.code === 'KeyM') {
      event.preventDefault()
      void commentOnSelection()
    } else if (isFindKey(event)) {
      event.preventDefault()
      openFind()
    } else if (find && mod && !event.altKey && key === 'g') {
      event.preventDefault()
      ;(event.shiftKey ? findPrev : findNext)(editor.state, editor.view.dispatch)
    } else if (find && event.key === 'Escape' && editor.view.hasFocus()) {
      event.preventDefault()
      cancelFind()
    }
  }

  const canAsk = agent.available && !isRunLive(agent.run)
  const upgradeMove = mdxUpgradeMove(path, snapshot, claims)

  async function upgradeToMdx() {
    if (
      !upgradeMove ||
      upgradeInFlight.current ||
      lockedRef.current ||
      store.get(documentUpgradesAtom).has(path) ||
      isRunLive(store.get(documentRunsAtom)[path]) ||
      frozen.current ||
      !editor?.isEditable
    )
      return
    upgradeInFlight.current = true
    store.set(documentUpgradesAtom, (paths) => new Set(paths).add(path))
    editor?.setEditable(false)
    try {
      await store.set(moveNotesAtom, {
        moves: [upgradeMove],
        expectedRemote: remote,
        upgradePath: path,
      })
    } catch (error) {
      toast.error('Could not upgrade to MDX.', {
        description: error instanceof Error ? error.message : String(error),
      })
    } finally {
      store.set(documentUpgradesAtom, (paths) => {
        const next = new Set(paths)
        next.delete(path)
        return next
      })
      upgradeInFlight.current = false
      applyEditorEditability(
        !lockedRef.current &&
          visibleRef.current &&
          !frozen.current &&
          !doneFreeze.current &&
          !discardFreeze.current,
      )
    }
  }
  const canStartChat = useAtomValue(canStartConversationAtom)
  const [batchDialogOpen, setBatchDialogOpen] = useState(false)
  if (batchDialogOpen && (!visible || !focused || rewriteQueue.length === 0))
    setBatchDialogOpen(false)
  const startConversation = useSetAtom(startConversationAtom)

  async function startChat(passage: string) {
    const res = await startConversation({
      text: '',
      context: [{ kind: 'passage', path, text: passage }],
      beside: true,
    })
    if (!res.ok) toast.error(`Couldn't start the chat. ${res.message}`)
  }

  const sidebarFits = commentable && commentsOpen ? SIDEBAR_FITS.besideComments : SIDEBAR_FITS.alone

  const batchOverview = (
    <section
      aria-label="Queued rewrite requests"
      className="flex min-h-0 w-full min-w-0 flex-1 flex-col gap-3"
    >
      {!batchDialogOpen ? (
        <h2 className="shrink-0 text-sm font-medium">Rewrite batch ({rewriteQueue.length})</h2>
      ) : null}
      <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto">
        {rewriteQueue.map((item, index) => (
          <div key={item.id} className="flex min-w-0 flex-wrap items-center gap-2">
            <span className="min-w-0 basis-full truncate text-sm sm:flex-1 sm:basis-auto">
              {item.passage}
            </span>{' '}
            <BatchInstructionInput
              id={item.id}
              index={index}
              value={item.instruction}
              disabled={batchSubmitting}
              onChange={(value) => editBatchItem(item.id, value)}
            />
            {!item.valid ? (
              <span role="status" className="type-label">
                Target changed; reselect
              </span>
            ) : null}
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => reselection(item.id)}
              disabled={batchSubmitting}
            >
              {item.valid ? 'Show target' : 'Use selection'}
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => removeFromBatch(item.id)}
              disabled={batchSubmitting}
            >
              Remove
            </Button>
          </div>
        ))}
      </div>
      {batchError ? (
        <p role="alert" className="text-destructive text-sm">
          {batchError}
        </p>
      ) : null}
      {batchSubmitting ? (
        <p role="status" className="type-label">
          Submitting batch…
        </p>
      ) : null}
      <div className="flex shrink-0 justify-end">
        <Button
          type="button"
          size="sm"
          disabled={
            batchSubmitting ||
            !canAsk ||
            rewriteQueue.some((item) => !item.valid || !item.instruction.trim())
          }
          onClick={() => void submitBatch()}
        >
          Submit batch
        </Button>
      </div>
    </section>
  )

  return (
    <>
      <div
        ref={viewRef}
        className="text-foreground @container/document relative flex h-full min-h-0 w-full flex-col"
        inert={!visible}
        onKeyDown={handleViewKeyDown}
      >
        {}
        <div
          inert={locked || batchSubmitting || upgradePending}
          className="flex min-h-0 flex-1 flex-col"
        >
          {}
          <DocumentHeader
            editor={editor}
            visible={visible}
            focused={focused}
            path={path}
            title={documentTitle(path)}
            saveState={saveState}
            vimMode={vimMode}
            locked={locked || batchSubmitting}
            taskDone={
              isTaskPath(path)
                ? { pending: donePending, error: doneError, onDone: finishTask }
                : undefined
            }
            compact={compactView}
            markdown={markdown}
            fullWidth={fullWidth}
            smallText={smallText}
            onFullWidthChange={setFullWidth}
            onSmallTextChange={setSmallText}
            onCreateVaultApp={canAsk && agent.appable ? () => void createVaultApp() : null}
            onUpgradeToMdx={
              upgradeMove && !locked && !upgradePending && editor?.isEditable
                ? () => void upgradeToMdx()
                : null
            }
            holiLink={holiLinks?.file ?? null}
            headingLink={holiLinks?.heading ?? null}
            properties={
              hasProperties
                ? {
                    disabled: !settingsRead,
                    sidebar: propertiesLayout === 'sidebar',
                    onSidebarChange: (sidebar) =>
                      void writeSetting('propertiesLayout', sidebar ? 'sidebar' : 'inline'),
                  }
                : null
            }
            comments={
              commentable
                ? {
                    count: threads?.filter((t) => !isResolved(t)).length ?? 0,
                    open: commentsOpen,
                    onOpenChange: setCommentsOpen,
                  }
                : null
            }
          />
          {saveFailure ? (
            <div className="mx-4 my-2">
              <Alert variant="destructive">
                <AlertTitle className="min-w-0 wrap-anywhere">Could not save {path}</AlertTitle>
                <AlertDescription className="min-w-0 wrap-anywhere">
                  <p>{saveFailure.message}</p>
                  <p>
                    Your editor text is still here. Retry the {saveFailure.operation} or copy it.
                  </p>
                  <div className="flex flex-wrap gap-2">
                    <Button type="button" size="sm" onClick={() => void retrySaveFailure()}>
                      Retry
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => void copyMarkdown()}
                    >
                      Copy Markdown
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="destructive"
                      onClick={() =>
                        setDiscardIntent({ remote, workspace: store.get(shellWorkspaceAtom) })
                      }
                    >
                      Discard changes and close
                    </Button>
                  </div>
                </AlertDescription>
              </Alert>
            </div>
          ) : null}
          <div inert={donePending} className="flex min-h-0 flex-1">
            <div className="@container/rewrite relative flex min-h-0 min-w-0 flex-1">
              <div
                ref={scrollerRef}
                className="relative min-h-0 min-w-0 flex-1 overflow-y-auto"
                onMouseDown={pressPage}
              >
                {}
                {editor && find ? (
                  <div
                    hidden={!focused}
                    className={cn(
                      'sticky top-2 z-40 flex h-0 items-start justify-end px-4',
                      !focused && 'hidden',
                    )}
                  >
                    <DocumentFindBar
                      key={find.vimSearch ? 'vim' : 'find'}
                      editor={editor}
                      request={find}
                      onClose={cancelFind}
                      onConfirm={() => setFind(null)}
                    />
                  </div>
                ) : null}
                {}
                {Banner !== undefined ? (
                  <div
                    className={cn(
                      'mx-auto w-full px-4 pt-8 sm:px-16 sm:pt-12',
                      fullWidth ? 'max-w-none' : 'max-w-3xl',
                    )}
                  >
                    <Banner path={path} />
                  </div>
                ) : null}
                {}
                <TaskProperties
                  path={path}
                  layout="inline"
                  beforeWrite={save}
                  onMoved={onMoved}
                  className={cn(
                    'mx-auto w-full px-4 pt-8 sm:px-16 sm:pt-12',
                    fullWidth ? 'max-w-none' : 'max-w-3xl',
                    propertiesLayout === 'sidebar' && sidebarFits.inline,
                  )}
                />
                {}
                {!hasProperties && Banner === undefined ? (
                  <DocumentFrontmatter
                    path={path}
                    head={headText}
                    onEdit={(edit) =>
                      save((current) => withHeadYaml(current, edit(headYaml(current) ?? '')))
                    }
                    className={cn(
                      'mx-auto w-full px-4 pt-8 sm:px-16 sm:pt-12',
                      fullWidth ? 'max-w-none' : 'max-w-3xl',
                    )}
                  />
                ) : null}
                <div ref={pageRef} className={cn('relative min-h-full', DROP_LINE)}>
                  {editor ? (
                    <div data-table-style={tableStyle} className={RICH_TEXT_TABLE_PROSE}>
                      <EditorContent
                        editor={editor}
                        onClickCapture={(event) => {
                          const anchor = (event.target as Element).closest('a')
                          const href = anchor?.getAttribute('href')
                          if (!href || event.button !== 0) return
                          if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)
                            return
                          const resolved = resolveMarkdownHref(href, path, snapshot)
                          if (!resolved) return
                          event.preventDefault()
                          event.stopPropagation()
                          store.set(
                            pendingHeadingAtom,
                            resolved.heading === undefined
                              ? null
                              : { path: resolved.path, heading: resolved.heading },
                          )
                          onOpen(resolved.path)
                        }}
                        onKeyDown={(event) => {
                          const mod = event.metaKey || event.ctrlKey
                          if (mod && !event.altKey && event.key.toLowerCase() === 'k') {
                            event.preventDefault()
                            openLinkEditor()
                          }
                        }}
                        className={cn(
                          RICH_TEXT_PROSE,
                          'mx-auto w-full px-4 py-8 sm:px-16 sm:py-12',
                          fullWidth ? 'max-w-none' : 'max-w-3xl',
                          smallText && 'text-sm/6',
                          locked && 'opacity-60',
                        )}
                      />
                    </div>
                  ) : (
                    <DocumentSkeleton />
                  )}
                  {editor ? (
                    <>
                      <DocumentFormatBubble
                        editor={editor}
                        linkOpen={linkOpen}
                        onLinkOpenChange={setLinkOpen}
                        onQuickCommand={
                          canAsk
                            ? (instruction, passage) => void quickCommand(instruction, passage)
                            : null
                        }
                        onAddToBatch={canAsk ? addToBatch : null}
                        onStartChat={canStartChat ? (passage) => void startChat(passage) : null}
                        onComment={commentable ? () => void commentOnSelection() : null}
                      />
                      <RichTextLinkBubble editor={editor} onEdit={openLinkEditor} />
                      <RichTextTableBubble
                        editor={editor}
                        onDeleteTable={() => setDeleteTableOpen(true)}
                      />
                      <RichTextBlockGutter
                        editor={editor}
                        editable={editable}
                        scrollerRef={pageRef}
                        onDeleteTable={() => setDeleteTableOpen(true)}
                        headingLink={holiLinks?.heading ?? null}
                      />
                    </>
                  ) : null}
                  {promptOpen
                    ? createPortal(
                        <AgentPrompt
                          initial={promptInitial}
                          onSubmit={(request) => void sendPrompt(request)}
                          onCancel={closePrompt}
                        />,
                        promptBox,
                      )
                    : null}
                </div>
              </div>
              {rewriteQueue.length > 0 ? (
                <>
                  <div className="absolute right-4 bottom-4 z-20 @5xl/rewrite:hidden">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => setBatchDialogOpen(true)}
                    >
                      Batch ({rewriteQueue.length})
                    </Button>
                  </div>
                  {!batchDialogOpen ? (
                    <aside
                      aria-label="Rewrite batch overview"
                      className="hidden min-h-0 w-80 shrink-0 border-l border-border p-4 @5xl/rewrite:flex"
                    >
                      {batchOverview}
                    </aside>
                  ) : null}
                  <Dialog open={batchDialogOpen} onOpenChange={setBatchDialogOpen}>
                    <DialogContent
                      size="md"
                      onCloseAutoFocus={(event) => {
                        event.preventDefault()
                        if (visible && focused && editor && !editor.isDestroyed) editor.view.focus()
                      }}
                    >
                      <DialogHeader>
                        <DialogTitle>Rewrite batch ({rewriteQueue.length})</DialogTitle>
                        <DialogDescription>
                          Review the queued passages and instructions before submitting.
                        </DialogDescription>
                      </DialogHeader>
                      <DialogBody>{batchOverview}</DialogBody>
                    </DialogContent>
                  </Dialog>
                </>
              ) : null}
            </div>
            {propertiesLayout === 'sidebar' ? (
              <TaskProperties
                path={path}
                layout="sidebar"
                beforeWrite={save}
                onMoved={onMoved}
                className={sidebarFits.sidebar}
              />
            ) : null}
            {commentable && commentsOpen ? (
              <CommentsPanel
                load={threadsLoad}
                placed={placed}
                active={activeThread}
                draft={draft}
                onSelect={showThread}
                onDraftSubmit={(body) =>
                  commentWrite('The comment could not be saved', async () => {
                    if (draft === null) return
                    const id = await addThread({ path, anchor: draft, body })
                    setDraft(null)
                    if (id) setActiveThread(id)
                  })
                }
                onDraftCancel={() => setDraft(null)}
                onReply={(thread, body) =>
                  commentWrite('The reply could not be saved', () =>
                    replyThread({ path, thread, body }),
                  )
                }
                onResolve={(thread, resolved) =>
                  commentWrite(
                    resolved
                      ? 'The thread could not be resolved'
                      : 'The thread could not be reopened',
                    () => resolveThread({ path, thread, resolved }),
                  ).catch(() => undefined)
                }
                onRetry={() => void refreshThreads(path)}
                onClose={() => {
                  setCommentsOpen(false)
                  setDraft(null)
                  setActiveThread(null)
                }}
                onCommentSelection={hasSelection ? () => void commentOnSelection() : null}
              />
            ) : null}
          </div>
        </div>

        {agent.run &&
        !(
          agent.run.kind === 'vault-app' &&
          agent.run.status === 'done' &&
          agent.run.opened &&
          agent.run.message === undefined
        ) ? (
          <div className="pointer-events-none absolute inset-x-0 bottom-4 z-30 flex justify-center px-4">
            <div className="pointer-events-auto">
              <AgentStatus
                run={agent.run}
                onStop={() => void agent.stop()}
                onDismiss={agent.dismiss}
                onOpenApp={() => {
                  const app = agent.run?.appPath
                  agent.markOpened()
                  if (app !== undefined) onOpen(app)
                }}
              />
            </div>
          </div>
        ) : null}
      </div>
      <ConfirmDialog
        open={discardIntent !== null}
        onOpenChange={(open) => {
          if (!open) setDiscardIntent(null)
        }}
        title={`Discard changes to ${path}?`}
        description="This permanently loses the unsaved editor text. The note will close only if it is still in the workspace where you opened this confirmation."
        confirmLabel="Discard changes and close"
        destructive
        onConfirm={discardAndClose}
      />
      <DeleteTableDialog editor={editor} open={deleteTableOpen} onOpenChange={setDeleteTableOpen} />
    </>
  )
}
