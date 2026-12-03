/**
 * A file's history, after GitHub's commits page: the commits grouped under
 * their day on a timeline, filtered by who and by when. A row opens what
 * the commit changed in the file; its buttons copy the sha, open the change,
 * or show the file as that commit left it. A folder's history (a vault app's
 * bundle) is every commit under it, and a commit shows the changes to each
 * of its files there; a folder has no "file at this commit".
 */
import { useEffect, useState } from 'react'
import { useAtomValue } from 'jotai'
import {
  ArrowLeftIcon,
  CalendarIcon,
  CodeIcon,
  CopyIcon,
  FileDiffIcon,
  GitCommitHorizontalIcon,
  HistoryIcon,
  UsersIcon,
} from 'lucide-react'
import { toast } from 'sonner'

import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'

import {
  commitAuthors,
  filterCommits,
  groupByDay,
  PERIOD_LABEL,
  PERIODS,
  type Period,
} from './commit-groups'
import { CommitView, FolderCommitView } from './commit-view'
import { CompareView } from './compare-view'
import { activeRemoteRevisionValueAtom, snapshotAtom } from '@/state/vaults'
import { initials, shortSha } from './commit-format'
import { authorFor, type FileAuthor, type FileCommit, type FileHistory } from './use-file-history'
import { EmptyState, ErrorState } from '@/composites/empty-state'
import { trpc } from '@/lib/trpc'

const ALL_USERS = '__all__'

const ON_DAY = new Intl.DateTimeFormat('en-US', {
  month: 'short',
  day: 'numeric',
})

type Detail = { commit: FileCommit; show: 'diff' | 'file' | 'compare' } | null

