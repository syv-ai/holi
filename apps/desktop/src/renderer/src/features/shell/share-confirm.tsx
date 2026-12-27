import { useAtomValue, useStore } from 'jotai'
import { useEffect, useState } from 'react'

import { ConfirmDialog } from '@/composites/confirm-dialog'
import { basename } from '@/lib/tree-paths'
import { pendingShareAtom } from '@/state/share-confirm'
import { activeRemoteAtom } from '@/state/vaults'

const NAMED = 5

export function ShareConfirm() {
  const store = useStore()
  const remote = useAtomValue(activeRemoteAtom)
  const pending = useAtomValue(pendingShareAtom)
  const [last, setLast] = useState(pending)
  if (pending && pending !== last) setLast(pending)
  const display = pending ?? (last?.remote === remote ? last : null)
  const paths = display?.paths ?? []
  const folderPaths = display?.folderPaths ?? []
  const folderSet = new Set(folderPaths)
  const entries = paths.map((path) => ({ path, folder: folderSet.has(path) }))
  const one = entries.length === 1
  const destination =
    display?.destination &&
    !entries[0]?.folder &&
    basename(display.destination) !== basename(paths[0]!)
      ? basename(display.destination)
      : null

  useEffect(() => {
    if (pending !== null && pending.remote !== remote) pending.answer(false)
  }, [pending, remote])
  useEffect(() => () => store.get(pendingShareAtom)?.answer(false), [store])

  return (
    <ConfirmDialog
      open={pending !== null && pending.remote === remote}
      onOpenChange={(open) => {
        if (!open) pending?.answer(false)
      }}
      title={
        one
          ? `Share ${entries[0]!.folder ? 'folder and contents' : ''} “${basename(entries[0]!.path)}” with the vault?`
          : `Share ${entries.length} items with the vault?`
      }
      description={`${destination ? `It will be shared as “${destination}”. ` : ''}${entries.some((entry) => entry.folder) ? 'Folders include all of their contents, including files not listed individually. ' : ''}Without .local. in ${one ? 'its' : 'their'} path, ${one ? 'it syncs' : 'they sync'} to everyone the vault is shared with. The vault's history keeps ${one ? 'it' : 'them'} from then on, even if you delete ${one ? 'it' : 'them'} later.`}
      confirmLabel="Share"
      onConfirm={() => pending?.answer(true)}
    >
      {!one && (
        <ul className="type-body text-muted-foreground flex flex-col gap-1">
          {entries
            .filter(({ folder }) => folder)
            .map(({ path }) => (
              <li key={path} className="truncate">
                Folder and contents: {path}
              </li>
            ))}
          {entries
            .filter(({ folder }) => !folder)
            .slice(0, NAMED)
            .map(({ path }) => (
              <li key={path} className="truncate">
                {path}
              </li>
            ))}
          {entries.filter(({ folder }) => !folder).length > NAMED && (
            <li>and {entries.filter(({ folder }) => !folder).length - NAMED} more files</li>
          )}
        </ul>
      )}
    </ConfirmDialog>
  )
}
