import { useCallback, useEffect, useMemo, useState } from 'react'
import { useAtom, useAtomValue, useSetAtom } from 'jotai'
import { toast } from '@/lib/toast'
import { isHiddenPath, numberedPath, TASKS_CLAIM } from '@holi/shared'

import { joinPath } from '@/lib/tree-paths'
import {
  activeRemoteAtom,
  createDocumentAtom,
  showHiddenByVaultAtom,
  showTasksByVaultAtom,
  snapshotAtom,
  vaultNavigationKeyAtom,
} from '@/state/vaults'

export function freeName(
  taken: ReadonlySet<string>,
  parent: string,
  base: string,
  ext = '',
): string {
  for (let n = 1; ; n++) {
    const name = numberedPath(`${base}${ext}`, n)
    if (!taken.has(joinPath(parent, name))) return name
  }
}

export function useFiles() {
  const snapshot = useAtomValue(snapshotAtom)
  const remote = useAtomValue(activeRemoteAtom)
  const navigation = useAtomValue(vaultNavigationKeyAtom)
  const [hiddenByVault, setHiddenByVault] = useAtom(showHiddenByVaultAtom)
  const [tasksByVault, setTasksByVault] = useAtom(showTasksByVaultAtom)
  const [revealed, setRevealed] = useState<{
    remote: string
    path: string
    navigation: string
  } | null>(null)
  const showHidden = remote !== null && hiddenByVault[remote] === true
  const revealedDirectory =
    revealed?.remote === remote && revealed.navigation === navigation ? revealed.path : null
  const revealHidden = useCallback(
    (path: string) => {
      if (remote !== null)
        setRevealed((current) =>
          current?.remote === remote && current.path === path && current.navigation === navigation
            ? current
            : { remote, path, navigation },
        )
    },
    [remote, navigation],
  )
  useEffect(() => {
    setRevealed((current) =>
      current?.remote === remote && current.navigation === navigation ? current : null,
    )
  }, [remote, navigation])
  const visible = useCallback(
    (path: string) =>
      showHidden ||
      !isHiddenPath(path) ||
      (revealedDirectory !== null &&
        (path === revealedDirectory ||
          revealedDirectory.startsWith(`${path}/`) ||
          (path.startsWith(`${revealedDirectory}/`) &&
            !isHiddenPath(path.slice(revealedDirectory.length + 1))))),
    [revealedDirectory, showHidden],
  )
  const showTasks = remote !== null && tasksByVault[remote] === true

  const docPaths = useMemo(
    () => [
      ...snapshot.docs.map((doc) => doc.path),
      ...snapshot.files.map((file) => file.path),
      ...Object.entries(snapshot.claimed).flatMap(([id, set]) =>
        id === TASKS_CLAIM && !showTasks
          ? []
          : [...set.items.map((item) => item.path), ...set.broken.map((item) => item.path)],
      ),
    ],
    [snapshot, showTasks],
  )
  const allPaths = useMemo(
    () => [
      ...snapshot.docs.map((doc) => doc.path),
      ...snapshot.files.map((file) => file.path),
      ...Object.values(snapshot.claimed).flatMap((set) => [
        ...set.items.map((item) => item.path),
        ...set.broken.map((item) => item.path),
      ]),
    ],
    [snapshot],
  )
  const paths = useMemo(() => docPaths.filter(visible), [docPaths, visible])
  const dirs = useMemo(() => snapshot.dirs.filter(visible), [snapshot.dirs, visible])

  return {
    remote,
    docPaths,
    allPaths,
    paths,
    dirs,
    taken: new Set([...allPaths, ...snapshot.dirs]),
    showHidden,
    revealHidden,
    revealedDirectory,
    showTasks,
    toggleHidden: () =>
      remote !== null && setHiddenByVault({ ...hiddenByVault, [remote]: !showHidden }),
    toggleTasks: () =>
      remote !== null && setTasksByVault({ ...tasksByVault, [remote]: !showTasks }),
  }
}

export async function attempt(what: string, action: () => Promise<void>) {
  try {
    await action()
  } catch {
    toast.error(`Couldn't ${what}. Check that the vault is reachable, then try again.`)
  }
}

export function useCreateDocument(): (folder: string) => Promise<string | null> {
  const createDocument = useSetAtom(createDocumentAtom)
  return async (folder) => {
    const made = await createDocument(folder)
    if (made === null) return null
    if ('path' in made) return made.path
    toast.error('Couldn’t create a document.', { description: made.refused })
    return null
  }
}

export function useNewDocument(onCreated: (path: string) => void) {
  const createDocument = useCreateDocument()
  return () =>
    attempt('create a document', async () => {
      const path = await createDocument('')
      if (path !== null) onCreated(path)
    })
}
