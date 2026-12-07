/**
 * A vault file that is not a note or an app, opened in a tab. A plugin that
 * claims the path with a view shows it (PDF, a community plugin's files);
 * otherwise `fileKind` decides: an image in an image view, an office document
 * in a placeholder, and anything else, css, yaml, json, `.gitignore` or `.env`,
 * as code, editable on arrival like a note.
 *
 * Code is the plain CodeMirror editor (`plainTextExtensions`) dressed as
 * ReUI's code block, its Shiki colours and its measures (`codeLook`), with
 * line numbers. It saves like a note: shortly after the last
 * keystroke, the file whole. A json or yaml file that does not parse is not
 * saved until it does (`syntaxValid`; the editor's own strip says why), so a
 * half-typed settings file never reaches the vault. Its header is a
 * document's: the breadcrumb, the save state and History (`FileHistoryButton`).
 *
 * An html file opens rendered (`HtmlPage`, its scripts running in a sandboxed
 * frame), and the header's Source toggle shows the same editor instead.
 */
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { fileKind, fileRefreshToken, findHeadingLine, readableDoc } from '@holi/shared'
import { Annotation, Compartment, EditorState, Prec } from '@codemirror/state'
import { lintGutter } from '@codemirror/lint'
import { findNext, findPrevious } from '@codemirror/search'
import { EditorView, highlightActiveLineGutter, lineNumbers } from '@codemirror/view'
import { useAtom, useAtomValue, useSetAtom } from 'jotai'
import { CodeXmlIcon, FileTextIcon } from 'lucide-react'
import { Badge } from '@/components/ui/badge'

import { SaveStatus, type SaveStatusKind } from '@/composites/save-status'
import { ViewHeader, ViewHeaderTitle } from '@/composites/view-header'
import { Skeleton } from '@/components/ui/skeleton'
import { Toggle } from '@/components/ui/toggle'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { plainTextExtensions } from '@/editor/extensions'
import { languageIdForPath, syntaxValid } from '@/editor/languages'
import { registerBuffer } from '@/lib/buffer-registry'
import { trpc } from '@/lib/trpc'
import { useDisplayedRevision } from '@/hooks/use-displayed-revision'
import { vaultAssetUrl } from '@/lib/vault-asset'
import { sawText } from '@/state/doc-changes'
import { editorSelectionAtom } from '@/state/ui-report'
import { pendingHeadingAtom } from '@/state/open-document'
import { useViewMemory } from '@/state/view-memory'
import { vimCodeEditingAtom } from '@/state/preferences'
import { useVimEditor } from '@/editor/vim'
import { claimsAtom } from '@/state/plugins'
import type { PathClaim } from '@/state/plugin-types'
import { activeRemoteAtom, snapshotAtom } from '@/state/vaults'

import { FileHistoryButton } from '../history/file-history-button'
import type { FindCount, FindRequest } from '../../composites/find-bar'
import { codeFind, codeFindCount } from './code-find'
import { CodeFindBar } from './code-find-bar'
import { codeLook } from './code-look'
import { HtmlPage } from './html-page'
import { MdxTrustControl } from './mdx-trust-control'
import { MdxResourcesControl } from './mdx-resources-control'
import { MdxDowngradeButton } from './mdx-downgrade-button'
import { mdxOnlySyntax, type MdxOnlySyntax } from '../documents/upgrade-mdx'
import { useMdxDiagnostics } from './use-mdx-diagnostics'
import { EmptyState, ErrorState } from '@/composites/empty-state'
import { basename } from '@/lib/tree-paths'
import { MdxPreview } from './mdx-preview'

function FileHeader({
  path,
  saveState,
  editorMode,
  actions,
}: {
  path: string
  saveState?: SaveState
  editorMode?: string
  actions?: ReactNode
}) {
  return (
    <ViewHeader>
      <ViewHeaderTitle
        path={path}
        title={basename(path)}
        badge={
          editorMode !== undefined ? (
            <Badge variant="secondary" aria-label={`Vim ${editorMode} mode`}>
              {editorMode.toUpperCase()}
            </Badge>
          ) : undefined
        }
      />
      {saveState === undefined && actions === undefined ? null : (
        <div className="flex shrink-0 items-center gap-1">
          {saveState !== undefined ? (
            <SaveStatus kind={saveState} label={SAVE_LABEL[saveState]} name={basename(path)} />
          ) : null}
          {actions}
        </div>
      )}
    </ViewHeader>
  )
}

