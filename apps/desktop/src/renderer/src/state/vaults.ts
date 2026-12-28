import { atom, type createStore } from 'jotai'
import { advanceNavigationEpochAtom, navigationEpochAtom } from './navigation'
import { atomWithStorage } from 'jotai/utils'
import { toast } from '@/lib/toast'
import {
  GITKEEP,
  type VaultEntry,
  type VaultSnapshot,
  emptyVaultSnapshot,
  keptInVaultPath,
  movesThatShare,
  numberedPath,
} from '@holi/shared'
import type { SyncState } from '../../../main/vault/active-vault'
import type { HeldBackFile } from '../../../main/vault/large-files'
import type { RendererPlugin } from '@/state/plugin-types'
import { flushAllBuffers, freezeBuffers } from '@/lib/buffer-registry'
import { flushSync } from 'react-dom'
import { shellWorkspaceAtom } from './shell-tabs'
import { retargetTabs as retargetShellTabs, closeTabsWhere } from './shell-workspace'
import { tabPath } from './tab-descriptor'
import { trpc } from '@/lib/trpc'
import { openDocumentAtom, pendingHeadingAtom } from './open-document'
import { revealInFilesAtom } from './reveal-in-files'
import { documentRunsAtom, documentUpgradesAtom, isRunLive } from './document-runs'
import { settledRect } from '@/lib/settled-rect'
import { enabledPluginsAtom, folderSurfacesAtom, installedPluginsAtom } from './plugins'
import { loadVaultSettingsAtom, vaultSettingsAtom } from './settings'
import { confirmShareAtom } from './share-confirm'

type JotaiStore = ReturnType<typeof createStore>

export const vaultsAtom = atom<VaultEntry[]>([])

export const vaultsLoadedAtom = atom(false)

const activeRemoteValueAtom = atom<string | null>(null)
const activeRemoteRevisionAtom = atom(0)

export const activeRemoteRevisionValueAtom = atom((get) => get(activeRemoteRevisionAtom))

export const activeRemoteAtom = atom(
  (get) => get(activeRemoteValueAtom),
  (get, set, remote: string | null) => {
    if (get(activeRemoteValueAtom) === remote) return
    set(activeRemoteValueAtom, remote)
    set(activeRemoteRevisionAtom, (revision) => revision + 1)
    set(advanceNavigationEpochAtom)
    set(openedRemoteAtom, null)
    set(documentRunsAtom, {})
  },
)

export const openedRemoteAtom = atom<string | null>(null)

const attemptedOpenRevisionAtom = atom<number | null>(null)

export const selectedVaultOpenAttemptedAtom = atom(
  (get) => get(attemptedOpenRevisionAtom) === get(activeRemoteRevisionAtom),
)

export const showHiddenByVaultAtom = atomWithStorage<Record<string, boolean>>('holi:showHidden', {})

export const showTasksByVaultAtom = atomWithStorage<Record<string, boolean>>('holi:showTasks', {})

const EMPTY_SNAPSHOT: VaultSnapshot = emptyVaultSnapshot()

export const snapshotAtom = atom<VaultSnapshot>(EMPTY_SNAPSHOT)

export const snapshotLoadedAtom = atom((get) => get(snapshotAtom) !== EMPTY_SNAPSHOT)

export const syncStateAtom = atom<SyncState>({ kind: 'up-to-date' })

export const heldBackAtom = atom<HeldBackFile[]>([])

export const resolveHeldBackAtom = atom(
  null,
  async (get, set, { path, action }: { path: string; action: 'commit' | 'keep' }) => {
    const remote = get(activeRemoteAtom)
    if (!remote) return
    if (action === 'commit') await trpc.vaults.commitFile.mutate({ remote, path })
    else await trpc.vaults.keepFileLocal.mutate({ remote, path })
    if (get(activeRemoteAtom) !== remote) return
    set(heldBackAtom, (files) => files.filter((file) => file.path !== path))
  },
)

export const ignoredPathsAtom = atom((get) => new Set(get(snapshotAtom).ignored))

export interface HistoryEpochs {
  all: number
  byPath: Readonly<Record<string, number>>
}

export const historyEpochsAtom = atom<HistoryEpochs>({ all: 0, byPath: {} })

export const commitAuthorsEpochAtom = atom(0)

