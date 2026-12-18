import { useAtomValue, useStore } from 'jotai'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { pluginServerOrigin, servedFile } from '@holi/shared'
import {
  activeRemoteAtom,
  activeRemoteRevisionValueAtom,
  cn,
  registerHostHintAdapter,
  vimCodeEditingAtom,
} from '@/plugin-api'
import { communityFramePaneFocused, createCommunityHintAdapter } from './community-hints'
import { Button } from '@/components/ui/button'
import { communityCap } from './community-cap'
import { useRenderedSource } from './use-rendered-source'
import {
  refreshRows,
  rowsAtom,
  rowsErrorAtom,
  serversAtom,
  servingRow,
  type PluginRow,
  type ServerState,
} from './state'

type Phase =
  | { kind: 'starting' }
  | {
      kind: 'running'
      port: number
      lease: string
      remote: string
      remoteRevision: number
      target: { kind: 'file'; path: string } | { kind: 'sidebar'; id: string }
      rowId: string
      rowIdentity: string
      attempt: number
    }
  | { kind: 'failed'; message: string }
  | { kind: 'unavailable' }

export function PluginFrame({
  path,
  sidebarId,
  visible,
}: {
  path?: string
  sidebarId?: string
  visible?: boolean
}): React.JSX.Element {
  const remote = useAtomValue(activeRemoteAtom)
  const rows = useAtomValue(rowsAtom)
  const remoteRevision = useAtomValue(activeRemoteRevisionValueAtom)
  const vimEnabled = useAtomValue(vimCodeEditingAtom)
  const rowsError = useAtomValue(rowsErrorAtom)
  const store = useStore()
  const target = useMemo(
    () =>
      sidebarId === undefined
        ? { kind: 'file' as const, path: path! }
        : { kind: 'sidebar' as const, id: sidebarId },
    [path, sidebarId],
  )
  const targetKey = target.kind === 'file' ? target.path : `\0sidebar\0${target.id}`
  const server: ServerState | undefined = useAtomValue(serversAtom)[targetKey]
  const currentRows = rows?.remote === remote ? rows.rows : []
  const row =
    target.kind === 'sidebar'
      ? (currentRows.find((item) => item.id === target.id && item.running) ?? null)
      : servingRow(currentRows, target.path)
  const unavailableRow =
    row === null
      ? target.kind === 'sidebar'
        ? (currentRows.find((item) => item.id === target.id) ?? null)
        : (currentRows.find((item) => servedFile(item, target.path) !== null) ?? null)
      : null
  const rowId = row?.id
  const rowIdentity = JSON.stringify([
    row?.pin,
    row?.install,
    row?.setup,
    row?.status,
    row?.on,
    row?.running,
  ])
  const eligible =
    remote !== null && row !== null && row.on && row.running && row.status === 'ready'
  const [phase, setPhase] = useState<Phase>({ kind: 'starting' })
  const [attempt, setAttempt] = useState(0)
  const [loadedKey, setLoadedKey] = useState<string | null>(null)
  const [frame, setFrame] = useState<HTMLIFrameElement | null>(null)
  const [focusEpoch, setFocusEpoch] = useState(0)
  const [documentGeneration, setDocumentGeneration] = useState(0)
  const adapterRef = useRef<ReturnType<typeof createCommunityHintAdapter> | null>(null)

  const running =
    phase.kind === 'running' &&
    phase.remote === remote &&
    phase.remoteRevision === remoteRevision &&
    JSON.stringify(phase.target) === JSON.stringify(target) &&
    phase.rowId === row?.id &&
    phase.rowIdentity === rowIdentity &&
    phase.attempt === attempt
      ? phase
      : null
  const documentKey = running
    ? `${running.port}:${running.lease}:${attempt}:${remoteRevision}`
    : null
  const loaded = documentKey !== null && loadedKey === documentKey

  useLayoutEffect(() => {
    const onFocusChange = () => setFocusEpoch((epoch) => epoch + 1)
    window.addEventListener('focusin', onFocusChange, true)
    window.addEventListener('blur', onFocusChange)
    return () => {
      window.removeEventListener('focusin', onFocusChange, true)
      window.removeEventListener('blur', onFocusChange)
    }
  }, [])

  useLayoutEffect(() => {
    if (
      !frame ||
      !loaded ||
      !vimEnabled ||
      visible === false ||
      !running ||
      !remote ||
      !communityFramePaneFocused(frame)
    )
      return
    const adapter = createCommunityHintAdapter(frame)
    adapterRef.current = adapter
    adapter.capture?.()
    const unregister = registerHostHintAdapter(frame, adapter)
    return () => {
      adapter.invalidate?.()
      unregister()
      if (adapterRef.current === adapter) adapterRef.current = null
    }
  }, [
    frame,
    loaded,
    vimEnabled,
    visible,
    running,
    remote,
    path,
    remoteRevision,
    focusEpoch,
    documentGeneration,
  ])

  useEffect(() => {
    if (remote === null || !eligible || rowId === undefined) {
      setPhase({ kind: 'unavailable' })
      setLoadedKey(null)
      return
    }
    let live = true
    setPhase({ kind: 'starting' })
    setLoadedKey(null)
    const acquired =
      target.kind === 'file'
        ? communityCap.acquire(remote, { path: target.path })
        : communityCap.sidebarAcquire(remote, { id: target.id })
    acquired.then(
      ({ port, lease }) =>
        live &&
        setPhase({
          kind: 'running',
          port,
          lease,
          remote,
          remoteRevision,
          target,
          rowId,
          rowIdentity,
          attempt,
        }),
      (err: unknown) =>
        live &&
        setPhase({ kind: 'failed', message: err instanceof Error ? err.message : String(err) }),
    )
    return () => {
      live = false
      void acquired
        .then(({ lease }) => communityCap.release(remote, { lease }))
        .catch(() => undefined)
    }
  }, [remote, target, attempt, eligible, rowId, rowIdentity, remoteRevision])

  const exited = server?.state === 'exited' ? server : null
  useRenderedSource({
    frame,
    origin: running ? pluginServerOrigin(running.port) : null,
    lease: running?.lease ?? null,
    entry: target.kind === 'file' && row ? servedFile(row, target.path) : null,
    targetPath: target.kind === 'file' ? target.path : null,
    displayed: visible === true && eligible && running !== null && exited === null && loaded,
    frameGeneration: documentGeneration + 1,
    version: rows,
  })
  const name = row?.name ?? unavailableRow?.name ?? 'The plugin'
  const log = server?.log ?? []

  if (eligible && running !== null && exited === null) {
    return (
      <iframe
        ref={setFrame}
        key={documentKey!}
        src={`${pluginServerOrigin(running.port)}/`}
        aria-label={`${name}: ${target.kind === 'file' ? target.path : 'sidebar'}`}
        inert={visible === false}
        sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-modals allow-downloads"
        allow="fullscreen; clipboard-read; clipboard-write"
        onError={() => {
          setLoadedKey(null)
          setPhase({ kind: 'failed', message: 'The plugin frame could not load.' })
        }}
        onLoad={() => {
          adapterRef.current?.invalidate?.()
          setDocumentGeneration((generation) => generation + 1)
          setLoadedKey(documentKey)
        }}
        className={cn('size-full border-0', loaded ? 'motion-in-fade' : 'opacity-0')}
      />
    )
  }

  const stopped = eligible
    ? phase.kind === 'failed'
      ? phase.message
      : (exited?.message ?? null)
    : null
  return (
    <div className="flex h-full min-h-0 flex-col gap-3 p-6">
      <div className="flex items-center justify-between gap-3">
        <p className="type-caption">
          {!eligible ? (
            <>
              {unavailableReason(unavailableRow)} Check Settings → Plugins to restore access, then
              check again.
            </>
          ) : stopped === null ? (
            <>
              Starting <span className="text-foreground">{name}</span> for{' '}
              <span className="font-mono">{target.kind === 'file' ? target.path : 'sidebar'}</span>…
            </>
          ) : (
            <>
              <span className="text-foreground">{name}</span> stopped: {stopped}
            </>
          )}
        </p>
        {!eligible ? (
          <Button
            type="button"
            size="xs"
            variant="secondary"
            onClick={() => {
              if (remote !== null) void refreshRows(remote, store)
            }}
          >
            Check again
          </Button>
        ) : stopped !== null ? (
          <Button
            type="button"
            size="xs"
            variant="secondary"
            onClick={() => setAttempt((n) => n + 1)}
          >
            Start again
          </Button>
        ) : null}
      </div>
      {!eligible && rowsError !== null && (
        <p role="alert" className="type-label">
          Could not check plugins: {rowsError}. Try Check again.
        </p>
      )}
      {log.length > 0 && (
        <pre className="min-h-0 flex-1 overflow-auto whitespace-pre-wrap rounded-md bg-muted p-3 font-mono type-caption leading-relaxed">
          {log.join('\n')}
        </pre>
      )}
    </div>
  )
}

function unavailableReason(row: PluginRow | null): string {
  if (row === null) return 'No installed or pinned plugin claims this file.'
  if (!row.on) return `${row.name} is turned off in this vault.`
  const reasons: Record<PluginRow['status'], string> = {
    'not-installed': 'is not installed on this machine',
    'pin-differs': 'needs the version pinned by this vault',
    'needs-consent': 'needs permission to run this version',
    'needs-setup': 'needs setup',
    'setup-failed': 'could not finish setup',
    ready: 'is not running',
  }
  return `${row.name} ${reasons[row.status]}.`
}