type SaveState = SaveStatusKind

/** An MDX source: inert, checked, and Markdown's way back (`MdxDowngradeButton`). */
const isMdxPath = (path: string) => /\.mdx$/i.test(path)

/** How long after the last keystroke a text file is written. */
const SAVE_DELAY_MS = 600
const externalReload = Annotation.define<boolean>()

const SAVE_LABEL: Record<SaveState, string> = {
  saved: 'Saved',
  saving: 'Saving…',
  held: 'Not saved until it parses',
  error: 'Not saved',
}

/** What a text file's tab shows: the page it renders to, or its text. */
type FileMode = 'rendered' | 'source'

/** An html file opens as the page it is; every other text file as its text. */
/** @public */
export function initialFileMode(path: string): FileMode {
  // Vault-app source is an explicit editing surface, not another rendered app.
  if (/\.app\/index\.html$/i.test(path)) return 'source'
  return languageIdForPath(path) === 'html' ? 'rendered' : 'source'
}

/** The header's switch between an html file's page and its text. */
function SourceToggle({
  mode,
  onModeChange,
}: {
  mode: FileMode
  onModeChange: (mode: FileMode) => void
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Toggle
          size="sm"
          pressed={mode === 'source'}
          onPressedChange={(source) => onModeChange(source ? 'source' : 'rendered')}
          aria-label="Source"
          className="shrink-0"
        >
          <CodeXmlIcon aria-hidden="true" />
        </Toggle>
      </TooltipTrigger>
      <TooltipContent>Source</TooltipContent>
    </Tooltip>
  )
}

type Load =
  { kind: 'loading' } | { kind: 'error'; message: string } | { kind: 'ready'; text: string }

/** True only when FileView will choose the core CodeMirror editor. */
export function isCoreTextFilePath(path: string, claims: readonly PathClaim[]): boolean {
  if (/\.md$/i.test(path)) return false
  // MDX remains an inert source file even if a future file-kind or plugin claims it.
  if (isMdxPath(path)) return true
  if (claims.some((claim) => claim.view !== undefined && claim.match(path))) return false
  const kind = fileKind(path)
  return kind !== 'image' && kind !== 'doc' && kind !== 'pdf'
}

function FileLoading({ label }: { label: string }) {
  return (
    <div className="flex flex-col gap-2.5 px-4 py-6 sm:px-6" role="status" aria-label={label}>
      <Skeleton className="h-4 w-1/2" />
      <Skeleton className="h-4 w-3/4" />
      <Skeleton className="h-4 w-2/5" />
    </div>
  )
}

/**
 * The file in CodeMirror, saving as it is typed. `text` is the file as the
 * view last knew it; a change on disk arrives through it and replaces the
 * document unless local edits are still pending, which win. ⌘F opens the
 * find bar over the text (`code-find-bar.tsx`), seeded with the selection
 * when it is one line; ⌘G and ⇧⌘G step from the text too while it is open.
 */
