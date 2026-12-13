import { useEffect, useRef } from 'react'
import { atom, useAtomValue, useSetAtom } from 'jotai'
import { differsBeyondTidy, fileRefreshToken, type Normalizer } from '@holi/shared'

import { trpc } from '@/lib/trpc'

import { shellWorkspaceAtom } from './shell-tabs'
import { presentedEntry, entryViews, type ShellWorkspace } from './shell-workspace'
import { claimsAtom } from './plugins'
import { parseTabKey } from './tab-descriptor'
import { activeRemoteAtom, snapshotAtom } from './vaults'

/** @public */
export function docTabs(ws: ShellWorkspace): {
  open: Set<string>
  showing: Set<string>
} {
  const pathOf = (key: string) => {
    const tab = parseTabKey(key)
    return tab?.kind === 'doc' ? tab.path : null
  }
  const paths = (keys: string[]) =>
    new Set(keys.map(pathOf).filter((path): path is string => path !== null))
  const front = presentedEntry(ws)
  return {
    open: paths(ws.entries.flatMap(entryViews)),
    showing: paths(front === null ? [] : entryViews(front)),
  }
}

export const changedDocsAtom = atom<ReadonlySet<string>>(new Set<string>())

const keyOf = (remote: string, path: string) => `${remote}\n${path}`

const seen = new Map<string, string>()

export function sawText(remote: string, path: string, text: string): void {
  seen.set(keyOf(remote, path), text)
}

function changedFromSeen(
  remote: string,
  path: string,
  text: string,
  normalizers: readonly Normalizer[],
): boolean {
  const key = keyOf(remote, path)
  const before = seen.get(key)
  if (before === undefined) seen.set(key, text)
  return before !== undefined && differsBeyondTidy(before, text, path, normalizers)
}

export function useDocChangeMarks(): void {
  const remote = useAtomValue(activeRemoteAtom)
  const ws = useAtomValue(shellWorkspaceAtom)
  const snapshot = useAtomValue(snapshotAtom)
  const claims = useAtomValue(claimsAtom)
  const setChanged = useSetAtom(changedDocsAtom)
  const checked = useRef(new Map<string, string>())
  const showingRef = useRef<Set<string>>(new Set())
  const remoteRef = useRef(remote)
  remoteRef.current = remote

  useEffect(() => setChanged(new Set<string>()), [remote, setChanged])

  useEffect(() => {
    if (remote === null) return
    const { open, showing } = docTabs(ws)
    showingRef.current = showing
    setChanged((marked) => {
      const kept = [...marked].filter((p) => open.has(p) && !showing.has(p))
      return kept.length === marked.size ? marked : new Set(kept)
    })
    const tokens = new Map<string, string | undefined>()
    for (const file of [...snapshot.docs, ...snapshot.files]) {
      tokens.set(file.path, fileRefreshToken(file))
    }
    for (const path of open) {
      const token = tokens.get(path)
      const key = keyOf(remote, path)
      if (token === undefined || checked.current.get(key) === token) continue
      checked.current.set(key, token)
      if (showing.has(path)) continue
      void trpc.notes.read
        .query({ remote, path })
        .then((text) => {
          if (!changedFromSeen(remote, path, text, claims)) return
          if (remoteRef.current !== remote || showingRef.current.has(path)) return
          setChanged((marked) => new Set(marked).add(path))
        })
        .catch(() => undefined)
    }
  }, [remote, ws, snapshot, claims, setChanged])
}