/** @public */
export function bumpHistoryEpochs(epochs: HistoryEpochs, paths: string[] | null): HistoryEpochs {
  if (paths === null) return { ...epochs, all: epochs.all + 1 }
  const byPath = { ...epochs.byPath }
  for (const p of paths) byPath[p] = (byPath[p] ?? 0) + 1
  return { ...epochs, byPath }
}

export function historyEpoch(epochs: HistoryEpochs, path: string): number {
  const under = `${path}/`
  let n = epochs.all
  for (const [p, count] of Object.entries(epochs.byPath)) {
    if (p === path || p.startsWith(under)) n += count
  }
  return n
}

export const loadVaultsAtom = atom(null, async (get, set) => {
  const vaults = await trpc.vaults.list.query()
  set(vaultsAtom, vaults)
  const active = get(activeRemoteAtom)
  if (!active && vaults[0]) set(activeRemoteAtom, vaults[0].remote)
  set(vaultsLoadedAtom, true)
})

export const loadSnapshotAtom = atom(null, async (get, set) => {
  const remote = get(activeRemoteAtom)
  if (!remote) return set(snapshotAtom, EMPTY_SNAPSHOT)
  const revision = get(activeRemoteRevisionAtom)
  const snapshot = await trpc.vaults.snapshot.query({ remote })
  if (get(activeRemoteAtom) === remote && get(activeRemoteRevisionAtom) === revision)
    set(snapshotAtom, snapshot)
})

const openRequestAtom = atom(0)
const documentOpenIntentAtom = atom(0)

export const readyVaultAtom = atom((get) => {
  const remote = get(activeRemoteAtom)
  get(activeRemoteRevisionValueAtom)
  return remote !== null && get(openedRemoteAtom) === remote ? { remote } : null
})

export const vaultNavigationKeyAtom = atom(
  (get) =>
    `${get(activeRemoteRevisionAtom)}:${get(documentOpenIntentAtom)}:${get(navigationEpochAtom)}`,
)

const openFailureAtom = atom<{ revision: number; remote: string; message: string } | null>(null)

const openingRequestAtom = atom<number | null>(null)

export const vaultOpenFailureAtom = atom((get) => {
  const failure = get(openFailureAtom)
  return failure !== null &&
    failure.revision === get(activeRemoteRevisionAtom) &&
    get(openedRemoteAtom) === null &&
    get(openingRequestAtom) !== get(openRequestAtom)
    ? { remote: failure.remote, message: failure.message }
    : null
})

const openInMainAtom = atom(
  null,
  async (get, set, { remote, request }: { remote: string; request: number }) => {
    const revision = get(activeRemoteRevisionAtom)
    set(openedRemoteAtom, null)
    if (get(activeRemoteAtom) === remote) set(openFailureAtom, null)
    try {
      return await trpc.vaults.open.mutate({ remote })
    } catch (error) {
      if (get(openRequestAtom) === request && get(activeRemoteAtom) === remote) {
        const message = error instanceof Error ? error.message : String(error)
        set(openFailureAtom, { revision, remote, message })
      }
      throw error
    }
  },
)

const restoreSelectedVaultAtom = atom(
  null,
  async (get, set, expected: { request: number; revision: number; documentIntentId: number }) => {
    const remote = get(activeRemoteAtom)
    if (
      !remote ||
      get(openRequestAtom) !== expected.request ||
      get(activeRemoteRevisionAtom) !== expected.revision ||
      get(documentOpenIntentAtom) !== expected.documentIntentId
    )
      return
    const request = expected.request + 1
    set(openRequestAtom, request)
    set(attemptedOpenRevisionAtom, expected.revision)
    const snapshot = await set(openInMainAtom, { remote, request })
    if (
      get(openRequestAtom) !== request ||
      get(activeRemoteRevisionAtom) !== expected.revision ||
      get(documentOpenIntentAtom) !== expected.documentIntentId
    )
      return
    set(snapshotAtom, snapshot)
    set(openedRemoteAtom, remote)
    window.holi.vault.openReady()
  },
)

export const openVaultAtom = atom(
  null,
  async (
    get,
    set,
    target: string | { remote: string; documentIntentId?: number; navigationEpoch?: number },
  ): Promise<boolean> => {
    const request = get(openRequestAtom) + 1
    set(openRequestAtom, request)
    set(openingRequestAtom, request)
    try {
      return await set(openVaultRunAtom, { target, request })
    } finally {
      if (get(openingRequestAtom) === request) set(openingRequestAtom, null)
    }
  },
)