function TextEditor({
  path,
  text,
  onSaved,
  onSaveState,
  vimEnabled,
  onVimModeChange,
  visible,
  sourceDisplayed,
  focused,
  mdxTrustContext,
  mdxTrusted,
  sourceRevision,
  previewRequested,
  onEditSource,
}: {
  path: string
  text: string
  onSaved: (text: string) => void
  onSaveState: (state: SaveState) => void
  vimEnabled: boolean
  onVimModeChange: (mode: string) => void
  visible: boolean
  sourceDisplayed: boolean
  focused: boolean
  mdxTrustContext: string | null
  mdxTrusted: boolean
  sourceRevision: number
  previewRequested: boolean
  onEditSource: () => void
}) {
  const remote = useAtomValue(activeRemoteAtom)
  const hostRef = useRef<HTMLDivElement>(null)
  const previewHost = useRef<HTMLDivElement>(null)
  const viewRef = useRef<EditorView | null>(null)
  const lastText = useRef(text)
  const saveTimer = useRef<number | undefined>(undefined)
  const dirty = useRef(false)
  const writing = useRef<Promise<void>>(Promise.resolve())
  const leaveWriter = useRef<((view: EditorView) => Promise<void>) | null>(null)
  const callbacks = useRef({ onSaved, onSaveState })
  callbacks.current = { onSaved, onSaveState }
  const [view, setView] = useState<EditorView | null>(null)
  /** The find bar, open while set; a new request refocuses it. */
  const [find, setFind] = useState<FindRequest | null>(null)
  const [count, setCount] = useState<FindCount>({ total: 0, current: null })
  /** What keeps an MDX file from going back to Markdown, as typed. */
  const [mdxOnly, setMdxOnly] = useState<MdxOnlySyntax | null>(() =>
    isMdxPath(path) ? mdxOnlySyntax(text) : null,
  )
  const [displayVersion, setDisplayVersion] = useState(0)
  const frozenRef = useRef(false)
  useDisplayedRevision({
    remote,
    path,
    displayed: visible && sourceDisplayed && view !== null,
    version: displayVersion,
    matches: (captured) =>
      !frozenRef.current &&
      viewRef.current !== null &&
      viewRef.current.state.doc.toString() === captured,
  })

  const setEditorSelection = useSetAtom(editorSelectionAtom)
  const reportSelection = useRef(setEditorSelection)
  reportSelection.current = setEditorSelection
  const memory = useViewMemory()
  const vim = useVimEditor(
    view,
    vimEnabled,
    visible && sourceDisplayed && focused,
    onVimModeChange,
    handleFindKeyDown,
  )
  const mdx = useMdxDiagnostics({
    view,
    remote,
    path,
    context: mdxTrustContext,
    trusted: mdxTrusted,
    visible: visible && (isMdxPath(path) || sourceDisplayed),
    sourceRevision,
    preview: { requested: previewRequested, host: previewHost },
  })
  const mdxSourceChanged = mdx.sourceChanged
  const visibility = useRef(visible && sourceDisplayed)
  const focusState = useRef(focused)
  focusState.current = focused

  const publishCurrentSelection = useCallback(
    (current: EditorView) => {
      const { from, to } = current.state.selection.main
      if (from === to) {
        reportSelection.current((was) => (was?.path === path ? null : was))
        return
      }
      const doc = current.state.doc
      const start = doc.lineAt(from)
      const end = doc.lineAt(to)
      const endLine =
        to > from && to === end.from && end.number > start.number ? end.number - 1 : end.number
      reportSelection.current((was) =>
        was?.path === path && was.lines.startLine === start.number && was.lines.endLine === endLine
          ? was
          : { path, lines: { startLine: start.number, endLine } },
      )
    },
    [path],
  )

  useEffect(() => {
    const host = hostRef.current
    if (host === null || remote === null) return
    // Where this file was left, when it was open before: the caret clamped
    // to the text as it is now.
    const spot = memory.get(remote, path)
    const length = lastText.current.length
    const clamp = (at: number) => Math.min(Math.max(at, 0), length)

    /** Write the text now; `gated` holds it back while its syntax is broken. */
    function write(view: EditorView, gated: boolean, captured = false): Promise<void> {
      window.clearTimeout(saveTimer.current)
      saveTimer.current = undefined
      const done = writing.current.then(async () => {
        const next = view.state.doc.toString()
        if ((!dirty.current && !captured) || next === lastText.current) {
          dirty.current = false
          return callbacks.current.onSaveState('saved')
        }
        if (gated && !syntaxValid(path, next)) return callbacks.current.onSaveState('held')
        callbacks.current.onSaveState('saving')
        try {
          await trpc.notes.write.mutate({ remote: remote!, path, text: next })
          lastText.current = next
          dirty.current = view.state.doc.toString() !== next || (captured && dirty.current)
          callbacks.current.onSaved(next)
          callbacks.current.onSaveState(dirty.current ? 'saving' : 'saved')
        } catch (error) {
          callbacks.current.onSaveState('error')
          throw error
        }
      })
      writing.current = done.catch(() => undefined)
      return done
    }
    const save = (view: EditorView) => write(view, true)
    leaveWriter.current = save

    const editable = new Compartment()
    const frozen = frozenRef
    const view = new EditorView({
      parent: host,
      state: EditorState.create({
        doc: lastText.current,
        selection:
          spot === undefined ? undefined : { anchor: clamp(spot.anchor), head: clamp(spot.head) },
        extensions: [
          // The code block's look: no soft wrap, as in the block. MDX is
          // prose, so it keeps the wrap a note has.
          ...(isMdxPath(path)
            ? plainTextExtensions(path)
            : plainTextExtensions(path).filter(
                (extension) => extension !== EditorView.lineWrapping,
              )),
          lineNumbers(),
          ...(isMdxPath(path) ? [lintGutter()] : []),
          highlightActiveLineGutter(),
          ...codeLook(path),
          codeFind(),
          vim.extension,
          Prec.highest(editable.of([EditorState.readOnly.of(false), EditorView.editable.of(true)])),
          EditorState.transactionFilter.of((transaction) =>
            frozen.current && transaction.docChanged && !transaction.annotation(externalReload)
              ? []
              : transaction,
          ),
          EditorView.updateListener.of((update) => {
            const next = codeFindCount(update.state)
            setCount((was) =>
              was.total === next.total && was.current === next.current ? was : next,
            )
            if (update.selectionSet) {
              const { anchor, head } = update.state.selection.main
              memory.note(remote, path, { anchor, head })
              // A caret clears this file's report, never another's.
              if (focusState.current) publishCurrentSelection(update.view)
            }
            if (!update.docChanged) return
            setDisplayVersion((version) => version + 1)
            const source = update.state.doc.toString()
            mdxSourceChanged(update.view, source)
            if (isMdxPath(path)) setMdxOnly(mdxOnlySyntax(source))
            if (update.transactions.some((tr) => tr.annotation(externalReload))) return
            dirty.current = true
            window.clearTimeout(saveTimer.current)
            saveTimer.current = window.setTimeout(
              () => void save(update.view).catch(() => undefined),
              SAVE_DELAY_MS,
            )
          }),
        ],
      }),
    })
    viewRef.current = view
    setView(view)
    const scroller = view.scrollDOM
    if (spot !== undefined) {
      scroller.scrollTop = spot.scrollTop
      // Again once the editor has measured, should it not have yet.
      requestAnimationFrame(() => {
        scroller.scrollTop = spot.scrollTop
      })
    }
    const noteScroll = () => memory.note(remote, path, { scrollTop: scroller.scrollTop })
    scroller.addEventListener('scroll', noteScroll, { passive: true })
    // A rename, move, delete, vault switch or quit writes the edit first, to
    // the path it was typed at, broken syntax and all; ⌘S keeps the gate.
    const unregister = registerBuffer(
      () => write(view, false, true),
      () => save(view),
      (value) => {
        frozen.current = value
        setDisplayVersion((version) => version + 1)
        view.dispatch({
          effects: editable.reconfigure([
            EditorState.readOnly.of(value),
            EditorView.editable.of(!value),
          ]),
        })
      },
      { remote, path },
    )
    return () => {
      unregister()
      leaveWriter.current = null
      scroller.removeEventListener('scroll', noteScroll)
      // A closed editor leaves what it showed for `doc-changes.ts`.
      sawText(remote, path, view.state.doc.toString())
      if (dirty.current) void save(view).catch(() => undefined)
      view.destroy()
      viewRef.current = null
      setView(null)
      setFind(null)
    }
  }, [remote, path, memory, vim.extension, mdxSourceChanged, publishCurrentSelection])

  useEffect(() => {
    const wasVisible = visibility.current
    visibility.current = visible && sourceDisplayed
    if (wasVisible && !(visible && sourceDisplayed)) {
      const current = viewRef.current
      if (current !== null) {
        // Keep the last selected passage available when the agent becomes active.
        sawText(remote!, path, current.state.doc.toString())
        if (dirty.current) void leaveWriter.current?.(current).catch(() => undefined)
      }
    }
  }, [visible, sourceDisplayed, remote, path])

  useEffect(() => {
    focusState.current = focused
    if (focused && viewRef.current !== null) publishCurrentSelection(viewRef.current)
  }, [focused, path, publishCurrentSelection, view])

  // A change on disk comes back in, unless local edits are still pending.
  useEffect(() => {
    const view = viewRef.current
    if (view === null || text === lastText.current) return
    if (dirty.current) return
    lastText.current = text
    view.dispatch({
      changes: { from: 0, to: view.state.doc.length, insert: text },
      annotations: externalReload.of(true),
    })
  }, [text])

  const [pendingHeading, setPendingHeading] = useAtom(pendingHeadingAtom)
  useEffect(() => {
    if (
      !isMdxPath(path) ||
      !visible ||
      !sourceDisplayed ||
      !focused ||
      view === null ||
      pendingHeading?.path !== path
    )
      return
    const line = findHeadingLine(view.state.doc.toString(), pendingHeading.heading)
    if (line !== null) {
      view.dispatch({ selection: { anchor: view.state.doc.line(line).from }, scrollIntoView: true })
      view.focus()
    }
    setPendingHeading(null)
  }, [path, visible, sourceDisplayed, focused, view, pendingHeading, setPendingHeading])

  function openFind() {
    const current = viewRef.current
    if (current === null) return
    const { from, to } = current.state.selection.main
    const selected = current.state.sliceDoc(from, to)
    const text = from < to && !selected.includes('\n') ? selected : null
    setFind((was) => ({ token: (was?.token ?? 0) + 1, text }))
  }

  function handleFindKeyDown(event: React.KeyboardEvent<HTMLDivElement>) {
    const current = viewRef.current
    if (current === null) return
    const mod = event.metaKey || event.ctrlKey
    const key = event.key.toLowerCase()
    if (mod && !event.altKey && !event.shiftKey && key === 'f') {
      event.preventDefault()
      openFind()
    } else if (find !== null && mod && !event.altKey && key === 'g') {
      event.preventDefault()
      if (event.shiftKey) findPrevious(current)
      else findNext(current)
    } else if (find !== null && event.key === 'Escape' && current.hasFocus) {
      event.preventDefault()
      setFind(null)
    }
  }

  return (
    <div
      className="relative flex min-h-0 flex-1 flex-col"
      onKeyDownCapture={vim.onKeyDownCapture}
      onKeyDown={vim.onKeyDown}
    >
      {isMdxPath(path) ? (
        <div
          className="flex min-h-8 shrink-0 flex-wrap items-center gap-2 px-4 py-1 text-sm"
          hidden={previewRequested}
        >
          <span aria-live="polite">
            {mdx.state.kind === 'checking'
              ? 'Checking MDX…'
              : mdx.state.kind === 'clean'
                ? 'MDX syntax is valid'
                : mdx.state.kind === 'syntax-error'
                  ? `${mdx.state.diagnostics.length} MDX diagnostic${mdx.state.diagnostics.length === 1 ? '' : 's'}`
                  : `MDX diagnostics unavailable: ${mdx.state.kind === 'unavailable' ? mdx.state.message : ''}`}
          </span>
          {mdx.resources ? (
            <MdxResourcesControl resources={mdx.resources} onRun={mdx.retry} />
          ) : null}
          <MdxDowngradeButton
            path={path}
            syntax={mdxOnly}
            source={() => viewRef.current?.state.doc.toString() ?? null}
          />
        </div>
      ) : null}
      {view && find && sourceDisplayed ? (
        <div className="absolute top-2 right-4 z-40">
          <CodeFindBar view={view} request={find} count={count} onClose={() => setFind(null)} />
        </div>
      ) : null}
      <div
        ref={hostRef}
        data-file-editor={path}
        hidden={previewRequested}
        className="min-h-0 flex-1 overflow-auto px-2 py-2 sm:px-4 [&_.cm-editor]:h-full [&_.cm-editor]:outline-none"
      />
      {isMdxPath(path) ? (
        <div
          ref={previewHost}
          data-mdx-preview={path}
          className="relative min-h-0 flex-1"
          hidden={!previewRequested}
        >
          <MdxPreview state={mdx.preview} onEdit={onEditSource} onRetry={mdx.retry} />
        </div>
      ) : null}
    </div>
  )
}

