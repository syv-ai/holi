import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createVaultStorage } from '../app/vault-storage'
import { createNotesBrowser } from '../app/notes-browser'
import { createNoteMetadata } from '../app/note-metadata'
import { createNoteDrafts } from '../app/note-drafts'
import { vaultRelPath } from '@holi/shared/mobile-path-safety'
import { nodeFiles } from './native-files-node'

const roots: string[] = []
async function root() {
  const path = await mkdtemp(join(tmpdir(), 'holi-notes-browser-'))
  roots.push(path)
  return path
}
afterEach(async () =>
  Promise.all(roots.splice(0).map((path) => rm(path, { recursive: true, force: true }))),
)

describe('notes browser', () => {
  it('creates notes only in the root or an existing public folder and preserves collisions', async () => {
    const base = await root()
    await mkdir(join(base, 'nested'))
    const original = new TextEncoder().encode('keep these bytes')
    await writeFile(join(base, 'existing.md'), original)
    const storage = createVaultStorage(nodeFiles, { remote: 'holi/create', root: base })
    const browser = createNotesBrowser(storage)
    expect(await browser.createNote(null, 'root note')).toBe('root note.md')
    expect(await browser.createNote('nested', 'nested.md')).toBe('nested/nested.md')
    expect((await browser.note('root note.md')).text).toBe('')
    expect((await browser.note('nested/nested.md')).text).toBe('')
    await expect(browser.createNote(null, 'existing')).rejects.toThrow()
    expect(new Uint8Array(await readFile(join(base, 'existing.md')))).toEqual(original)
    for (const [folder, name] of [
      [null, '../escape'],
      [null, '.hidden'],
      [null, 'secret.local'],
      ['missing', 'note'],
      ['.git', 'note'],
    ] as const)
      await expect(browser.createNote(folder, name)).rejects.toThrow()
    browser.dispose()
    await expect(browser.createNote(null, 'after dispose')).rejects.toThrow()
  })

  it('searches public Markdown paths and bodies without changing note metadata', async () => {
    const base = await root()
    await mkdir(join(base, 'nested'))
    await writeFile(join(base, 'USER.md'), 'public profile')
    await writeFile(join(base, 'nested', '雪-note.md'), 'café marker')
    await writeFile(join(base, '.hidden.md'), 'hidden')
    await writeFile(join(base, 'local.local.md'), 'local')
    await writeFile(join(base, '.env.md'), 'secret')
    await mkdir(join(base, '.git'))
    await writeFile(join(base, '.git', 'ignored.md'), 'ignored')
    await writeFile(join(base, 'asset.txt'), 'marker')
    await writeFile(join(base, 'bad.md'), new Uint8Array([0xc3, 0x28]))
    const outside = await root()
    await writeFile(join(outside, 'linked.md'), 'marker')
    await symlink(outside, join(base, 'linked'))
    const browser = createNotesBrowser(
      createVaultStorage(nodeFiles, { remote: 'holi/search', root: base }),
    )
    expect(await browser.search(' CaFÉ ')).toEqual({
      paths: ['nested/雪-note.md'],
      unreadableCount: 1,
    })
    expect(await browser.search('user.md')).toEqual({ paths: ['USER.md'], unreadableCount: 1 })
    expect(await browser.search('MARKER')).toEqual({
      paths: ['nested/雪-note.md'],
      unreadableCount: 1,
    })
    await writeFile(join(base, 'new.md'), 'fresh text')
    await rm(join(base, 'USER.md'))
    expect(await browser.search('fresh')).toEqual({ paths: ['new.md'], unreadableCount: 1 })
  })

  it('marks oversized notes incomplete and continues searching later notes', async () => {
    const base = await root()
    await writeFile(join(base, 'a-large.md'), `needle ${'x'.repeat(300 * 1024)}`)
    await writeFile(join(base, 'z-small.md'), 'needle in a small note')
    const browser = createNotesBrowser(
      createVaultStorage(nodeFiles, { remote: 'holi/bounded-search', root: base }),
    )
    await expect(browser.searchPassages('needle', { aborted: false })).resolves.toEqual({
      sources: [{ path: 'z-small.md', excerpt: 'needle in a small note' }],
      incomplete: true,
    })
  })

  it('retrieves ranked saved-body passages within a bounded public context', async () => {
    const storage = {
      async entries() {
        return [
          { path: vaultRelPath('weak.md'), kind: 'file' as const },
          { path: vaultRelPath('research/strong.md'), kind: 'file' as const },
          { path: vaultRelPath('.hidden/secret.md'), kind: 'file' as const },
        ]
      },
      async read(path: ReturnType<typeof vaultRelPath>) {
        const body =
          path === 'weak.md'
            ? 'The topic appears once.'
            : '---\ntitle: topic topic topic\n---\nThe saved body discusses topic and retrieval.'
        return { path, bytes: new TextEncoder().encode(body) }
      },
      async readBounded(path: ReturnType<typeof vaultRelPath>, maxBytes: number) {
        const document = await this.read(path)
        return document.bytes.length > maxBytes
          ? { bytes: document.bytes.slice(0, maxBytes), oversized: true }
          : { bytes: document.bytes, oversized: false }
      },
    }
    const browser = createNotesBrowser(storage)
    expect(await browser.searchPassages('topic retrieval', { aborted: false })).toEqual({
      sources: [
        {
          path: 'research/strong.md',
          excerpt: 'The saved body discusses topic and retrieval.',
        },
        { path: 'weak.md', excerpt: 'The topic appears once.' },
      ],
      incomplete: false,
    })
  })

  it('retains path matches for unreadable notes without joining path and body text', async () => {
    const base = await root()
    await writeFile(join(base, 'needle.md'), new Uint8Array([0xc3, 0x28]))
    await writeFile(join(base, 'needle-blocked.md'), 'needle in body')
    await writeFile(join(base, 'seam.md'), 'body')
    const storage = createVaultStorage(nodeFiles, { remote: 'holi/search-errors', root: base })
    const read = storage.read.bind(storage)
    const browser = createNotesBrowser({
      entries: storage.entries,
      async read(path) {
        if (path === 'needle-blocked.md') throw new Error('unreadable')
        return read(path)
      },
    })
    expect(await browser.search('needle')).toEqual({
      paths: ['needle-blocked.md', 'needle.md'],
      unreadableCount: 2,
    })
    expect(await browser.search('seam.md\nbody')).toEqual({ paths: [], unreadableCount: 2 })
    let enumerated = false
    const emptyQueryBrowser = createNotesBrowser({
      async entries() {
        enumerated = true
        return storage.entries()
      },
      read,
    })
    expect(await emptyQueryBrowser.search('  ')).toEqual({ paths: [], unreadableCount: 0 })
    expect(enumerated).toBe(false)
  })

  it('loads and browses on native runtimes without Intl', async () => {
    const base = await root()
    await writeFile(join(base, 'zeta.md'), 'last')
    await writeFile(join(base, 'Alpha.md'), 'first')
    vi.stubGlobal('Intl', undefined)
    try {
      vi.resetModules()
      const { createNotesBrowser: nativeBrowser } = await import('../app/notes-browser')
      const browser = nativeBrowser(
        createVaultStorage(nodeFiles, { remote: 'holi/native', root: base }),
      )
      expect(await browser.folder(null)).toEqual({ folders: [], notes: ['Alpha.md', 'zeta.md'] })
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('lists immediate folders and public markdown notes with exact source text', async () => {
    const base = await root()
    await mkdir(join(base, 'Empty'))
    await mkdir(join(base, 'Assets'))
    await writeFile(join(base, 'Assets', 'image.png'), new Uint8Array([0, 1]))
    await mkdir(join(base, 'nested'))
    const bytes = new TextEncoder().encode('\uFEFF---\r\ntitle: 雪\r\n---\r\n[[Link]]\r\n')
    await writeFile(join(base, 'nested', '同名.md'), bytes)
    await writeFile(join(base, 'same.md'), 'root')
    const browser = createNotesBrowser(
      createVaultStorage(nodeFiles, { remote: 'holi/notes', root: base }),
    )
    expect(await browser.folder(null)).toEqual({
      folders: ['Assets', 'Empty', 'nested'],
      notes: ['same.md'],
    })
    expect(await browser.folder('nested')).toEqual({ folders: [], notes: ['nested/同名.md'] })
    expect(await browser.note('nested/同名.md')).toMatchObject({
      path: 'nested/同名.md',
      text: '\uFEFF---\r\ntitle: 雪\r\n---\r\n[[Link]]\r\n',
      favourite: null,
    })
    expect(new Uint8Array(await readFile(join(base, 'nested', '同名.md')))).toEqual(bytes)
  })

  it('recovers from a real enumeration error on retry', async () => {
    const base = await root()
    await writeFile(join(base, 'ok.md'), 'ready')
    let fail = true
    const adapter = {
      ...nodeFiles,
      async list(path: string) {
        if (fail) {
          fail = false
          throw new Error('temporary filesystem failure')
        }
        return nodeFiles.list(path)
      },
    }
    const browser = createNotesBrowser(
      createVaultStorage(adapter, { remote: 'holi/retry', root: base }),
    )
    await expect(browser.folder(null)).rejects.toThrow('temporary filesystem failure')
    expect(await browser.folder(null)).toEqual({ folders: [], notes: ['ok.md'] })
  })

  it('records only successfully decoded reads and reconstructs metadata', async () => {
    const base = await root()
    await writeFile(join(base, 'ok.md'), 'ready')
    await writeFile(join(base, 'bad.md'), new Uint8Array([0xc3, 0x28]))
    const values = new Map<string, string>()
    const adapter = {
      get: (key: string) => values.get(key),
      set: (key: string, value: string) => values.set(key, value),
    }
    const metadataFor = () => createNoteMetadata(adapter, 'holi/recency')
    const browser = createNotesBrowser(
      createVaultStorage(nodeFiles, { remote: 'holi/recency', root: base }),
      metadataFor,
    )
    await expect(browser.note('bad.md')).rejects.toThrow()
    expect(await browser.note('ok.md')).toMatchObject({ text: 'ready', favourite: false })
    expect((await browser.library()).recents).toEqual(['ok.md'])
    const reopened = createNotesBrowser(
      createVaultStorage(nodeFiles, { remote: 'holi/recency', root: base }),
      metadataFor,
    )
    expect((await reopened.library()).recents).toEqual(['ok.md'])
    expect((await reopened.note('ok.md')).favourite).toBe(false)
    const isolated = createNotesBrowser(
      createVaultStorage(nodeFiles, { remote: 'holi/other', root: base }),
      () => createNoteMetadata(adapter, 'holi/other'),
    )
    expect(await isolated.library()).toEqual({ recents: [], favourites: [] })
  })

  it('keeps content readable without allowing malformed metadata to be overwritten', async () => {
    const base = await root()
    await writeFile(join(base, 'ok.md'), 'ready')
    const values = new Map([['holi.note-metadata:holi/malformed', '{']])
    const metadataFor = () =>
      createNoteMetadata(
        {
          get: (key) => values.get(key),
          set: (key, value) => values.set(key, value),
        },
        'holi/malformed',
      )
    const browser = createNotesBrowser(
      createVaultStorage(nodeFiles, { remote: 'holi/malformed', root: base }),
      metadataFor,
    )
    expect(await browser.note('ok.md')).toMatchObject({
      text: 'ready',
      favourite: null,
      metadataError: 'load',
    })
    expect((await browser.library()).metadataError).toBe('load')
    expect(values.get('holi.note-metadata:holi/malformed')).toBe('{')
  })

  it('preserves the previous favourite value after failed writes and retries', async () => {
    const base = await root()
    await writeFile(join(base, 'ok.md'), 'ready')
    const values = new Map<string, string>()
    let fail = false
    const metadataFor = () =>
      createNoteMetadata(
        {
          get: (key) => values.get(key),
          set: (key, value) => {
            if (fail) throw new Error('private storage detail')
            values.set(key, value)
          },
        },
        'holi/favourite',
      )
    const browser = createNotesBrowser(
      createVaultStorage(nodeFiles, { remote: 'holi/favourite', root: base }),
      metadataFor,
    )
    expect(browser.setFavourite('ok.md', true)).toEqual({ favourite: true })
    fail = true
    expect(browser.setFavourite('ok.md', false)).toEqual({
      favourite: true,
      metadataError: 'favourite',
    })
    fail = false
    expect(browser.setFavourite('ok.md', false)).toEqual({ favourite: false })
    expect((await browser.note('ok.md')).favourite).toBe(false)
  })

  it('leaves recency unchanged for failed, aborted, and disposed reads', async () => {
    const base = await root()
    await writeFile(join(base, 'ok.md'), 'ready')
    const values = new Map<string, string>()
    const metadataFor = () =>
      createNoteMetadata(
        { get: (key) => values.get(key), set: (key, value) => values.set(key, value) },
        'holi/reads',
      )
    const storage = createVaultStorage(nodeFiles, { remote: 'holi/reads', root: base })
    const delayedRead = storage.read.bind(storage)
    let release!: () => void
    let announce!: () => void
    let reachedRead = new Promise<void>((resolve) => (announce = resolve))
    let delayed = false
    const wrapped = {
      entries: storage.entries,
      async read(path: Parameters<typeof storage.read>[0]) {
        if (delayed) {
          announce()
          await new Promise<void>((resolve) => (release = resolve))
        }
        return delayedRead(path)
      },
    }
    const browser = createNotesBrowser(wrapped, metadataFor)
    const failed = createNotesBrowser(
      {
        entries: storage.entries,
        read: async () => {
          throw new Error('read')
        },
      },
      metadataFor,
    )
    await expect(failed.note('ok.md')).rejects.toThrow()
    await expect(browser.note('missing.md')).rejects.toThrow()
    const aborted = { aborted: false }
    delayed = true
    const pending = browser.note('ok.md', aborted)
    await reachedRead
    aborted.aborted = true
    release()
    await expect(pending).rejects.toThrow()
    expect((await browser.library()).recents).toEqual([])
    delayed = true
    reachedRead = new Promise<void>((resolve) => (announce = resolve))
    const disposedRead = browser.note('ok.md')
    await reachedRead
    browser.dispose()
    release()
    await expect(disposedRead).rejects.toThrow()
    await expect(browser.folder(null)).rejects.toThrow()
    await expect(browser.library()).rejects.toThrow()
    expect(() => browser.setFavourite('ok.md', true)).toThrow()
  })

  it('filters favourites and recents to notes in the current vault inventory', async () => {
    const base = await root()
    await writeFile(join(base, 'here.md'), 'here')
    const values = new Map<string, string>()
    const metadata = createNoteMetadata(
      {
        get: (key) => values.get(key),
        set: (key, value) => values.set(key, value),
      },
      'holi/filter',
    )
    metadata.setFavourite('missing.md', true)
    metadata.recent('missing.md')
    const browser = createNotesBrowser(
      createVaultStorage(nodeFiles, { remote: 'holi/filter', root: base }),
      () => metadata,
    )
    expect(await browser.library()).toEqual({ recents: [], favourites: [] })
  })

  it('keeps saved previews available when a draft cannot open and shares draft state across browsers', async () => {
    const base = await root()
    const malformed = ['\uFEFF---', 'open: true', 'Body'].join('\n')
    await writeFile(join(base, 'note.md'), malformed)
    const storage = createVaultStorage(nodeFiles, { remote: 'holi/drafts', root: base })
    const values = new Map<string, string>()
    const settings = {
      get: (key: string) => values.get(key),
      set: (key: string, value: string) => values.set(key, value),
      remove: (key: string) => values.delete(key),
    }
    const drafts = createNoteDrafts({ remote: 'holi/drafts', branch: 'main', storage, settings })
    const metadata = () => createNoteMetadata(settings, 'holi/drafts')
    const first = createNotesBrowser(storage, metadata, drafts.open)
    const preview = await first.note('note.md')
    expect(preview).toMatchObject({ text: malformed, favourite: false })
    expect(preview.draftError).toBeTruthy()
    expect(await first.search('open')).toEqual({ paths: ['note.md'], unreadableCount: 0 })
    expect((await first.library()).recents).toEqual(['note.md'])
    first.dispose()
    const second = createNotesBrowser(storage, metadata, drafts.open)
    expect((await second.note('note.md')).text).toBe(malformed)
    second.dispose()
  })

  it('retains the newest draft and pending publication across browser replacement', async () => {
    const base = await root()
    await writeFile(join(base, 'note.md'), 'saved')
    const storage = createVaultStorage(nodeFiles, { remote: 'holi/owned-drafts', root: base })
    const values = new Map<string, string>()
    const settings = {
      get: (key: string) => values.get(key),
      set: (key: string, value: string) => values.set(key, value),
      remove: (key: string) => values.delete(key),
    }
    const drafts = createNoteDrafts({
      remote: 'holi/owned-drafts',
      branch: 'main',
      storage,
      settings,
    })
    const first = createNotesBrowser(storage, undefined, drafts.open)
    const draft = (await first.note('note.md')).draft!
    draft.change('older pending save')
    let entered!: () => void
    let release!: () => void
    const saving = new Promise<void>((resolve) => (entered = resolve))
    const released = new Promise<void>((resolve) => (release = resolve))
    const save = storage.save
    storage.save = async (...args) => {
      entered()
      await released
      return save(...args)
    }
    const pending = draft.flush()
    await saving
    first.dispose()
    const second = createNotesBrowser(storage, undefined, drafts.open)
    const reopened = await second.note('note.md')
    expect(reopened.text).toBe('saved')
    reopened.draft!.change('newest edit')
    release()
    await pending
    second.dispose()
    const third = createNotesBrowser(storage, undefined, drafts.open)
    const retained = await third.note('note.md')
    expect(retained.text).toBe('older pending save')
    expect(retained.draft!.getState()).toMatchObject({ currentLFBody: 'newest edit', dirty: true })
    await retained.draft!.flush()
    expect(await readFile(join(base, 'note.md'), 'utf8')).toBe('newest edit')
    third.dispose()
  })

  it('does not deliver a draft result after cancellation during draft opening', async () => {
    const base = await root()
    await writeFile(join(base, 'note.md'), 'saved')
    const storage = createVaultStorage(nodeFiles, { remote: 'holi/draft-cancel', root: base })
    let release!: () => void
    let started!: () => void
    const opened = new Promise<void>((resolve) => (started = resolve))
    const values = new Map<string, string>()
    const settings = {
      get: (key: string) => values.get(key),
      set: (key: string, value: string) => values.set(key, value),
      remove: (key: string) => values.delete(key),
    }
    const metadata = createNoteMetadata(settings, 'holi/draft-cancel')
    const drafts = createNoteDrafts({
      remote: 'holi/draft-cancel',
      branch: 'main',
      storage,
      settings,
    })
    const browser = createNotesBrowser(
      storage,
      () => metadata,
      async () => {
        started()
        await new Promise<void>((resolve) => (release = resolve))
        return drafts.open('note.md')
      },
    )
    const signal = { aborted: false }
    const pending = browser.note('note.md', signal)
    await opened
    signal.aborted = true
    release()
    await expect(pending).rejects.toThrow('Note read cancelled')
    expect((await browser.library()).recents).toEqual([])
  })

  it('creates a draft whose flushed LF body survives a cold browser reopen', async () => {
    const base = await root()
    const original = new TextEncoder().encode('keep these bytes')
    await writeFile(join(base, 'unrelated.md'), original)
    const storage = createVaultStorage(nodeFiles, { remote: 'holi/create-draft', root: base })
    const values = new Map<string, string>()
    const settings = {
      get: (key: string) => values.get(key),
      set: (key: string, value: string) => values.set(key, value),
      remove: (key: string) => values.delete(key),
    }
    const drafts = createNoteDrafts({
      remote: 'holi/create-draft',
      branch: 'main',
      storage,
      settings,
    })
    const first = createNotesBrowser(storage, undefined, drafts.open)
    await first.createNote(null, 'note')
    const draft = (await first.note('note.md')).draft!
    draft.change('edited\nbody')
    await draft.flush()
    first.dispose()
    const reopenedDrafts = createNoteDrafts({
      remote: 'holi/create-draft',
      branch: 'main',
      storage,
      settings,
    })
    const reopened = createNotesBrowser(storage, undefined, reopenedDrafts.open)
    expect((await reopened.note('note.md')).draft!.getState().currentLFBody).toBe('edited\nbody')
    expect(await readFile(join(base, 'note.md'), 'utf8')).toBe('edited\nbody')
    expect(new Uint8Array(await readFile(join(base, 'unrelated.md')))).toEqual(original)
  })

  it('refuses creation if an inventoried destination folder disappears', async () => {
    const base = await root()
    await mkdir(join(base, 'gone'))
    const storage = createVaultStorage(
      nodeFiles,
      { remote: 'holi/create-gone', root: base },
      { createParents: false },
    )
    const entries = storage.entries.bind(storage)
    let removed = false
    const browser = createNotesBrowser({
      async entries() {
        const result = await entries()
        if (!removed) {
          removed = true
          await rm(join(base, 'gone'), { recursive: true })
        }
        return result
      },
      read: storage.read,
      create: storage.create,
    })
    await expect(browser.createNote('gone', 'note')).rejects.toThrow()
    await expect(readFile(join(base, 'gone', 'note.md'))).rejects.toThrow()
    await expect(readFile(join(base, 'note.md'))).rejects.toThrow()
  })

  it('returns a successful in-flight create after browser disposal', async () => {
    const base = await root()
    const storage = createVaultStorage(nodeFiles, { remote: 'holi/create-dispose', root: base })
    const create = storage.create.bind(storage)
    let release!: () => void
    let entered!: () => void
    const started = new Promise<void>((resolve) => (entered = resolve))
    const browser = createNotesBrowser({
      entries: storage.entries,
      read: storage.read,
      async create(...args) {
        entered()
        await new Promise<void>((resolve) => (release = resolve))
        return create(...args)
      },
    })
    const pending = browser.createNote(null, 'note')
    await started
    browser.dispose()
    release()
    await expect(pending).resolves.toBe('note.md')
    expect(await readFile(join(base, 'note.md'), 'utf8')).toBe('')
  })

  it('preserves a file after failed create and allows an explicit retry', async () => {
    const base = await root()
    const original = new TextEncoder().encode('keep')
    await writeFile(join(base, 'existing.md'), original)
    const storage = createVaultStorage(nodeFiles, { remote: 'holi/create-retry', root: base })
    const create = storage.create.bind(storage)
    let fail = true
    const browser = createNotesBrowser({
      entries: storage.entries,
      read: storage.read,
      async create(...args) {
        if (fail) {
          fail = false
          throw new Error('temporary filesystem failure')
        }
        return create(...args)
      },
    })
    await expect(browser.createNote(null, 'new')).rejects.toThrow('temporary filesystem failure')
    expect(new Uint8Array(await readFile(join(base, 'existing.md')))).toEqual(original)
    expect(await browser.createNote(null, 'new')).toBe('new.md')
    expect(await readFile(join(base, 'new.md'), 'utf8')).toBe('')
  })

  it('rejects file-as-folder and missing paths and excludes private entries', async () => {
    const base = await root()
    await mkdir(join(base, '.private'))
    await writeFile(join(base, '.private', 'hidden.md'), 'hidden')
    await mkdir(join(base, '.git'))
    await writeFile(join(base, '.git', 'ignored.md'), 'x')
    await writeFile(join(base, 'private.local.md'), 'x')
    await writeFile(join(base, '.env'), 'x')
    await writeFile(join(base, 'asset.bin'), new Uint8Array([1]))
    await writeFile(join(base, 'file.md'), 'x')
    const outside = await root()
    await writeFile(join(outside, 'escaped.md'), 'x')
    await symlink(outside, join(base, 'linked'))
    const browser = createNotesBrowser(
      createVaultStorage(nodeFiles, { remote: 'holi/private', root: base }),
    )
    expect(await browser.folder(null)).toEqual({ folders: [], notes: ['file.md'] })
    await expect(browser.folder('.private')).rejects.toThrow()
    await expect(browser.note('.private/hidden.md')).rejects.toThrow()
    await expect(browser.folder('file.md')).rejects.toThrow()
    await expect(browser.folder('missing')).rejects.toThrow()
    await expect(browser.note('linked/escaped.md')).rejects.toThrow()
  })
})

it('moves through the coordinator using public existing destinations and shares updated library metadata', async () => {
  const base = await root()
  await mkdir(join(base, 'folder'))
  await writeFile(join(base, 'note.md'), '[[note.md]]')
  const storage = createVaultStorage(
    nodeFiles,
    { remote: 'holi/move', root: base },
    { createParents: false },
  )
  const values = new Map<string, string>()
  const settings = {
    get: (key: string) => values.get(key),
    set: (key: string, value: string) => {
      values.set(key, value)
    },
    remove: (key: string) => {
      values.delete(key)
    },
  }
  const metadata = createNoteMetadata(settings, 'holi/move')
  const drafts = createNoteDrafts({
    remote: 'holi/move',
    branch: 'main',
    storage,
    settings,
    metadataFor: () => metadata,
  })
  const browser = createNotesBrowser(storage, () => metadata, drafts.open, drafts)
  const source = await browser.note('note.md')
  browser.setFavourite('note.md', true)
  expect(browser.canMoveNotes).toBe(true)
  for (const [folder, name] of [
    [null, '../escape'],
    [null, '.hidden'],
    [null, 'secret.local'],
    ['missing', 'name'],
    ['.git', 'name'],
    ['note.md', 'name'],
  ] as const)
    await expect(browser.moveNote('note.md', folder, name)).rejects.toThrow()
  const moved = await browser.moveNote('note.md', 'folder', 'Renamed')
  expect(moved.path).toBe('folder/Renamed.md')
  expect(moved.draft).toBe(source.draft)
  expect(moved.draft.getState().currentLFBody).toBe('[[folder/Renamed.md]]')
  expect(await browser.library()).toEqual({
    recents: ['folder/Renamed.md'],
    favourites: ['folder/Renamed.md'],
  })
  expect(await browser.folder('folder')).toEqual({ folders: [], notes: ['folder/Renamed.md'] })
  browser.dispose()
  await expect(browser.moveNote('folder/Renamed.md', null, 'again')).rejects.toThrow()
  await expect(browser.retryMoveRecovery('folder/Renamed.md')).rejects.toThrow()
})

it('keeps read-only browser adapters compatible without claiming relocation support', async () => {
  const browser = createNotesBrowser({
    entries: async () => [{ path: 'note.md', kind: 'file' }],
    read: async (path) => ({ path, bytes: new TextEncoder().encode('read only') }),
  })
  expect(browser.canMoveNotes).toBe(false)
  expect((await browser.note('note.md')).text).toBe('read only')
  await expect(browser.moveNote('note.md', null, 'renamed')).rejects.toThrow()
  await expect(browser.retryMoveRecovery('note.md')).rejects.toThrow()
})