const openVaultRunAtom = atom(
  null,
  async (
    get,
    set,
    {
      target,
      request,
    }: {
      target: string | { remote: string; documentIntentId?: number; navigationEpoch?: number }
      request: number
    },
  ): Promise<boolean> => {
    const remote = typeof target === 'string' ? target : target.remote
    const documentIntentId = typeof target === 'string' ? undefined : target.documentIntentId
    const navigationEpoch = typeof target === 'string' ? undefined : target.navigationEpoch
    const selectionRevision = get(activeRemoteRevisionAtom)
    set(attemptedOpenRevisionAtom, selectionRevision)

    await flushAllBuffers()
    if (
      get(openRequestAtom) !== request ||
      get(activeRemoteRevisionAtom) !== selectionRevision ||
      (documentIntentId !== undefined && get(documentOpenIntentAtom) !== documentIntentId) ||
      (navigationEpoch !== undefined && get(navigationEpochAtom) !== navigationEpoch)
    )
      return false

    const snapshot = await set(openInMainAtom, { remote, request })
    if (
      get(openRequestAtom) !== request ||
      get(activeRemoteRevisionAtom) !== selectionRevision ||
      (documentIntentId !== undefined && get(documentOpenIntentAtom) !== documentIntentId) ||
      (navigationEpoch !== undefined && get(navigationEpochAtom) !== navigationEpoch)
    ) {
      if (navigationEpoch !== undefined)
        await set(restoreSelectedVaultAtom, {
          request,
          revision: selectionRevision,
          documentIntentId: documentIntentId ?? get(documentOpenIntentAtom),
        })
      return false
    }

    set(activeRemoteAtom, remote)
    set(attemptedOpenRevisionAtom, get(activeRemoteRevisionAtom))
    set(snapshotAtom, snapshot)
    set(openedRemoteAtom, remote)
    return true
  },
)

export const retryVaultOpenAtom = atom(null, async (get, set): Promise<void> => {
  await set(restoreSelectedVaultAtom, {
    request: get(openRequestAtom),
    revision: get(activeRemoteRevisionAtom),
    documentIntentId: get(documentOpenIntentAtom),
  }).catch((error: unknown) => console.error('[vault] open failed:', error))
})

export const addVaultAtom = atom(null, async (_get, set, remote: string) => {
  await flushAllBuffers()
  const snapshot = await trpc.vaults.add.mutate({ remote })
  set(activeRemoteAtom, remote)
  set(snapshotAtom, snapshot)
  await set(loadVaultsAtom)
})

export const createVaultAtom = atom(
  null,
  async (_get, _set, input: { name: string; owner: string }): Promise<string> => {
    await trpc.vaults.create.mutate(input)
    return `${input.owner}/${input.name}`
  },
)

