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

export function createNotesBrowser(storage: VaultStorage) {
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
    async note(path: VaultRelPath): Promise<{ path: VaultRelPath; text: string }> {
      const safe = vaultRelPath(path)
      if (!publicMarkdown(safe)) throw new Error(`Not a public Markdown note: ${safe}`)
      const entries = await storage.entries()
      if (!entries.some((entry) => entry.path === safe && entry.kind === 'file'))
        throw new Error(`Note not found: ${safe}`)
      const document = await storage.read(safe)
      return { path: document.path, text: utf8Decode(document.bytes) }
    },
  }
}
