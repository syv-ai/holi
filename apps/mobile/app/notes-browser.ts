import {
  isInIgnoredDir,
  isLocalOnlyPath,
  isSecretPath,
  vaultRelPath,
  type VaultRelPath,
} from '@holi/shared/mobile-path-safety'
import { utf8Decode } from './utf8'

export type NotesBrowser = ReturnType<typeof createNotesBrowser>
type VaultStorage = {
  entries(): Promise<Array<{ path: VaultRelPath; kind: 'file' | 'directory' }>>
  read(path: VaultRelPath): Promise<{ path: VaultRelPath; bytes: Uint8Array }>
}

const comparePaths = (left: string, right: string) =>
  left.toLowerCase().localeCompare(right.toLowerCase()) || left.localeCompare(right)
const publicPath = (path: string) =>
  !path.split('/').some((part) => part.startsWith('.')) &&
  !isLocalOnlyPath(path) &&
  !isSecretPath(path) &&
  !isInIgnoredDir(path)
const publicMarkdown = (path: string) => path.toLowerCase().endsWith('.md') && publicPath(path)

export function createNotesBrowser(
  storage: VaultStorage,
  metadataFor?: () => import('./note-metadata').NoteMetadata,
) {
  let disposed = false
  let metadata: import('./note-metadata').NoteMetadata | undefined
  const getMetadata = () => {
    if (!metadataFor) return undefined
    if (!metadata) metadata = metadataFor()
    return metadata
  }
  const metadataFault = (error: unknown) =>
    error instanceof Error ? error.message : 'Note metadata is unavailable'
  const inventory = async () =>
    (await storage.entries())
      .filter((entry) => entry.kind === 'file' && publicMarkdown(entry.path))
      .map((entry) => entry.path)
  return {
    async folder(
      path: VaultRelPath | null,
    ): Promise<{ folders: VaultRelPath[]; notes: VaultRelPath[] }> {
      const folder = path === null ? null : vaultRelPath(path)
      if (folder !== null && !publicPath(folder)) throw new Error('Folder is not public')
      const entries = (await storage.entries()).filter((entry) => publicPath(entry.path))
      if (
        folder !== null &&
        !entries.some((entry) => entry.path === folder && entry.kind === 'directory')
      ) {
        if (entries.some((entry) => entry.path === folder && entry.kind === 'file'))
          throw new Error(`Not a folder: ${folder}`)
        throw new Error(`Folder not found: ${folder}`)
      }
      const prefix = folder === null ? '' : `${folder}/`
      const immediate = entries.filter((entry) => {
        if (!entry.path.startsWith(prefix)) return false
        return !entry.path.slice(prefix.length).includes('/')
      })
      const folders = immediate
        .filter((entry) => entry.kind === 'directory')
        .map((entry) => entry.path)
        .sort(comparePaths)
      const notes = immediate
        .filter((entry) => entry.kind === 'file' && publicMarkdown(entry.path))
        .map((entry) => entry.path)
        .sort(comparePaths)
      return { folders, notes }
    },
    async library(): Promise<{
      recents: VaultRelPath[]
      favourites: VaultRelPath[]
      metadataError?: string
    }> {
      const paths = await inventory()
      try {
        const visible = getMetadata()?.visible(paths)
        return {
          recents: (visible?.recents ?? []).map(vaultRelPath),
          favourites: (visible?.favourites ?? []).map(vaultRelPath),
        }
      } catch (error) {
        return { recents: [], favourites: [], metadataError: metadataFault(error) }
      }
    },
    async note(
      path: VaultRelPath,
      signal?: { readonly aborted: boolean },
    ): Promise<{
      path: VaultRelPath
      text: string
      favourite: boolean | null
      metadataError?: string
    }> {
      const safe = vaultRelPath(path)
      if (!publicMarkdown(safe)) throw new Error(`Not a public Markdown note: ${safe}`)
      if (disposed || signal?.aborted) throw new Error('Note read cancelled')
      const paths = await inventory()
      if (!paths.includes(safe)) throw new Error(`Note not found: ${safe}`)
      const document = await storage.read(safe)
      if (disposed || signal?.aborted) throw new Error('Note read cancelled')
      let favourite: boolean | null = null
      let metadataError: string | undefined
      try {
        const visible = getMetadata()?.visible(paths)
        favourite = visible ? visible.favourites.includes(safe) : null
        if (!disposed && !signal?.aborted) getMetadata()?.recent(safe)
      } catch (error) {
        metadataError = metadataFault(error)
      }
      if (disposed || signal?.aborted) throw new Error('Note read cancelled')
      return {
        path: document.path,
        text: utf8Decode(document.bytes),
        favourite,
        ...(metadataError ? { metadataError } : {}),
      }
    },
    setFavourite(
      path: VaultRelPath,
      desired: boolean,
    ): {
      favourite: boolean
      metadataError?: string
    } {
      const safe = vaultRelPath(path)
      if (!publicMarkdown(safe)) throw new Error(`Not a public Markdown note: ${safe}`)
      try {
        getMetadata()?.setFavourite(safe, desired)
        return { favourite: desired }
      } catch (error) {
        return { favourite: false, metadataError: metadataFault(error) }
      }
    },
    dispose() {
      disposed = true
    },
  }
}
