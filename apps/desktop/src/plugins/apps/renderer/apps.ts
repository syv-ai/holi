import { atom } from 'jotai'
import { selectAtom, unwrap } from 'jotai/utils'
import { appBundleOf } from '@holi/shared'
import { APP_MANIFEST_FILE } from '../shared/manifest'
import { appName } from '../shared/bundle'
import { activeRemoteAtom, byRecency, recentsAtom, snapshotAtom } from '@/plugin-api'
import { appsCap } from './apps-cap'

const ENTRY_FILE = 'index.html'

const rootFilesAtom = atom((get) => {
  const entries = new Set<string>()
  const manifests = new Set<string>()
  for (const file of get(snapshotAtom).files) {
    const bundle = appBundleOf(file.path)
    if (bundle === null) continue
    if (file.path === `${bundle}/${ENTRY_FILE}`) entries.add(bundle)
    else if (file.path === `${bundle}/${APP_MANIFEST_FILE}`) manifests.add(bundle)
  }
  return { entries, manifests }
})

const byName = (a: string, b: string): number =>
  appName(a).localeCompare(appName(b)) || a.localeCompare(b)

export const appPathsAtom = atom((get) => {
  const { entries, manifests } = get(rootFilesAtom)
  return [...entries].filter((p) => manifests.has(p)).sort(byName)
})

const manifestsSignatureAtom = selectAtom(snapshotAtom, (snapshot) =>
  snapshot.files
    .filter((f) => f.path.endsWith(`.app/${APP_MANIFEST_FILE}`))
    .map((f) => `${f.path}@${f.updatedAt}`)
    .join('\n'),
)

const readArchivedAtom = unwrap(
  atom(async (get): Promise<{ signature: string | null; bundles: readonly string[] }> => {
    const remote = get(activeRemoteAtom)
    const signature = get(manifestsSignatureAtom)
    if (remote === null || signature === '') return { signature, bundles: [] }
    const { bundles } = await appsCap.archived(remote).catch(() => ({ bundles: [] as string[] }))
    return { signature, bundles }
  }),
  (previous) => previous ?? { signature: null, bundles: [] },
)

const archiveOverridesAtom = atom<
  Readonly<Record<string, { archived: boolean; signature: string }>>
>({})

export const archivedAppsAtom = selectAtom(
  atom((get) => {
    const read = get(readArchivedAtom)
    const archived = new Set(read.bundles)
    for (const [bundle, o] of Object.entries(get(archiveOverridesAtom))) {
      if (o.signature !== read.signature) continue
      if (o.archived) archived.add(bundle)
      else archived.delete(bundle)
    }
    return get(appPathsAtom).filter((p) => archived.has(p))
  }),
  (paths) => paths,
  (a, b) => a.length === b.length && a.every((p, i) => p === b[i]),
)

export const archiveAppAtom = atom(
  null,
  async (get, set, { id, archived }: { id: string; archived: boolean }): Promise<void> => {
    const remote = get(activeRemoteAtom)
    if (remote === null) throw new Error('No vault is open.')
    const signature = get(manifestsSignatureAtom)
    const before = get(archiveOverridesAtom)
    set(archiveOverridesAtom, { ...before, [id]: { archived, signature } })
    try {
      await appsCap.archive(remote, { bundle: id, archived })
    } catch (err) {
      set(archiveOverridesAtom, (now) => {
        const { [id]: _gone, ...rest } = now
        return rest
      })
      throw err
    }
  },
)

export const appInstancesAtom = selectAtom(
  atom((get) => {
    const archived = new Set(get(archivedAppsAtom))
    const live = get(appPathsAtom).filter((p) => !archived.has(p))
    return byRecency(get(recentsAtom), 'app', live)
  }),
  (paths) => paths,
  (a, b) => a.length === b.length && a.every((p, i) => p === b[i]),
)

export const appOpensAtom = atom<Record<string, number>>({})

export const appCodeGenerationsAtom = atom<Record<string, Record<string, number>>>({})