export function subscribeToVault(
  store: JotaiStore,
  plugins: readonly RendererPlugin[] = [],
): () => void {
  const presentationByRemote = new Map<
    string,
    { syncState?: SyncState; heldBack?: HeldBackFile[] }
  >()
  const applyPresentation = (remote: string | null) => {
    if (!remote) return
    const cached = presentationByRemote.get(remote)
    if (cached?.syncState !== undefined) store.set(syncStateAtom, cached.syncState)
    if (cached?.heldBack !== undefined) store.set(heldBackAtom, cached.heldBack)
  }
  const offSelection = store.sub(activeRemoteAtom, () =>
    applyPresentation(store.get(activeRemoteAtom)),
  )
  const offSnapshot = window.holi.vault.onSnapshot(({ remote, snapshot }) => {
    if (store.get(activeRemoteAtom) === remote) store.set(snapshotAtom, snapshot)
  })
  const offSync = window.holi.vault.onSyncState(({ remote, state }) => {
    const cached = presentationByRemote.get(remote) ?? {}
    cached.syncState = state
    presentationByRemote.set(remote, cached)
    if (store.get(activeRemoteAtom) === remote) store.set(syncStateAtom, state)
  })
  const offHeldBack = window.holi.vault.onHeldBack(({ remote, files }) => {
    const cached = presentationByRemote.get(remote) ?? {}
    cached.heldBack = files
    presentationByRemote.set(remote, cached)
    if (store.get(activeRemoteAtom) === remote) store.set(heldBackAtom, files)
  })
  const offCommitted = window.holi.vault.onCommitted(({ remote, paths }) => {
    if (store.get(activeRemoteAtom) === remote)
      store.set(historyEpochsAtom, (e) => bumpHistoryEpochs(e, paths))
  })
  const offCommitAuthors = window.holi.vault.onCommitAuthors(({ remote }) => {
    if (store.get(activeRemoteAtom) === remote) store.set(commitAuthorsEpochAtom, (n) => n + 1)
  })
  const offReminder = window.holi.vault.onOpen(
    async ({ remote, path, heading, kind, requestId, provenance }) => {
      const ack = (error?: string) => {
        if (requestId !== undefined) window.holi.vault.openDone(requestId, error)
      }
      const targetRemote = remote || store.get(activeRemoteAtom)
      if (!targetRemote) {
        ack('No vault was specified.')
        return
      }
      const displayedOnly = provenance !== 'user'
      if (
        displayedOnly &&
        (targetRemote !== store.get(activeRemoteAtom) ||
          targetRemote !== store.get(openedRemoteAtom) ||
          requestId === undefined)
      ) {
        ack('The requested vault is not currently displayed.')
        return
      }
      if (displayedOnly) {
        const revision = store.get(activeRemoteRevisionAtom)
        const navigationEpoch = store.get(navigationEpochAtom)
        const admittedRemote = store.get(activeRemoteAtom)
        const openedRemote = store.get(openedRemoteAtom)
        let admitted = false
        try {
          admitted = await window.holi.vault.canOpen(requestId!)
        } catch {
          admitted = false
        }
        if (
          !admitted ||
          revision !== store.get(activeRemoteRevisionAtom) ||
          navigationEpoch !== store.get(navigationEpochAtom) ||
          admittedRemote !== store.get(activeRemoteAtom) ||
          openedRemote !== store.get(openedRemoteAtom) ||
          targetRemote !== admittedRemote ||
          targetRemote !== openedRemote
        ) {
          ack('The request became stale before it could be displayed.')
          return
        }
      }
      if (kind === 'directory') store.set(pendingHeadingAtom, null)
      const id = store.get(documentOpenIntentAtom) + 1
      store.set(documentOpenIntentAtom, id)
      store.set(advanceNavigationEpochAtom)
      const arrivalNavigationEpoch = store.get(navigationEpochAtom)
      let revision = store.get(activeRemoteRevisionAtom)
      let expectedNavigationEpoch = arrivalNavigationEpoch
      const valid = () =>
        store.get(documentOpenIntentAtom) === id &&
        store.get(activeRemoteRevisionAtom) === revision &&
        store.get(navigationEpochAtom) === expectedNavigationEpoch &&
        store.get(activeRemoteAtom) === targetRemote &&
        store.get(openedRemoteAtom) === targetRemote
      const reportError = (error: unknown) =>
        toast.error('Couldn’t open the document.', {
          description: error instanceof Error ? error.message : String(error),
        })
      const complete = async (): Promise<void> => {
        try {
          if (kind === 'directory') {
            await store.set(revealInFilesAtom, {
              path,
              directory: true,
              remote: targetRemote,
              navigation: store.get(vaultNavigationKeyAtom),
            })
          } else {
            const opening = store.set(openDocumentAtom, path, heading)
            expectedNavigationEpoch = store.get(navigationEpochAtom)
            await opening
          }
          if (valid()) ack()
          else ack('The request became stale before it could be displayed.')
        } catch (error) {
          reportError(error)
          ack(error instanceof Error ? error.message : String(error))
        }
      }
      if (displayedOnly || targetRemote === store.get(activeRemoteAtom)) {
        if (!displayedOnly && targetRemote !== store.get(openedRemoteAtom)) {
          if (kind === 'directory')
            store.set(revealInFilesAtom, {
              path,
              directory: true,
              remote: targetRemote,
              navigation: store.get(vaultNavigationKeyAtom),
            })
          else store.set(openDocumentAtom, path, heading)
          const request = store.get(openRequestAtom)
          void store
            .set(restoreSelectedVaultAtom, {
              request,
              revision,
              documentIntentId: id,
            })
            .then(() => ack())
            .catch((error: unknown) => {
              reportError(error)
              ack(error instanceof Error ? error.message : String(error))
            })
        } else void complete()
        return
      }
      const pending = store.set(openVaultAtom, {
        remote: targetRemote,
        documentIntentId: id,
        ...(kind === 'directory' ? { navigationEpoch: arrivalNavigationEpoch } : {}),
      })
      const request = store.get(openRequestAtom)
      void pending
        .then((landed) => {
          if (
            landed &&
            store.get(documentOpenIntentAtom) === id &&
            store.get(activeRemoteAtom) === targetRemote &&
            store.get(openedRemoteAtom) === targetRemote
          ) {
            revision = store.get(activeRemoteRevisionAtom)
            expectedNavigationEpoch = store.get(navigationEpochAtom)
            void complete()
          } else ack('The request became stale before the vault opened.')
        })
        .catch((error: unknown) => {
          reportError(error)
          ack(error instanceof Error ? error.message : String(error))
          void store
            .set(restoreSelectedVaultAtom, {
              request,
              revision,
              documentIntentId: id,
            })
            .catch(reportError)
        })
    },
  )
  const offNavigation = window.holi.vault.onNavigate((request) => {
    if (request.provenance !== 'user') return
    const id = store.get(documentOpenIntentAtom) + 1
    store.set(documentOpenIntentAtom, id)
    store.set(advanceNavigationEpochAtom)
    const revision = store.get(activeRemoteRevisionAtom)
    const navigate = async (): Promise<void> => {
      const alreadyReady =
        store.get(activeRemoteAtom) === request.remote &&
        store.get(openedRemoteAtom) === request.remote
      const landed = alreadyReady
        ? true
        : await store.set(openVaultAtom, {
            remote: request.remote,
            documentIntentId: id,
          })
      if (
        !landed ||
        store.get(documentOpenIntentAtom) !== id ||
        store.get(activeRemoteAtom) !== request.remote ||
        store.get(openedRemoteAtom) !== request.remote
      )
        return
      const destinationRevision = store.get(activeRemoteRevisionAtom)
      const destinationEpoch = store.get(navigationEpochAtom)
      const destinationIsCurrent = () =>
        store.get(documentOpenIntentAtom) === id &&
        store.get(activeRemoteRevisionAtom) === destinationRevision &&
        store.get(navigationEpochAtom) === destinationEpoch &&
        store.get(activeRemoteAtom) === request.remote &&
        store.get(openedRemoteAtom) === request.remote
      const knownPlugin = store
        .get(installedPluginsAtom)
        .some((candidate) => candidate.info.id === request.plugin)
      if (knownPlugin) {
        await store.set(loadVaultSettingsAtom)
        const settings = store.get(vaultSettingsAtom)
        if (
          !destinationIsCurrent() ||
          settings?.remote !== request.remote ||
          settings.settings === undefined
        )
          return
      }
      const events = plugins.find((candidate) => candidate.info.id === request.plugin)?.events
      if (!destinationIsCurrent()) return
      const handler =
        events !== undefined && Object.hasOwn(events, request.name)
          ? events[request.name]
          : undefined
      if (handler && (!knownPlugin || store.get(enabledPluginsAtom).has(request.plugin)))
        handler({ remote: request.remote, payload: request.payload }, store)
    }
    void navigate().catch((error: unknown) => {
      if (
        store.get(documentOpenIntentAtom) !== id ||
        store.get(activeRemoteRevisionAtom) !== revision
      )
        return
      toast.error('Could not open the agent session', {
        description: error instanceof Error ? error.message : String(error),
      })
      void store
        .set(restoreSelectedVaultAtom, {
          request: store.get(openRequestAtom),
          revision,
          documentIntentId: id,
        })
        .catch((restoreError: unknown) => {
          toast.error('Could not restore the selected vault', {
            description:
              restoreError instanceof Error ? restoreError.message : String(restoreError),
          })
        })
    })
  })
  const offLocate = window.holi.vault.onLocate(({ id, remote, path }) => {
    const revision = store.get(activeRemoteRevisionAtom)
    const navigationEpoch = store.get(navigationEpochAtom)
    const valid = () =>
      remote === store.get(activeRemoteAtom) &&
      remote === store.get(openedRemoteAtom) &&
      revision === store.get(activeRemoteRevisionAtom) &&
      navigationEpoch === store.get(navigationEpochAtom)
    if (!valid()) {
      window.holi.vault.located({ id, error: 'The requested vault is not currently displayed.' })
      return
    }
    void settledRect(path).then(
      (rect) =>
        window.holi.vault.located(
          valid() ? { id, rect } : { id, error: 'The request became stale before it was located.' },
        ),
      (err: unknown) => window.holi.vault.located({ id, error: (err as Error).message }),
    )
  })
  const offEvents = plugins.flatMap((plugin) => {
    if (plugin.events === undefined && plugin.backgroundEvents === undefined) return []
    return [
      window.holi.plugin.on(plugin.info.id, ({ remote, name, payload }) => {
        const background = plugin.backgroundEvents
        const handlers =
          background !== undefined && Object.hasOwn(background, name)
            ? background
            : remote === store.get(activeRemoteAtom)
              ? plugin.events
              : undefined
        if (handlers && Object.hasOwn(handlers, name)) handlers[name]!({ remote, payload }, store)
      }),
    ]
  })
  return () => {
    offSelection()
    offSnapshot()
    offSync()
    offHeldBack()
    offCommitted()
    offCommitAuthors()
    offReminder()
    offNavigation()
    offLocate()
    offEvents.forEach((off) => off())
  }
}

