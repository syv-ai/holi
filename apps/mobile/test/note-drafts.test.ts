import { mkdtemp, mkdir, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createNoteDrafts } from '../app/note-drafts'
import { createVaultStorage } from '../app/vault-storage'
import { utf8Decode, utf8Encode } from '../app/utf8'
import { nodeFiles } from './native-files-node'

const roots: string[] = []
const coordinators: ReturnType<typeof createNoteDrafts>[] = []
async function fixture(source = '# Note\noriginal\n') {
  const root = await mkdtemp(join(tmpdir(), 'holi-note-drafts-'))
  roots.push(root)
  const vault = join(root, 'vault')
  await mkdir(vault)
  const storage = createVaultStorage(nodeFiles, { remote: 'holi/notes', root: vault })
  await storage.create('note.md', utf8Encode(source))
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
  const create = (remote = 'holi/notes', branch = 'main') => {
    const drafts = createNoteDrafts({ remote, branch, storage, settings })
    coordinators.push(drafts)
    return drafts
  }
  return { root: vault, storage, values, settings, create }
}
afterEach(async () => {
  await Promise.all(coordinators.splice(0).map((drafts) => drafts.flushAll()))
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

describe('mobile note drafts', () => {
  it('reloads a changed saved note only on request and keeps the previous draft across restart', async () => {
    const f = await fixture()
    const live = await f.create().open('note.md')
    live.change('retained local draft')
    const old = await f.storage.read('note.md')
    await f.storage.save(
      'note.md',
      utf8Encode('---\ntitle: External\n---\nexternal body'),
      old.revision,
    )
    await expect(live.flush()).rejects.toThrow()
    const recovered = await f.create().open('note.md')
    expect(recovered.getState().editable).toBe(false)
    await recovered.reloadSaved!()
    expect(utf8Decode((await f.storage.read('note.md')).bytes)).toBe(
      '---\ntitle: External\n---\nexternal body',
    )
    const reopened = await f.create().open('note.md')
    expect(reopened.getState()).toMatchObject({
      editable: true,
      currentLFBody: 'external body',
      recoveredLFBodies: ['retained local draft'],
    })
    reopened.change('new approved edit')
    await reopened.flush()
    expect(utf8Decode((await f.storage.read('note.md')).bytes)).toBe(
      '---\ntitle: External\n---\nnew approved edit',
    )
    expect((await f.create().open('note.md')).getState().recoveredLFBodies).toEqual([
      'retained local draft',
    ])
  })

  it('does not lose the old draft if recording its recovery fails', async () => {
    const f = await fixture()
    const draft = await f.create().open('note.md')
    draft.change('keep me')
    const old = await f.storage.read('note.md')
    await f.storage.save('note.md', utf8Encode('external'), old.revision)
    await expect(draft.flush()).rejects.toThrow()
    const set = f.settings.set
    f.settings.set = () => {
      throw new Error('settings unavailable')
    }
    await expect(draft.reloadSaved!()).rejects.toThrow('settings unavailable')
    expect(draft.getState()).toMatchObject({ currentLFBody: 'keep me', editable: false })
    expect((await f.create().open('note.md')).getState().currentLFBody).toBe('keep me')
    expect(utf8Decode((await f.storage.read('note.md')).bytes)).toBe('external')
    f.settings.set = set
    await draft.reloadSaved!()
    expect(draft.getState()).toMatchObject({
      currentLFBody: 'external',
      recoveredLFBodies: ['keep me'],
    })
  })
  it('autosaves the latest edit, follows typing during a save, and stops after failure', async () => {
    const f = await fixture()
    const draft = await f.create().open('note.md')
    const statuses: string[] = []
    const unsubscribe = draft.subscribe((state) => statuses.push(state.durability))
    const original = f.storage.save.bind(f.storage)
    let release!: () => void
    let entered!: () => void
    const waiting = new Promise<void>((resolve) => (release = resolve))
    const saving = new Promise<void>((resolve) => (entered = resolve))
    let calls = 0
    f.storage.save = async (...args) => {
      calls++
      if (calls === 1) {
        entered()
        await waiting
      }
      return original(...args)
    }
    draft.change('first')
    await new Promise((resolve) => setTimeout(resolve, 550))
    await saving
    draft.change('latest')
    release()
    const deadline = Date.now() + 3000
    while (Date.now() < deadline) {
      const saved = await f.storage.read('note.md')
      if (utf8Decode(saved.bytes).includes('latest')) break
      await new Promise((resolve) => setTimeout(resolve, 20))
    }
    expect(utf8Decode((await f.storage.read('note.md')).bytes)).toBe('latest')
    expect(calls).toBe(2)
    expect(statuses).toContain('durable-draft')
    expect(draft.getState()).toMatchObject({ dirty: false, durability: 'saved-file' })
    unsubscribe()

    draft.change('failure')
    f.storage.save = async () => {
      calls++
      throw new Error('injected')
    }
    const failureDeadline = Date.now() + 3000
    while (!draft.getState().error && Date.now() < failureDeadline)
      await new Promise((resolve) => setTimeout(resolve, 20))
    expect(draft.getState().error).toBe('injected')
    draft.change('latest after failure')
    expect(draft.getState()).toMatchObject({
      currentLFBody: 'latest after failure',
      durability: 'durable-draft',
      error: 'injected',
    })
    await new Promise((resolve) => setTimeout(resolve, 600))
    expect(calls).toBe(3)
    f.storage.save = original
    await draft.retry()
    expect(utf8Decode((await f.storage.read('note.md')).bytes)).toBe('latest after failure')
  })

  it('resumes autosaving after an explicit flush recovers a failed publication', async () => {
    const f = await fixture()
    const draft = await f.create().open('note.md')
    const original = f.storage.save.bind(f.storage)
    f.storage.save = async () => {
      throw new Error('injected')
    }
    draft.change('recovered by explicit flush')
    await new Promise((resolve) => setTimeout(resolve, 600))
    expect(draft.getState().error).toBe('injected')
    await expect(draft.flush()).rejects.toThrow('injected')

    f.storage.save = original
    await draft.flush()
    expect(draft.getState()).toMatchObject({ dirty: false, durability: 'saved-file' })
    expect(utf8Decode((await f.storage.read('note.md')).bytes)).toBe('recovered by explicit flush')

    draft.change('later automatic save')
    const deadline = Date.now() + 3000
    while (Date.now() < deadline) {
      const saved = await f.storage.read('note.md')
      if (utf8Decode(saved.bytes) === 'later automatic save') break
      await new Promise((resolve) => setTimeout(resolve, 20))
    }
    expect(utf8Decode((await f.storage.read('note.md')).bytes)).toBe('later automatic save')
    expect(draft.getState()).toMatchObject({ dirty: false, durability: 'saved-file' })
  })

  it('does not autosave queued newer typing after a slow save fails', async () => {
    const f = await fixture()
    const draft = await f.create().open('note.md')
    const original = f.storage.save.bind(f.storage)
    let release!: () => void
    let entered!: () => void
    const waiting = new Promise<void>((resolve) => (release = resolve))
    const saving = new Promise<void>((resolve) => (entered = resolve))
    f.storage.save = async () => {
      entered()
      await waiting
      throw new Error('injected')
    }
    draft.change('first')
    const flushing = draft.flush()
    await saving
    draft.change('newer')
    release()
    await expect(flushing).rejects.toThrow('injected')
    await new Promise((resolve) => setTimeout(resolve, 650))
    expect(utf8Decode((await f.storage.read('note.md')).bytes)).toBe('# Note\noriginal\n')
    expect(draft.getState()).toMatchObject({ currentLFBody: 'newer', dirty: true })
    f.storage.save = original
    await draft.retry()
    expect(utf8Decode((await f.storage.read('note.md')).bytes)).toBe('newer')
  })

  it('does not publish an edit reverted before the autosave delay', async () => {
    const f = await fixture()
    const before = await stat(join(f.root, 'note.md'))
    const bytes = await readFile(join(f.root, 'note.md'))
    const draft = await f.create().open('note.md')
    draft.change('temporary edit')
    draft.change('# Note\noriginal\n')
    expect(draft.getState()).toMatchObject({
      currentLFBody: '# Note\noriginal\n',
      dirty: false,
    })
    await new Promise((resolve) => setTimeout(resolve, 600))
    expect((await stat(join(f.root, 'note.md'))).ino).toBe(before.ino)
    expect(await readFile(join(f.root, 'note.md'))).toEqual(bytes)
  })

  it('deduplicates opens and leaves unchanged files untouched', async () => {
    const f = await fixture()
    const before = await stat(join(f.root, 'note.md'))
    const bytes = await readFile(join(f.root, 'note.md'))
    const drafts = f.create()
    const [a, b] = await Promise.all([drafts.open('note.md'), drafts.open('note.md')])
    expect(a).toBe(b)
    await a.flush()
    expect((await stat(join(f.root, 'note.md'))).ino).toBe(before.ino)
    expect(await readFile(join(f.root, 'note.md'))).toEqual(bytes)
    expect(f.values.size).toBe(0)
  })

  it('recovers acknowledged drafts from persistent settings and publishes losslessly', async () => {
    const f = await fixture('\ufeff---\r\ntitle: Note\r\n---\r\nfirst\r\nsecond\r\n')
    const first = await f.create().open('note.md')
    first.change('typed ---\n[[link]]\nnext')
    expect(first.getState().durability).toBe('durable-draft')
    const recovered = await f.create().open('note.md')
    expect(recovered.getState().currentLFBody).toBe('typed ---\n[[link]]\nnext')
    await recovered.flush()
    expect(utf8Decode((await f.storage.read('note.md')).bytes)).toBe(
      '\ufeff---\r\ntitle: Note\r\n---\r\ntyped ---\r\n[[link]]\r\nnext',
    )
    expect(f.values.size).toBe(1)
  })

  it('keeps a typed leading fence as editable body across save and restart', async () => {
    const f = await fixture('# Note\noriginal\n')
    const draft = await f.create().open('note.md')
    draft.change('---\nliteral\n---\nremaining')
    await draft.flush()
    const reopened = await f.create().open('note.md')
    expect(reopened.getState().currentLFBody).toBe('---\nliteral\n---\nremaining')
  })

  it('keeps an unclosed typed leading fence through cold recovery', async () => {
    const f = await fixture('# Note\noriginal\n')
    const draft = await f.create().open('note.md')
    draft.change('---\nliteral')
    await draft.flush()
    expect((await f.create().open('note.md')).getState().currentLFBody).toBe('---\nliteral')
  })

  it('keeps the original newline convention over repeated saves and cold recovery', async () => {
    const f = await fixture('# Note\r\noriginal\r\n')
    const draft = await f.create().open('note.md')
    draft.change('first')
    await draft.flush()
    draft.change('second\nline')
    await draft.flush()
    expect(utf8Decode((await f.storage.read('note.md')).bytes)).toBe('second\r\nline')
    expect((await f.create().open('note.md')).getState().currentLFBody).toBe('second\nline')
  })

  it('keeps the previous acknowledged draft when persistence fails', async () => {
    const f = await fixture()
    const draft = await f.create().open('note.md')
    draft.change('acknowledged')
    const [key, prior] = [...f.values.entries()][0]!
    f.settings.set = () => {
      throw new Error('injected')
    }
    draft.change('newest memory only')
    expect(draft.getState()).toMatchObject({
      currentLFBody: 'newest memory only',
      durability: 'memory-only',
    })
    expect(f.values.get(key)).toBe(prior)
    const recovered = await f.create().open('note.md')
    expect(recovered.getState().currentLFBody).toBe('acknowledged')
  })

  it('does not claim persistence for a reverted body after persistence failure', async () => {
    const f = await fixture()
    const drafts = f.create()
    const draft = await drafts.open('note.md')
    draft.change('B')
    const [key, acknowledged] = [...f.values.entries()][0]!
    let failOnce = true
    f.settings.set = (k, v) => {
      if (failOnce) {
        failOnce = false
        throw new Error('injected')
      }
      f.values.set(k, v)
    }
    draft.change('# Note\noriginal\n')
    expect(draft.getState()).toMatchObject({ durability: 'memory-only', dirty: false })
    expect((await drafts.open('note.md')).getState().currentLFBody).toBe('# Note\noriginal\n')
    expect(f.values.get(key)).toBe(acknowledged)
    await draft.flush()
    expect(draft.getState()).toMatchObject({ dirty: false, durability: 'saved-file' })
  })

  it('persists reverts while an older publication is pending and retries to the newest body', async () => {
    const f = await fixture()
    const draft = await f.create().open('note.md')
    draft.change('A')
    let release!: () => void
    const waiting = new Promise<void>((resolve) => {
      release = resolve
    })
    const original = f.storage.save.bind(f.storage)
    let first = true
    let entered!: () => void
    const saving = new Promise<void>((resolve) => (entered = resolve))
    f.storage.save = async (...args) => {
      if (first) {
        first = false
        entered()
        await waiting
        await original(...args)
        throw new Error('published then rejected')
      }
      return original(...args)
    }
    draft.change('B')
    const flushing = draft.flush()
    await saving
    draft.change('A')
    const recovered = await f.create().open('note.md')
    expect(recovered.getState().currentLFBody).toBe('A')
    release()
    await expect(flushing).rejects.toThrow('published then rejected')
    await draft.flush()
    expect(utf8Decode((await f.storage.read('note.md')).bytes)).toBe('A')
    expect((await f.create().open('note.md')).getState().currentLFBody).toBe('A')
  })

  it('recovers the newest body changed during publication', async () => {
    const f = await fixture()
    const draft = await f.create().open('note.md')
    draft.change('B')
    let release!: () => void
    const waiting = new Promise<void>((resolve) => {
      release = resolve
    })
    const original = f.storage.save.bind(f.storage)
    let entered!: () => void
    const saving = new Promise<void>((resolve) => (entered = resolve))
    f.storage.save = async (...args) => {
      entered()
      await waiting
      return original(...args)
    }
    const flushing = draft.flush()
    await saving
    draft.change('C')
    release()
    await flushing
    expect((await f.create().open('note.md')).getState().currentLFBody).toBe('C')
    await draft.flush()
    expect(utf8Decode((await f.storage.read('note.md')).bytes)).toBe('C')
  })

  it('refreshes clean handles on reopen but retains dirty handles', async () => {
    const f = await fixture()
    const drafts = f.create()
    const priorHandle = await drafts.open('note.md')
    const saved = await f.storage.read('note.md')
    await f.storage.save('note.md', utf8Encode('external B'), saved.revision)
    const refreshed = await drafts.open('note.md')
    expect(refreshed.getState().currentLFBody).toBe('external B')
    priorHandle.change('edit through retained handle')
    expect(refreshed.getState().currentLFBody).toBe('edit through retained handle')
    const dirty = await drafts.open('note.md')
    dirty.change('local A')
    expect((await drafts.open('note.md')).getState().currentLFBody).toBe('local A')
  })

  it('accepts only exact candidate publication during cold recovery', async () => {
    const f = await fixture()
    const draft = await f.create().open('note.md')
    draft.change('candidate')
    const original = f.storage.save.bind(f.storage)
    f.storage.save = async (...args) => {
      await original(...args)
      throw new Error('uncertain publication')
    }
    await expect(draft.flush()).rejects.toThrow('uncertain publication')
    expect((await f.create().open('note.md')).getState().currentLFBody).toBe('candidate')
    const g = await fixture()
    const pending = await g.create().open('note.md')
    pending.change('candidate')
    const gSave = g.storage.save.bind(g.storage)
    g.storage.save = async () => {
      throw new Error('uncertain publication')
    }
    await expect(pending.flush()).rejects.toThrow('uncertain publication')
    g.storage.save = gSave
    const before = await g.storage.read('note.md')
    await g.storage.save(
      'note.md',
      utf8Encode('---\ntitle: other\n---\ncandidate'),
      before.revision,
    )
    expect((await g.create().open('note.md')).getState()).toMatchObject({
      currentLFBody: 'candidate',
      durability: 'durable-draft',
      dirty: true,
    })
    expect((await g.create().open('note.md')).getState().error).toBe(
      'Saved note changed; draft was not replayed',
    )
  })

  it('retains recoverable drafts when the source becomes unreadable', async () => {
    const f = await fixture()
    const draft = await f.create().open('note.md')
    draft.change('recoverable')
    f.storage.read = async () => {
      throw new Error('unreadable')
    }
    const blocked = await f.create().open('note.md')
    expect(blocked.getState()).toMatchObject({
      currentLFBody: 'recoverable',
      durability: 'durable-draft',
      dirty: true,
    })
    await expect(blocked.flush()).rejects.toThrow('Draft recovery is blocked')
  })

  it('recovers case-canonical remote identities', async () => {
    const f = await fixture()
    const upper = f.create('Team/Notes')
    const draft = await upper.open('note.md')
    draft.change('case scoped')
    const lower = f.create('team/notes')
    expect((await lower.open('note.md')).getState().currentLFBody).toBe('case scoped')
  })

  it('blocks editing when acknowledged settings cannot be read', async () => {
    const f = await fixture()
    const first = await f.create().open('note.md')
    first.change('acknowledged draft')
    const prior = new Map(f.values)
    f.settings.get = () => {
      throw new Error('unreadable settings')
    }
    const blocked = await f.create().open('note.md')
    expect(blocked.getState().error).toBeTruthy()
    expect(() => blocked.change('replacement')).toThrow()
    await expect(blocked.flush()).rejects.toThrow()
    expect(f.values).toEqual(prior)
  })

  it('preserves corrupt records and blocks editing', async () => {
    const f = await fixture()
    const prior = await f.create().open('note.md')
    prior.change('acknowledged')
    const key = [...f.values.keys()][0]!
    f.values.set(key, '{broken')
    const handle = await f.create().open('note.md')
    expect(handle.getState().error).toBe('Draft recovery unavailable')
    expect(f.values.get(key)).toBe('{broken')
    expect(() => handle.change('overwrite')).toThrow()
  })

  it('retains drafts on stale publication and permits retry after transient failure', async () => {
    const f = await fixture()
    const draft = await f.create().open('note.md')
    draft.change('changed')
    const original = f.storage.save.bind(f.storage)
    f.storage.save = async () => {
      throw new Error('transient')
    }
    await expect(draft.flush()).rejects.toThrow('transient')
    expect(draft.getState().currentLFBody).toBe('changed')
    f.storage.save = original
    await draft.flush()
    expect(utf8Decode((await f.storage.read('note.md')).bytes)).toContain('changed')
    const stale = await f.create().open('note.md')
    stale.change('stale')
    const current = await f.storage.read('note.md')
    await f.storage.save('note.md', utf8Encode('external'), current.revision)
    await expect(stale.flush()).rejects.toThrow()
    expect(stale.getState()).toMatchObject({ currentLFBody: 'stale', editable: false })
    expect(() => stale.change('replace external edit')).toThrow('Saved note changed')
  })

  it('rejects unsafe paths and keeps scope isolated by remote and branch', async () => {
    const f = await fixture()
    const drafts = f.create()
    await expect(drafts.open('private.local.md')).rejects.toThrow()
    await expect(drafts.open('.env.md')).rejects.toThrow()
    const a = await drafts.open('note.md')
    a.change('branch scoped')
    expect((await f.create('holi/elsewhere').open('note.md')).getState().dirty).toBe(false)
    expect((await f.create('holi/notes', 'other').open('note.md')).getState().dirty).toBe(false)
  })
})
