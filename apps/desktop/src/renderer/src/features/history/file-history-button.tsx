import { useEffect, useState } from 'react'
import { useAtomValue } from 'jotai'
import { HistoryIcon } from 'lucide-react'

import { IconButton } from '@/composites/icon-button'
import { ignoredPathsAtom } from '@/state/vaults'

import { HistoryDialog } from './history-dialog'
import { commitAge } from './commit-format'
import { authorFor, useFileAuthors, useFileHistory } from './use-file-history'

/**
 * A file header's History: an icon button that opens the commits dialog,
 * its tooltip saying when the file last changed and by whom (`2 minutes ago
 * by ada`). The same for a document and for code. A local file with no
 * commits shows Local instead.
 */
export function FileHistoryButton({ path, visible = true }: { path: string; visible?: boolean }) {
  const { history, retry } = useFileHistory(path)
  const authors = useFileAuthors(path)
  const [open, setOpen] = useState(false)
  const latest = history.kind === 'ready' ? history.commits[0] : undefined
  const unsynced = useAtomValue(ignoredPathsAtom).has(path)

  useEffect(() => {
    if (!visible) setOpen(false)
  }, [visible])

  // A file git ignores has no history to show unless it was committed before
  // it was ignored: it says where it lives instead.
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

/** The same commits dialog on its own, for whatever names a path's history
 *  without a file header: a vault app's approval opens its bundle's. */
export function FileHistoryDialog({
  path,
  open,
  onOpenChange,
  sha,
}: {
  path: string
  open: boolean
  onOpenChange: (open: boolean) => void
  /** The commit to open on, as `HistoryDialog`'s `sha`. */
  sha?: string
}) {
  // Asks git and GitHub only while open: the dialog stays mounted for its
  // close animation, and a closed one wants nothing.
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