export const createDocumentAtom = atom(
  null,
  async (get, set, folder: string): Promise<{ path: string } | { refused: string } | null> => {
    const remote = get(activeRemoteAtom)
    if (!remote) return null
    const made = await trpc.notes.createDocument.mutate({ remote, folder })
    if ('path' in made) await set(loadSnapshotAtom)
    return made
  },
)

export const createFolderAtom = atom(null, async (get, set, path: string) => {
  const remote = get(activeRemoteAtom)
  if (!remote) return
  await trpc.notes.write.mutate({ remote, path: `${path}/${GITKEEP}`, text: '' })
  await set(loadSnapshotAtom)
})

export const retrySyncAtom = atom(null, async (get) => {
  const remote = get(activeRemoteAtom)
  if (remote !== null) await trpc.sync.retry.mutate({ remote })
})

async function restorePoint(): Promise<void> {
  await flushAllBuffers()
  await trpc.sync.commitNow.mutate()
}

function takenPaths(snapshot: VaultSnapshot): Set<string> {
  return new Set(
    [
      ...snapshot.docs.map((doc) => doc.path),
      ...snapshot.files.map((file) => file.path),
      ...Object.values(snapshot.claimed).flatMap(({ items, broken }) =>
        [...items, ...broken].map((item) => item.path),
      ),
      ...snapshot.dirs,
    ].map((known) => known.toLowerCase()),
  )
}