export function HistoryDialog({
  path,
  history,
  authors,
  onRetry,
  open,
  onOpenChange,
  sha,
}: {
  path: string
  history: FileHistory
  authors: readonly FileAuthor[]
  onRetry: () => void
  open: boolean
  onOpenChange: (open: boolean) => void
  /** A commit to open on, by its sha or a prefix of it: the dialog shows its
   *  changes once the list has it, until something else is picked. */
  sha?: string
}) {
  const [author, setAuthor] = useState<string | null>(null)
  const [period, setPeriod] = useState<Period>('all')
  const [picked, setPicked] = useState<Detail>(null)
  const [opening, setOpening] = useState<string | null>(sha ?? null)
  // Each opening starts on `sha` again: the dialog stays mounted between them.
  const [openedFor, setOpenedFor] = useState({ open, sha })
  const [target, setTarget] = useState<
    | { key: string; kind: 'loading' }
    | { key: string; kind: 'error'; message: string }
    | { key: string; kind: 'ready'; commit: FileCommit }
    | { key: string; kind: 'unavailable' }
    | null
  >(null)
  const [targetAttempt, setTargetAttempt] = useState(0)
  if (openedFor.open !== open || openedFor.sha !== sha) {
    setOpenedFor({ open, sha })
    if (open) {
      setOpening(sha ?? null)
      setPicked(null)
      setTarget(null)
    }
  }
  const named =
    opening !== null && history.kind === 'ready'
      ? history.commits.find((c) => c.sha === opening || c.sha.startsWith(opening))
      : undefined
  const targetKey = opening === null ? null : `${path}:${opening}`
  useEffect(() => {
    if (
      !open ||
      targetKey === null ||
      opening === null ||
      named !== undefined ||
      history.kind !== 'ready'
    )
      return
    let live = true
    setTarget({ key: targetKey, kind: 'loading' })
    trpc.history.commit
      .query({ sha: opening })
      .then((commit) => {
        if (live)
          setTarget(
            commit
              ? { key: targetKey, kind: 'ready', commit }
              : { key: targetKey, kind: 'unavailable' },
          )
      })
      .catch((err: unknown) => {
        if (live)
          setTarget({
            key: targetKey,
            kind: 'error',
            message: err instanceof Error ? err.message : String(err),
          })
      })
    return () => {
      live = false
    }
  }, [open, targetKey, opening, named, history.kind, targetAttempt])
  const exactTarget = targetKey !== null && target?.key === targetKey ? target : null
  const namedCommit = named ?? (exactTarget?.kind === 'ready' ? exactTarget.commit : undefined)
  const detail: Detail =
    picked ?? (namedCommit === undefined ? null : { commit: namedCommit, show: 'diff' })
  const setDetail = (next: Detail) => {
    setOpening(null)
    setPicked(next)
  }
  const segments = path.split('/')
  const folder = useAtomValue(snapshotAtom).dirs.includes(path)
  const vaultRevision = useAtomValue(activeRemoteRevisionValueAtom)

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) setDetail(null)
        onOpenChange(next)
      }}
    >
      <DialogContent size="nav">
        <DialogHeader>
          <DialogTitle>{detail === null ? 'Commits' : detail.commit.subject}</DialogTitle>
          <DialogDescription>
            <span className="flex flex-wrap items-center gap-x-1">
              {detail === null ? (
                <>
                  History for{' '}
                  {segments.map((segment, index) => (
                    <span key={index} className="flex items-center gap-x-1">
                      {index > 0 ? <span aria-hidden="true">/</span> : null}
                      <span
                        className={
                          index === segments.length - 1 ? 'text-foreground font-medium' : undefined
                        }
                      >
                        {segment}
                      </span>
                    </span>
                  ))}
                </>
              ) : (
                <>
                  {detail.commit.author} committed on {ON_DAY.format(new Date(detail.commit.date))}{' '}
                  · <span className="font-mono">{shortSha(detail.commit.sha)}</span>
                </>
              )}
            </span>
          </DialogDescription>
        </DialogHeader>
        <DialogBody>
          {detail !== null ? (
            // A grid item sizes to its content by default; min-w-0 lets the
            // code scroll inside the dialog instead of widening it.
            <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-3">
              <div className="flex flex-wrap items-center gap-2">
                <Button variant="outline" size="sm" onClick={() => setDetail(null)}>
                  <ArrowLeftIcon data-icon="inline-start" aria-hidden="true" />
                  All commits
                </Button>
                {folder ? null : (
                  <>
                    <Button
                      variant={detail.show === 'diff' ? 'secondary' : 'ghost'}
                      size="sm"
                      aria-pressed={detail.show === 'diff'}
                      onClick={() => setDetail({ ...detail, show: 'diff' })}
                    >
                      <FileDiffIcon data-icon="inline-start" aria-hidden="true" />
                      Changes
                    </Button>
                    <Button
                      variant={detail.show === 'file' ? 'secondary' : 'ghost'}
                      size="sm"
                      aria-pressed={detail.show === 'file'}
                      onClick={() => setDetail({ ...detail, show: 'file' })}
                    >
                      <CodeIcon data-icon="inline-start" aria-hidden="true" />
                      File at this commit
                    </Button>
                    <Button
                      variant={detail.show === 'compare' ? 'secondary' : 'ghost'}
                      size="sm"
                      aria-pressed={detail.show === 'compare'}
                      onClick={() => setDetail({ ...detail, show: 'compare' })}
                    >
                      <FileDiffIcon data-icon="inline-start" aria-hidden="true" />
                      Compare revisions
                    </Button>
                  </>
                )}
              </div>
              <div className="min-h-0 min-w-0 flex-1 overflow-auto">
                {folder ? (
                  <FolderCommitView key={detail.commit.sha} folder={path} sha={detail.commit.sha} />
                ) : detail.show === 'compare' ? (
                  <CompareView
                    key={`${path}:${detail.commit.sha}:${vaultRevision}`}
                    path={path}
                    after={detail.commit.sha}
                    commits={history.kind === 'ready' ? history.commits : []}
                  />
                ) : (
                  <CommitView
                    key={`${detail.commit.sha}:${detail.show}`}
                    path={path}
                    sha={detail.commit.sha}
                    show={detail.show}
                  />
                )}
              </div>
            </div>
          ) : opening !== null && history.kind === 'ready' && named === undefined ? (
            <div className="flex min-h-0 flex-col gap-3">
              <Button variant="outline" size="sm" onClick={() => setDetail(null)}>
                <ArrowLeftIcon data-icon="inline-start" aria-hidden="true" />
                All commits
              </Button>
              {exactTarget === null || exactTarget.kind === 'loading' ? (
                <div
                  className="flex flex-col gap-2.5 py-2"
                  role="status"
                  aria-label="Loading the commit"
                >
                  <Skeleton className="h-4 w-1/2" />
                  <Skeleton className="h-4 w-3/4" />
                  <Skeleton className="h-4 w-2/5" />
                </div>
              ) : exactTarget.kind === 'error' ? (
                <ErrorState
                  title="This commit could not be read"
                  message={exactTarget.message}
                  onRetry={() => setTargetAttempt((n) => n + 1)}
                />
              ) : (
                <EmptyState title="This commit is no longer available." />
              )}
            </div>
          ) : (
            <CommitList
              history={history}
              authors={authors}
              author={author}
              period={period}
              onAuthor={setAuthor}
              onPeriod={setPeriod}
              onRetry={onRetry}
              folder={folder}
              onOpen={(commit, show) => setDetail({ commit, show })}
            />
          )}
        </DialogBody>
      </DialogContent>
    </Dialog>
  )
}

