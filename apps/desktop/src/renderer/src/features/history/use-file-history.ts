import { useAtomValue } from 'jotai'
import { useCallback, useEffect, useState } from 'react'

import { trpc } from '@/lib/trpc'
import { activeRemoteAtom, historyEpoch, historyEpochsAtom } from '@/state/vaults'

export interface FileCommit {
  sha: string
  subject: string
  date: string
  author: string
  added: number
  removed: number
}

export interface FileAuthor {
  login: string | null
  name: string
  avatarUrl: string | null
}

export type FileHistory =
  | { kind: 'loading' }
  | { kind: 'error'; message: string }
  | { kind: 'ready'; commits: FileCommit[] }

export function useFileHistory(
  path: string,
  enabled = true,
): {
  history: FileHistory
  retry: () => void
} {
  const epoch = historyEpoch(useAtomValue(historyEpochsAtom), path)
  const [history, setHistory] = useState<FileHistory>({ kind: 'loading' })
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    if (!enabled) return
    let live = true
    trpc.history.list
      .query({ path })
      .then((commits) => live && setHistory({ kind: 'ready', commits }))
      .catch(
        (err: unknown) =>
          live &&
          setHistory({
            kind: 'error',
            message: err instanceof Error ? err.message : String(err),
          }),
      )
    return () => {
      live = false
    }
  }, [path, epoch, attempt, enabled])

  const retry = useCallback(() => {
    setHistory({ kind: 'loading' })
    setAttempt((n) => n + 1)
  }, [])
  return { history, retry }
}

export function useFileAuthors(path: string, enabled = true): FileAuthor[] {
  const remote = useAtomValue(activeRemoteAtom)
  const epoch = historyEpoch(useAtomValue(historyEpochsAtom), path)
  const [authors, setAuthors] = useState<FileAuthor[]>([])

  useEffect(() => {
    if (remote === null || !enabled) return
    let live = true
    trpc.github.fileContributors
      .query({ remote, path })
      .then((found) => live && setAuthors(found))
      .catch(() => live && setAuthors([]))
    return () => {
      live = false
    }
  }, [remote, path, epoch, enabled])

  return authors
}

export function authorFor(authors: readonly FileAuthor[], name: string): FileAuthor {
  const key = name.toLowerCase()
  return (
    authors.find((a) => a.name.toLowerCase() === key || a.login?.toLowerCase() === key) ?? {
      login: null,
      name,
      avatarUrl: null,
    }
  )
}