function TextFileView({
  path,
  visible = true,
  focused = true,
}: {
  path: string
  visible?: boolean
  focused?: boolean
}) {
  const remote = useAtomValue(activeRemoteAtom)
  const vimEnabled = useAtomValue(vimCodeEditingAtom)
  const meta = useAtomValue(snapshotAtom).files.find((file) => file.path === path)
  const mtime = meta?.updatedAt
  const refreshToken = fileRefreshToken(meta)
  const [load, setLoad] = useState<Load>({ kind: 'loading' })
  const [sourceRevision, setSourceRevision] = useState(0)
  const [attempt, setAttempt] = useState(0)
  const [saveState, setSaveState] = useState<SaveState>('saved')
  const [vimMode, setVimMode] = useState('')
  const [mode, setMode] = useState(() => initialFileMode(path))
  const [mdxMode, setMdxMode] = useState<'source' | 'preview'>('source')
  const pendingHeading = useAtomValue(pendingHeadingAtom)
  useEffect(() => {
    if (isMdxPath(path) && visible && focused && pendingHeading?.path === path) {
      setMdxMode('source')
    }
  }, [path, visible, focused, pendingHeading])
  const renders = initialFileMode(path) === 'rendered'
  const [mdxTrust, setMdxTrust] = useState<{ context: string | null; trusted: boolean }>({
    context: null,
    trusted: false,
  })
  const setMdxTrustSnapshot = useCallback((context: string | null, trusted: boolean) => {
    setMdxTrust({ context, trusted })
  }, [])
  const writeGeneration = useRef(0)
  const observedFile = useRef({ remote, path, mtime, refreshToken })

  useEffect(() => {
    if (remote === null) return
    let live = true
    setLoad({ kind: 'loading' })
    trpc.notes.read
      .query({ remote, path })
      .then((text) => {
        if (!live) return
        setLoad({ kind: 'ready', text })
        setSourceRevision((revision) => revision + 1)
      })
      .catch(
        (err: unknown) =>
          live &&
          setLoad({
            kind: 'error',
            message: err instanceof Error ? err.message : String(err),
          }),
      )
    return () => {
      live = false
    }
  }, [remote, path, attempt])

  // A change on disk (a pull, the agent) is read back in; the editor decides
  // whether its pending edits keep it out.
  const ready = load.kind === 'ready'
  useEffect(() => {
    const previous = observedFile.current
    if (
      !ready ||
      remote === null ||
      mtime === undefined ||
      (previous.remote === remote &&
        previous.path === path &&
        previous.refreshToken === refreshToken)
    )
      return
    observedFile.current = { remote, path, mtime, refreshToken }
    let live = true
    const generation = writeGeneration.current
    trpc.notes.read
      .query({ remote, path })
      .then(
        (text) =>
          live &&
          generation === writeGeneration.current &&
          (() => {
            setLoad((current) =>
              current.kind === 'ready' && current.text === text ? current : { kind: 'ready', text },
            )
            setSourceRevision((revision) => revision + 1)
          })(),
      )
      .catch(() => undefined)
    return () => {
      live = false
    }
    // Reconsider a file version skipped while the initial read was pending.
  }, [refreshToken, remote, path, ready, mtime])

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <FileHeader
        path={path}
        saveState={ready ? saveState : undefined}
        editorMode={mode === 'source' && vimMode ? vimMode : undefined}
        actions={
          <>
            {renders ? <SourceToggle mode={mode} onModeChange={setMode} /> : null}
            <FileHistoryButton path={path} visible={visible} />
          </>
        }
      />
      {isMdxPath(path) ? (
        <Tabs value={mdxMode} onValueChange={(value) => setMdxMode(value as 'source' | 'preview')}>
          <TabsList className="shrink-0">
            <TabsTrigger value="source">Source</TabsTrigger>
            <TabsTrigger value="preview">Preview</TabsTrigger>
          </TabsList>
        </Tabs>
      ) : null}
      {/\.mdx$/i.test(path) && remote !== null ? (
        <div data-testid="mdx-trust-region" className="min-w-0 shrink-0 border-b px-4 py-2">
          <MdxTrustControl
            remote={remote}
            path={path}
            visible={visible}
            focused={focused}
            onTrustContextChange={setMdxTrustSnapshot}
          />
        </div>
      ) : null}
      {mode === 'rendered' ? <HtmlPage path={path} version={refreshToken} /> : null}
      <div className="flex min-h-0 flex-1 flex-col" hidden={mode === 'rendered'}>
        {load.kind === 'error' ? (
          <ErrorState
            title="This file could not be opened"
            message={load.message}
            onRetry={() => setAttempt((n) => n + 1)}
          />
        ) : load.kind === 'loading' ? (
          <FileLoading label="Loading file" />
        ) : (
          <TextEditor
            path={path}
            text={load.text}
            onSaved={(text) => {
              // A read begun before this write cannot replace its durable result.
              writeGeneration.current++
              setLoad({ kind: 'ready', text })
              setSourceRevision((revision) => revision + 1)
            }}
            onSaveState={setSaveState}
            vimEnabled={vimEnabled}
            onVimModeChange={setVimMode}
            visible={visible}
            sourceDisplayed={mode === 'source' && (!isMdxPath(path) || mdxMode === 'source')}
            focused={focused && mode === 'source' && (!isMdxPath(path) || mdxMode === 'source')}
            mdxTrustContext={mdxTrust.context}
            mdxTrusted={mdxTrust.trusted}
            sourceRevision={sourceRevision}
            previewRequested={isMdxPath(path) && mdxMode === 'preview' && visible}
            onEditSource={() => setMdxMode('source')}
          />
        )}
      </div>
    </div>
  )
}

