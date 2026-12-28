import { useAtom, useAtomValue, useSetAtom } from 'jotai'
import { atomWithStorage } from 'jotai/utils'
import { useEffect, useState } from 'react'
import { cn, DiffView, useAck } from '@/plugin-api'
import {
  reviewTurnAtom,
  loadTurnDiffAtom,
  loadTurnFilesAtom,
  revertFileAtom,
  selectedTurnPathAtom,
  selectedTurnPartAtom,
  turnDiffAtom,
  turnFilesAtom,
  turnReviewOpenAtom,
  type TurnFile,
} from './state/turns'
import { DrawerShell, DrawerTitle } from '@/composites/drawer-shell'
import { EmptyState, LoadingRows } from '@/composites/empty-state'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'

const when = (iso: string) =>
  new Date(iso).toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  })

const basename = (path: string): string => path.slice(path.lastIndexOf('/') + 1)
const folder = (path: string): string => path.slice(0, Math.max(0, path.lastIndexOf('/')))

const DRAWER_ID = 'turn-review'

const drawerWidthsAtom = atomWithStorage<Record<string, number>>('holi:drawerWidths', {})

export function TurnReview(): React.JSX.Element | null {
  const open = useAtomValue(turnReviewOpenAtom)
  const [widths, setWidths] = useAtom(drawerWidthsAtom)
  const turn = useAtomValue(reviewTurnAtom)
  const files = useAtomValue(turnFilesAtom)
  const diff = useAtomValue(turnDiffAtom)
  const part = useAtomValue(selectedTurnPartAtom)
  const selected = useAtomValue(selectedTurnPathAtom)
  const loadFiles = useSetAtom(loadTurnFilesAtom)
  const loadDiff = useSetAtom(loadTurnDiffAtom)
  const revert = useSetAtom(revertFileAtom)
  const setOpen = useSetAtom(turnReviewOpenAtom)
  const [resolved, setResolved] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (open && turn !== null) void loadFiles()
  }, [open, turn, loadFiles])

  useEffect(() => {
    setResolved(null)
    setError(null)
  }, [turn, selected, part])

  const { ref: keepRef, ack } = useAck<HTMLButtonElement>()

  const shown = open && turn !== null
  const renamed =
    diff?.binary &&
    files.some(
      (file) => file.path === selected && file.part === part && file.status.startsWith('R'),
    )

  const guard = (fn: () => Promise<unknown>) => async () => {
    setBusy(true)
    setError(null)
    try {
      await fn()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  const onKeep = guard(async () => {
    if (selected === null || diff === null || renamed) return
    if (diff.binary) {
      await revert({ path: selected, binary: true, base: diff.after, restore: diff.before })
      return
    }
    if (resolved === null) return
    await revert({ path: selected, text: resolved, base: diff.after })
    setResolved(null)
  })

  const row = (file: TurnFile) => {
    return (
      <Button
        variant="ghost"
        aria-label={`${file.path}${file.part === undefined ? '' : `, part ${file.part}`}, +${file.added} −${file.removed}`}
        onClick={() => void loadDiff(file)}
        className={cn(
          'h-auto w-full min-w-0 justify-between text-left text-xs font-normal',
          selected === file.path && part === file.part
            ? 'bg-accent text-foreground'
            : 'text-muted-foreground',
        )}
      >
        <span className="flex w-full min-w-0 items-baseline justify-between gap-2 py-1">
          <span className="flex min-w-0 flex-1 items-baseline gap-1.5">
            <span className="shrink-0 truncate text-foreground">
              {basename(file.path)}
              {file.part === undefined ? '' : ` · Part ${file.part}`}
            </span>
            {folder(file.path) !== '' && (
              <span className="min-w-0 truncate text-muted-foreground">{folder(file.path)}</span>
            )}
          </span>
          <span className="shrink-0 font-mono text-xs tabular-nums">
            <span className="text-diff-added-foreground">+{file.added}</span>{' '}
            <span className="text-diff-removed-foreground">−{file.removed}</span>
          </span>
        </span>
      </Button>
    )
  }
  const tipped = (file: TurnFile) => (
    <Tooltip key={`${file.path}:${file.part ?? 0}`}>
      <TooltipTrigger asChild>{row(file)}</TooltipTrigger>
      <TooltipContent side="bottom">{file.path}</TooltipContent>
    </Tooltip>
  )

  return (
    <DrawerShell
      id={DRAWER_ID}
      width={widths[DRAWER_ID]}
      onWidthChange={(px) => setWidths((prev) => ({ ...prev, [DRAWER_ID]: px }))}
      side="right"
      open={shown}
      label="Last turn"
      header={
        <DrawerTitle title="Last turn" subtitle={turn === null ? undefined : when(turn.at)} />
      }
      onClose={() => setOpen(false)}
    >
      {turn !== null && (
        <>
          <div className="max-h-56 shrink-0 overflow-y-auto border-b border-divider p-2">
            {files.length === 0 ? (
              <EmptyState
                title="This turn’s history is gone"
                description="The commits it recorded are no longer in the vault, so there is nothing left to compare."
              />
            ) : (
              files.map(tipped)
            )}
          </div>

          <div className="min-h-0 flex-1 overflow-hidden">
            {selected === null ? (
              <EmptyState title="Pick a file to see what changed" />
            ) : diff === null ? (
              <LoadingRows label="Loading the change" lines={3} />
            ) : renamed ? (
              <EmptyState title="Renamed file" description="Undo the rename in the file tree." />
            ) : diff.binary ? (
              <EmptyState title="Binary file" description="Only the whole file can be restored." />
            ) : (
              <DiffView before={diff.before} after={diff.after} onResolve={setResolved} />
            )}
          </div>

          {error !== null && (
            <p role="alert" className="px-4 pb-1 text-xs text-pretty text-destructive">
              {error}
            </p>
          )}
          {!renamed && (
            <div className="border-t border-divider p-2">
              <Button
                ref={keepRef}
                variant="secondary"
                size="sm"
                disabled={busy || diff === null || (!diff.binary && resolved === null)}
                onClick={() => {
                  ack('bloom')
                  void onKeep()
                }}
                className="w-full"
              >
                {diff?.binary
                  ? diff.before === null
                    ? 'Remove added file'
                    : 'Restore previous file'
                  : 'Keep this resolution'}
              </Button>
            </div>
          )}
        </>
      )}
    </DrawerShell>
  )
}