function CommitList({
  history,
  authors,
  author,
  period,
  onAuthor,
  onPeriod,
  onRetry,
  folder,
  onOpen,
}: {
  history: FileHistory
  authors: readonly FileAuthor[]
  author: string | null
  period: Period
  onAuthor: (author: string | null) => void
  onPeriod: (period: Period) => void
  onRetry: () => void
  folder: boolean
  onOpen: (commit: FileCommit, show: 'diff' | 'file') => void
}) {
  if (history.kind === 'loading') {
    return (
      <div className="flex flex-col gap-3" role="status" aria-label="Loading commits">
        <Skeleton className="h-16 w-full" />
        <Skeleton className="h-16 w-full" />
        <Skeleton className="h-16 w-full" />
      </div>
    )
  }
  if (history.kind === 'error') {
    return (
      <ErrorState
        title="The history could not be read"
        message={history.message}
        onRetry={onRetry}
      />
    )
  }
  if (history.commits.length === 0) {
    return (
      <EmptyState
        icon={HistoryIcon}
        title="No commits yet"
        description="This file has not been committed. Its history starts once it syncs."
      />
    )
  }

  const shown = filterCommits(history.commits, author, period)
  const days = groupByDay(shown)

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-4">
      <div className="flex flex-wrap items-center justify-end gap-2">
        <Select
          value={author ?? ALL_USERS}
          onValueChange={(next) => onAuthor(next === ALL_USERS ? null : next)}
        >
          <SelectTrigger size="sm" aria-label="Author">
            <UsersIcon aria-hidden="true" />
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL_USERS}>All users</SelectItem>
            {commitAuthors(history.commits).map((name) => (
              <SelectItem key={name} value={name}>
                {name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select value={period} onValueChange={(next) => onPeriod(next as Period)}>
          <SelectTrigger size="sm" aria-label="Time">
            <CalendarIcon aria-hidden="true" />
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {PERIODS.map((id) => (
              <SelectItem key={id} value={id}>
                {PERIOD_LABEL[id]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto">
        {days.length === 0 ? (
          <EmptyState
            title="No commits match"
            description="Try another author or a longer time."
            action={{
              label: 'Show all commits',
              onClick: () => {
                onAuthor(null)
                onPeriod('all')
              },
            }}
          />
        ) : (
          <ol className="flex flex-col gap-3">
            {days.map((day) => (
              <li key={day.day} className="flex flex-col gap-2">
                <h3 className="text-muted-foreground flex items-center gap-2 text-sm">
                  <GitCommitHorizontalIcon aria-hidden="true" className="size-4" />
                  Commits on {day.label}
                </h3>
                {/* The day's line runs down beside its commits. */}
                <div className="border-border ms-2 border-s ps-4">
                  <ul className="divide-border border-border divide-y rounded-lg border">
                    {day.commits.map((commit) => (
                      <CommitRow
                        key={commit.sha}
                        commit={commit}
                        author={authorFor(authors, commit.author)}
                        folder={folder}
                        onOpen={onOpen}
                      />
                    ))}
                  </ul>
                </div>
              </li>
            ))}
          </ol>
        )}
      </div>
    </div>
  )
}

function IconAction({
  label,
  onClick,
  children,
}: {
  label: string
  onClick: () => void
  children: React.ReactNode
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={label}
          onClick={(event) => {
            // The row opens the change; a button does its own thing.
            event.stopPropagation()
            onClick()
          }}
        >
          {children}
        </Button>
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  )
}

function CommitRow({
  commit,
  author,
  folder,
  onOpen,
}: {
  commit: FileCommit
  author: FileAuthor
  folder: boolean
  onOpen: (commit: FileCommit, show: 'diff' | 'file') => void
}) {
  const who = author.login ?? author.name
  return (
    <li className="hover:bg-muted/50 motion-respond flex items-center gap-3 px-4 py-3">
      <Button
        type="button"
        variant="text"
        size="inline"
        onClick={() => onOpen(commit, 'diff')}
        className="min-w-0 flex-1 flex-col items-start justify-start text-start"
      >
        <span className="w-full truncate text-sm font-medium">{commit.subject}</span>
        <span className="text-muted-foreground flex items-center gap-1.5 text-xs">
          <Avatar size="sm">
            {author.avatarUrl ? <AvatarImage src={author.avatarUrl} alt="" /> : null}
            <AvatarFallback className="text-xs">{initials(author.name)}</AvatarFallback>
          </Avatar>
          <span className="text-foreground">{who}</span> committed on{' '}
          {ON_DAY.format(new Date(commit.date))}
          <span aria-hidden="true">·</span>
          <span className="tabular-nums">
            <span className="text-success-foreground">+{commit.added}</span>{' '}
            <span className="text-destructive">−{commit.removed}</span>
          </span>
        </span>
      </Button>
      <span className="font-mono text-xs">{shortSha(commit.sha)}</span>
      <div className="flex items-center gap-0.5">
        <IconAction
          label="Copy the full SHA"
          onClick={() =>
            void navigator.clipboard
              .writeText(commit.sha)
              .then(() => toast.success("Copied the commit's SHA"))
              .catch(() => toast.error('Couldn’t copy the SHA.'))
          }
        >
          <CopyIcon aria-hidden="true" />
        </IconAction>
        <IconAction label="View the changes" onClick={() => onOpen(commit, 'diff')}>
          <FileDiffIcon aria-hidden="true" />
        </IconAction>
        {folder ? null : (
          <IconAction label="View the file at this commit" onClick={() => onOpen(commit, 'file')}>
            <CodeIcon aria-hidden="true" />
          </IconAction>
        )}
      </div>
    </li>
  )
}
