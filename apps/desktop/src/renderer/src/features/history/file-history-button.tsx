import { useEffect, useState } from 'react'
import { useAtomValue } from 'jotai'
import { HistoryIcon } from 'lucide-react'

import { IconButton } from '@/composites/icon-button'
import { ignoredPathsAtom } from '@/state/vaults'

import { HistoryDialog } from './history-dialog'
import { commitAge } from './commit-format'
import { authorFor, useFileAuthors, useFileHistory } from './use-file-history'

export function FileHistoryButton({ path, visible = true }: { path: string; visible?: boolean }) {
  const { history, retry } = useFileHistory(path)
  const authors = useFileAuthors(path)
  const [open, setOpen] = useState(false)
  const latest = history.kind === 'ready' ? history.commits[0] : undefined
  const unsynced = useAtomValue(ignoredPathsAtom).has(path)

  useEffect(() => {
    if (!visible) setOpen(false)
  }, [visible])

  if (unsynced && latest === undefined) {
    return <span className="type-caption shrink-0 px-1">Local</span>
  }

  const author = latest === undefined ? undefined : authorFor(authors, latest.author)
  return (
    <>
      <IconButton
        label="History"
        body={
          latest === undefined || author === undefined
            ? undefined
            : `${commitAge(latest.date)} by ${author.login ?? author.name}`
        }
        onClick={() => setOpen(true)}
      >
        <HistoryIcon aria-hidden="true" />
      </IconButton>
      <HistoryDialog
        path={path}
        history={history}
        authors={authors}
        onRetry={retry}
        open={open}
        onOpenChange={setOpen}
      />
    </>
  )
}

export function FileHistoryDialog({
  path,
  open,
  onOpenChange,
  sha,
}: {
  path: string
  open: boolean
  onOpenChange: (open: boolean) => void
  sha?: string
}) {
  const { history, retry } = useFileHistory(path, open)
  const authors = useFileAuthors(path, open)
  return (
    <HistoryDialog
      path={path}
      history={history}
      authors={authors}
      onRetry={retry}
      open={open}
      onOpenChange={onOpenChange}
      {...(sha === undefined ? {} : { sha })}
    />
  )
}