function sharesUnclashed(
  snapshot: VaultSnapshot,
  moves: readonly { from: string; to: string }[],
  folders: readonly { from: string; to: string }[] = [],
): boolean {
  if (movesThatShare([...moves, ...folders]).length === 0) return false
  const taken = takenPaths(snapshot)
  const leaving = new Set(moves.map((move) => move.from.toLowerCase()))
  return !moves.some(
    (move) => taken.has(move.to.toLowerCase()) && !leaving.has(move.to.toLowerCase()),
  )
}

export const renameNoteAtom = atom(
  null,
  async (
    get,
    set,
    {
      from,
      to,
      localLinksOnly,
    }: {
      from: string
      to: string
      localLinksOnly?: boolean
    },
  ) => {
    const remote = get(activeRemoteAtom)
    if (!remote) return
    const share = sharesUnclashed(get(snapshotAtom), [{ from, to }])
    if (share && !(await set(confirmShareAtom, { remote, moves: [{ from, to }] }))) {
      return 'declined'
    }
    if (get(activeRemoteAtom) !== remote) return
    await restorePoint()
    const release = freezeBuffers()
    try {
      await flushAllBuffers()
      await trpc.notes.rename.mutate({
        remote,
        from,
        to,
        ...(localLinksOnly === true ? { localLinksOnly } : {}),
        ...(share ? { share } : {}),
      })
      flushSync(() => {
        set(shellWorkspaceAtom, (ws) =>
          retargetShellTabs(ws, [{ from, to }], get(folderSurfacesAtom)),
        )
      })
      await set(loadSnapshotAtom)
      await trpc.sync.commitNow.mutate()
    } finally {
      release()
    }
  },
)

