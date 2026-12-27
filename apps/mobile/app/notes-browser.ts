import { markdownBody } from '@holi/shared/markdown-body'
import {
  isInIgnoredDir,
  isLocalOnlyPath,
  isSecretPath,
  vaultRelPath,
  type VaultRelPath,
} from '@holi/shared/mobile-path-safety'
import type { NoteMoveResult } from './note-drafts'
import { utf8Decode } from './utf8'

export type NotesBrowser = ReturnType<typeof createNotesBrowser>
type VaultStorage = {
  entries(): Promise<Array<{ path: VaultRelPath; kind: 'file' | 'directory' }>>
  read(path: VaultRelPath): Promise<{ path: VaultRelPath; bytes: Uint8Array }>
  readBounded(
    path: VaultRelPath,
    maxBytes: number,
  ): Promise<{ bytes: Uint8Array; oversized: boolean }>
  create?(path: VaultRelPath, bytes: Uint8Array): Promise<{ path: VaultRelPath; bytes: Uint8Array }>
}

const comparePaths = (left: string, right: string) =>
  left.toLowerCase().localeCompare(right.toLowerCase()) || left.localeCompare(right)
const publicPath = (path: string) =>
  !path.split('/').some((part) => part.startsWith('.')) &&
  !isLocalOnlyPath(path) &&
  !isSecretPath(path) &&
  !isInIgnoredDir(path)
const publicMarkdown = (path: string) => path.toLowerCase().endsWith('.md') && publicPath(path)
const passageReadLimit = 256 * 1024
const searchStopWords = new Set(
  'a an and are as at by can could did do does for from have how in is it my of on or the this to was what when where which who with would'.split(
    ' ',
  ),
)

function passageExcerpt(body: string, terms: string[]): string {
  const normalized = body.replace(/\s+/g, ' ').trim()
  const lower = normalized.toLocaleLowerCase()
  let position = -1
  for (const term of terms) {
    const found = lower.indexOf(term)
    if (found >= 0 && (position < 0 || found < position)) position = found
  }
  if (position < 0) return normalized.slice(0, 360)
  const start = Math.max(0, position - 120)
  const end = Math.min(normalized.length, start + 360)
  return `${start ? '…' : ''}${normalized.slice(start, end)}${end < normalized.length ? '…' : ''}`
}