function ImageFileView({ path }: { path: string }) {
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <FileHeader path={path} />
      <div className="flex min-h-0 flex-1 items-center justify-center p-6">
        <img
          src={vaultAssetUrl(path)}
          alt={basename(path)}
          className="max-h-full max-w-full rounded-md object-contain outline-1 -outline-offset-1 outline-black/10 dark:outline-white/10"
        />
      </div>
    </div>
  )
}

/** A rich format nothing here renders, an office document or a PDF with its
 *  plugin off. It stays in the vault and syncs; there is deliberately no
 *  "open elsewhere", so the file is not edited outside the vault's history. */
function UnviewableFile({ path }: { path: string }) {
  const kind = fileKind(path)
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <FileHeader path={path} />
      <EmptyState
        icon={FileTextIcon}
        title={basename(path)}
        description={
          kind === 'pdf'
            ? 'Turn on the PDF plugin in Settings to read PDFs here.'
            : readableDoc(path) !== null
              ? 'Turn on Read all the things in Settings to read this here.'
              : "Holi can't show this kind of document yet. It stays in the vault and syncs."
        }
      />
    </div>
  )
}

export function FileView({
  path,
  visible = true,
  focused = visible,
}: {
  path: string
  visible?: boolean
  focused?: boolean
}) {
  const claims = useAtomValue(claimsAtom)
  const remote = useAtomValue(activeRemoteAtom)
  const isMdxSource = isMdxPath(path)
  const Claimed = isMdxSource
    ? undefined
    : claims.find((claim) => claim.view !== undefined && claim.match(path))?.view
  if (Claimed !== undefined) return <Claimed path={path} visible={visible} focused={focused} />

  if (isMdxSource)
    return (
      <TextFileView key={remote + ':' + path} path={path} visible={visible} focused={focused} />
    )
  const kind = fileKind(path)
  if (kind === 'image') return <ImageFileView key={path} path={path} />
  if (kind === 'doc' || kind === 'pdf') return <UnviewableFile path={path} />
  return <TextFileView key={remote + ':' + path} path={path} visible={visible} focused={focused} />
}
