import { useEffect, useState } from 'react'
import { useAtomValue, useStore } from 'jotai'

import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import { EmptyState, ErrorState } from '@/composites/empty-state'
import { trpc } from '@/lib/trpc'
import { activeRemoteAtom, activeRemoteRevisionValueAtom } from '@/state/vaults'

import { shortSha } from './commit-format'
import type { FileCommit } from './use-file-history'
import { TextDiff, fileDiffLabel } from './text-diff'

const REASONS: Record<string, string> = {
  missing: 'The file or commit is no longer available.',
  unsupported: 'This file cannot be compared as text.',
  limit: 'This file is too large to compare.',
  error: 'The revisions could not be read.',
  stale: 'The active vault changed before the comparison finished.',
}

type Load =
  | { key: string; kind: 'loading' }
  | { key: string; kind: 'error'; message: string }
  | { key: string; kind: 'unavailable'; message: string }
  | { key: string; kind: 'ready'; before: string; after: string }

export function CompareView({
  path,
  after,
  commits,
}: {
  path: string
  /** The exact full object id of the opened commit; this is always To. */
  after: string
  commits: readonly FileCommit[]
}) {
  const remote = useAtomValue(activeRemoteAtom)
  const revision = useAtomValue(activeRemoteRevisionValueAtom)
  const store = useStore()
  const [fromOpen, setFromOpen] = useState(false)
  const [before, setBefore] = useState('')
  const [load, setLoad] = useState<Load | null>(null)
  const [attempt, setAttempt] = useState(0)
  const key = `${remote ?? ''}\0${revision}\0${path}\0${before}\0${after}`

  useEffect(() => {
    if (!before) {
      setLoad(null)
      return
    }
    let live = true
    const current = () =>
      live &&
      store.get(activeRemoteAtom) === remote &&
      store.get(activeRemoteRevisionValueAtom) === revision
    setLoad({ key, kind: 'loading' })
    if (remote === null) {
      setLoad({ key, kind: 'unavailable', message: 'Open a vault to compare revisions.' })
      return () => {
        live = false
      }
    }
    void trpc.history.compareRevisions
      .query({ remote, path, before, after })
      .then((result) => {
        if (!current()) return
        if (result.kind === 'unavailable') {
          const message = REASONS[result.reason] ?? 'This comparison is unavailable.'
          if (result.reason === 'error' || result.reason === 'stale') {
            setLoad({ key, kind: 'error', message })
          } else {
            setLoad({ key, kind: 'unavailable', message })
          }
        } else {
          setLoad({ key, kind: 'ready', before: result.before, after: result.after })
        }
      })
      .catch((error: unknown) => {
        if (current())
          setLoad({
            key,
            kind: 'error',
            message: error instanceof Error ? error.message : String(error),
          })
      })
    return () => {
      live = false
    }
  }, [remote, revision, path, before, after, key, attempt, store])

  const currentLoad = load?.key === key ? load : null
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-muted-foreground text-sm">From</span>
        <Select open={fromOpen} onOpenChange={setFromOpen} value={before} onValueChange={setBefore}>
          <SelectTrigger size="sm" aria-label="From revision">
            <SelectValue placeholder="Choose a commit" />
          </SelectTrigger>
          <SelectContent>
            {commits.map((commit) => (
              <SelectItem key={commit.sha} value={commit.sha}>
                {shortSha(commit.sha)} · {commit.subject}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <span className="text-muted-foreground text-sm">
          To <span className="font-mono">{shortSha(after)}</span>
        </span>
      </div>
      {!before ? (
        <EmptyState
          title="Choose a revision to compare"
          description="Select a commit above to compare it with the opened commit."
          action={{ label: 'Choose a revision', onClick: () => setFromOpen(true) }}
        />
      ) : currentLoad === null || currentLoad.kind === 'loading' ? (
        <div className="flex flex-col gap-2.5 py-2" role="status" aria-label="Loading comparison">
          <Skeleton className="h-4 w-1/2" />
          <Skeleton className="h-4 w-3/4" />
          <Skeleton className="h-4 w-2/5" />
        </div>
      ) : currentLoad.kind === 'error' ? (
        <ErrorState
          title="The revisions could not be compared"
          message={currentLoad.message}
          onRetry={() => setAttempt((value) => value + 1)}
        />
      ) : currentLoad.kind === 'unavailable' ? (
        <EmptyState
          title="Comparison unavailable"
          description={currentLoad.message}
          action={{ label: 'Choose another revision', onClick: () => setFromOpen(true) }}
        />
      ) : (
        <TextDiff
          path={path}
          before={currentLoad.before}
          after={currentLoad.after}
          label={fileDiffLabel(path)}
          summary={`lines between ${shortSha(before)} and ${shortSha(after)}`}
        />
      )}
    </div>
  )
}