export function createNotesBrowser(
  storage: VaultStorage,
  metadataFor?: () => import('./note-metadata').NoteMetadata,
  openDraft?: (path: VaultRelPath) => Promise<import('./note-drafts').NoteDraftHandle>,
  relocation?: Pick<
    ReturnType<typeof import('./note-drafts').createNoteDrafts>,
    'move' | 'retryMoveRecovery'
  >,
) {
  let disposed = false
  let metadata: import('./note-metadata').NoteMetadata | undefined
  const getMetadata = () => {
    if (!metadataFor) return undefined
    if (!metadata) metadata = metadataFor()
    return metadata
  }
  const metadataFault = (stage: 'load' | 'recent' | 'favourite') => stage
  const inventory = async () =>
    (await storage.entries())
      .filter((entry) => entry.kind === 'file' && publicMarkdown(entry.path))
      .map((entry) => entry.path)
  const destination = async (
    folder: VaultRelPath | null,
    basename: string,
  ): Promise<VaultRelPath> => {
    const name = basename.trim()
    if (!name || name === '.' || name === '..' || /[\\/\\\\]/.test(name))
      throw new Error('Enter a note name without a path')
    const filename = name.toLowerCase().endsWith('.md') ? name : `${name}.md`
    const path = vaultRelPath(folder ? `${folder}/${filename}` : filename)
    if (!publicMarkdown(path)) throw new Error('Note destination is not public')
    const entries = await storage.entries()
    if (disposed) throw new Error('Notes browser disposed')
    const visible = entries.filter((entry) => publicPath(entry.path))
    if (
      folder !== null &&
      !visible.some((entry) => entry.path === folder && entry.kind === 'directory')
    )
      throw new Error('Folder not found or is not public')
    if (visible.some((entry) => entry.path === path))
      throw new Error('A note already exists at that name')
    return path
  }
  return {
    canMoveNotes: !!relocation,
    async moveNote(
      from: VaultRelPath,
      folder: VaultRelPath | null,
      basename: string,
    ): Promise<NoteMoveResult> {
      if (disposed) throw new Error('Notes browser disposed')
      if (!relocation) throw new Error('Note relocation is unavailable')
      const safe = vaultRelPath(from)
      if (!publicMarkdown(safe)) throw new Error('Source is not a public Markdown note')
      const path = await destination(folder, basename)
      return relocation.move(safe, path)
    },
    async retryMoveRecovery(path: VaultRelPath): Promise<NoteMoveResult> {
      if (disposed) throw new Error('Notes browser disposed')
      if (!relocation) throw new Error('Note relocation is unavailable')
      return relocation.retryMoveRecovery(vaultRelPath(path))
    },
    async search(
      query: string,
      signal?: { readonly aborted: boolean },
    ): Promise<{ paths: VaultRelPath[]; unreadableCount: number }> {
      if (disposed) throw new Error('Notes browser disposed')
      const stopped = () => disposed || signal?.aborted
      if (stopped()) throw new Error('Notes search cancelled')
      const term = query.trim().toLowerCase()
      if (!term) return { paths: [], unreadableCount: 0 }
      const paths = await inventory()
      if (stopped()) throw new Error('Notes search cancelled')
      const matches: VaultRelPath[] = []
      let unreadableCount = 0
      for (const path of [...new Set(paths)].sort(comparePaths)) {
        if (stopped()) throw new Error('Notes search cancelled')
        await new Promise<void>((resolve) => setTimeout(resolve, 0))
        if (stopped()) throw new Error('Notes search cancelled')
        const pathMatches = path.toLowerCase().includes(term)
        if (pathMatches) matches.push(path)
        try {
          const document = await storage.read(path)
          if (stopped()) throw new Error('Notes search cancelled')
          const body = utf8Decode(document.bytes)
          if (!pathMatches && body.toLowerCase().includes(term)) matches.push(path)
        } catch {
          if (stopped()) throw new Error('Notes search cancelled')
          unreadableCount++
        }
      }
      if (stopped()) throw new Error('Notes search cancelled')
      return { paths: matches, unreadableCount }
    },
    async searchPassages(
      question: string,
      signal: { readonly aborted: boolean },
    ): Promise<{ sources: Array<{ path: string; excerpt: string }>; incomplete: boolean }> {
      if (disposed) throw new Error('Notes browser disposed')
      const stopped = () => disposed || signal.aborted
      const assertRunning = () => {
        if (stopped()) throw new Error('Notes search cancelled')
      }
      assertRunning()
      const terms = [
        ...new Set(question.toLowerCase().split(/[\s!-/:-@[-`{-~“”‘’—–…。，？！]+/u)),
      ].filter((term) => term.length > 1 && !searchStopWords.has(term))
      if (!terms.length) return { sources: [], incomplete: false }
      const paths = [...new Set(await inventory())].sort(comparePaths)
      assertRunning()
      const ranked: Array<{ path: VaultRelPath; excerpt: string; score: number }> = []
      let incomplete = false
      for (const path of paths) {
        assertRunning()
        await new Promise<void>((resolve) => setTimeout(resolve, 0))
        assertRunning()
        try {
          const document = await storage.readBounded(path, passageReadLimit)
          assertRunning()
          if (document.oversized) {
            incomplete = true
            continue
          }
          if (document.bytes.includes(0)) {
            incomplete = true
            continue
          }
          const text = utf8Decode(document.bytes).replace(/^\uFEFF/, '')
          const body = markdownBody(text).text
          const searchable = `${path.toLocaleLowerCase()} ${body.toLocaleLowerCase()}`
          const score = terms.reduce((total, term) => {
            if (!searchable.includes(term)) return total
            return total + (path.toLocaleLowerCase().includes(term) ? 2 : 1)
          }, 0)
          if (!score) continue
          const excerpt = passageExcerpt(body, terms)
          if (!excerpt || path.length + excerpt.length > 750) {
            incomplete = true
            continue
          }
          ranked.push({ path, excerpt, score })
          ranked.sort((a, b) => b.score - a.score || comparePaths(a.path, b.path))
          if (ranked.length > 4) {
            ranked.pop()
            incomplete = true
          }
        } catch {
          assertRunning()
          incomplete = true
        }
      }
      assertRunning()
      return { sources: ranked.map(({ path, excerpt }) => ({ path, excerpt })), incomplete }
    },
    async folder(
      path: VaultRelPath | null,
    ): Promise<{ folders: VaultRelPath[]; notes: VaultRelPath[] }> {
      if (disposed) throw new Error('Notes browser disposed')
      const folder = path === null ? null : vaultRelPath(path)
      if (folder !== null && !publicPath(folder)) throw new Error('Folder is not public')
      const storedEntries = await storage.entries()
      if (disposed) throw new Error('Notes browser disposed')
      const entries = storedEntries.filter((entry) => publicPath(entry.path))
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
    async createNote(folder: VaultRelPath | null, basename: string): Promise<VaultRelPath> {
      if (disposed) throw new Error('Notes browser disposed')
      if (!storage.create) throw new Error('Note creation is unavailable')
      const path = await destination(folder, basename)
      const created = await storage.create(path, new Uint8Array())
      return created.path
    },
    async library(): Promise<{
      recents: VaultRelPath[]
      favourites: VaultRelPath[]
      metadataError?: string
    }> {
      if (disposed) throw new Error('Notes browser disposed')
      const paths = await inventory()
      if (disposed) throw new Error('Notes browser disposed')
      try {
        const visible = getMetadata()?.visible(paths)
        return {
          recents: (visible?.recents ?? []).map(vaultRelPath),
          favourites: (visible?.favourites ?? []).map(vaultRelPath),
        }
      } catch {
        return { recents: [], favourites: [], metadataError: metadataFault('load') }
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
      draft?: import('./note-drafts').NoteDraftHandle
      draftError?: string
    }> {
      const safe = vaultRelPath(path)
      if (!publicMarkdown(safe)) throw new Error(`Not a public Markdown note: ${safe}`)
      if (disposed || signal?.aborted) throw new Error('Note read cancelled')
      const paths = await inventory()
      if (disposed || signal?.aborted) throw new Error('Note read cancelled')
      if (!paths.includes(safe)) throw new Error(`Note not found: ${safe}`)
      const document = await storage.read(safe)
      if (disposed || signal?.aborted) throw new Error('Note read cancelled')
      const text = utf8Decode(document.bytes)
      let favourite: boolean | null = null
      let metadataError: string | undefined
      let store: import('./note-metadata').NoteMetadata | undefined
      try {
        store = getMetadata()
        const visible = store?.visible(paths)
        favourite = visible ? visible.favourites.includes(safe) : null
      } catch {
        metadataError = metadataFault('load')
      }
      let draft: import('./note-drafts').NoteDraftHandle | undefined
      let draftError: string | undefined
      if (openDraft) {
        try {
          draft = await openDraft(safe)
          draftError = draft.getState().error
        } catch (error) {
          if (disposed || signal?.aborted) throw new Error('Note read cancelled')
          draftError = error instanceof Error ? error.message : 'Draft unavailable'
        }
      }
      if (disposed || signal?.aborted) throw new Error('Note read cancelled')
      if (!metadataError && store) {
        try {
          store.recent(safe)
        } catch {
          metadataError = metadataFault('recent')
        }
      }
      return {
        path: document.path,
        text,
        favourite,
        ...(draft ? { draft } : {}),
        ...(draftError ? { draftError } : {}),
        ...(metadataError ? { metadataError } : {}),
      }
    },
    setFavourite(
      path: VaultRelPath,
      desired: boolean,
    ): {
      favourite: boolean | null
      metadataError?: string
    } {
      if (disposed) throw new Error('Notes browser disposed')
      const safe = vaultRelPath(path)
      if (!publicMarkdown(safe)) throw new Error(`Not a public Markdown note: ${safe}`)
      try {
        const store = getMetadata()
        if (!store) return { favourite: null, metadataError: 'load' }
        const previous = store.visible([safe]).favourites.includes(safe)
        try {
          store.setFavourite(safe, desired)
          return { favourite: desired }
        } catch {
          return { favourite: previous, metadataError: metadataFault('favourite') }
        }
      } catch {
        return { favourite: null, metadataError: metadataFault('load') }
      }
    },
    dispose() {
      disposed = true
    },
  }
}