export const moveNotesAtom = atom(
  null,
  async (
    get,
    set,
    {
      moves,
      folders = [],
      expectedRemote,
      upgradePath,
      validateBeforeMove,
    }: {
      moves: { from: string; to: string }[]
      folders?: { from: string; to: string }[]
      expectedRemote?: string
      upgradePath?: string
      validateBeforeMove?: () => boolean
    },
  ) => {
    const remote = get(activeRemoteAtom)
    const revision = get(activeRemoteRevisionAtom)
    const openRequest = get(openRequestAtom)
    const stillOwned = () =>
      get(activeRemoteAtom) === remote &&
      get(activeRemoteRevisionAtom) === revision &&
      get(openRequestAtom) === openRequest &&
      get(openedRemoteAtom) === remote &&
      (expectedRemote === undefined || remote === expectedRemote)
    const upgradeStillAllowed = () => {
      if (upgradePath === undefined) return true
      const run = get(documentRunsAtom)[upgradePath]
      return get(documentUpgradesAtom).has(upgradePath) && !isRunLive(run)
    }
    if (
      !remote ||
      !stillOwned() ||
      !upgradeStillAllowed() ||
      (moves.length === 0 && folders.length === 0)
    )
      return
    const share = sharesUnclashed(get(snapshotAtom), moves, folders)
    if (share && !(await set(confirmShareAtom, { remote, moves, folders }))) return 'declined'
    if (!stillOwned() || !upgradeStillAllowed()) return
    await flushAllBuffers()
    if (!stillOwned()) return
    await trpc.sync.commitNow.mutate()
    if (!stillOwned()) return
    const release = freezeBuffers()
    try {
      await flushAllBuffers()
      if (
        !stillOwned() ||
        !upgradeStillAllowed() ||
        (validateBeforeMove !== undefined && !validateBeforeMove())
      )
        return
      await trpc.notes.move.mutate({ remote, moves, folders, ...(share ? { share } : {}) })
      if (!stillOwned()) return
      flushSync(() => {
        set(shellWorkspaceAtom, (ws) => retargetShellTabs(ws, moves, get(folderSurfacesAtom)))
      })
      await set(loadSnapshotAtom)
      if (!stillOwned()) return
      await trpc.sync.commitNow.mutate()
    } finally {
      release()
    }
  },
)

export const keepInVaultAtom = atom(
  null,
  async (get, set, path: string, expectedRemote?: string) => {
    if (expectedRemote !== undefined && get(activeRemoteAtom) !== expectedRemote) return
    const kept = keptInVaultPath(path)
    if (kept === null) return
    const taken = takenPaths(get(snapshotAtom))
    let n = 1
    while (taken.has(numberedPath(kept, n).toLowerCase())) n++
    await set(moveNotesAtom, {
      moves: [{ from: path, to: numberedPath(kept, n) }],
      expectedRemote,
    })
  },
)

export const importFilesAtom = atom(
  null,
  async (
    get,
    set,
    sources: string[],
    folder: string,
  ): Promise<{
    imported: string[]
    skipped: { name: string; reason: string }[]
    refused?: string
  }> => {
    const remote = get(activeRemoteAtom)
    if (!remote) return { imported: [], skipped: [] }
    const result = await trpc.notes.importFiles.mutate({ remote, sources, folder })
    await set(loadSnapshotAtom)
    return result
  },
)

export const deleteManyAtom = atom(
  null,
  async (get, set, { paths, folders = [] }: { paths: string[]; folders?: string[] }) => {
    const remote = get(activeRemoteAtom)
    if (!remote || (paths.length === 0 && folders.length === 0)) return
    await restorePoint()
    const release = freezeBuffers()
    try {
      await flushAllBuffers()
      await trpc.notes.deleteMany.mutate({ remote, paths, folders })
      const gone = new Set(paths)
      flushSync(() => {
        set(shellWorkspaceAtom, (ws) => closeTabsWhere(ws, (key) => gone.has(tabPath(key) ?? '')))
      })
      await set(loadSnapshotAtom)
      await trpc.sync.commitNow.mutate()
    } finally {
      release()
    }
  },
)
