import { mkdtemp, mkdir, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createNoteMetadata } from '../app/note-metadata'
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
    keys: () => [...values.keys()],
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
  it('refuses approval if storage changed outside the editor', async () => {
    const f = await fixture()
    const draft = await f.create().open('note.md')
    const before = draft.getState()
    const file = await f.storage.read('note.md')
    await f.storage.save('note.md', utf8Encode('external'), file.revision)
    expect(
      await draft.approveIfCurrent?.(before.currentLFBody, before.savedSource, 'obsolete'),
    ).toBe(false)
    expect(draft.getState().currentLFBody).toBe(before.currentLFBody)
    expect(utf8Decode((await f.storage.read('note.md')).bytes)).toBe('external')
  })
  it('revalidates storage before an approved replacement and saves it durably', async () => {
    const f = await fixture()
    const draft = await f.create().open('note.md')
    const captured = draft.getState()
    expect(
      await draft.approveIfCurrent?.(captured.currentLFBody, captured.savedSource, 'approved'),
    ).toBe(true)
    expect(
      await draft.approveIfCurrent?.(captured.currentLFBody, captured.savedSource, 'stale'),
    ).toBe(false)
    expect(utf8Decode((await f.storage.read('note.md')).bytes)).toContain('approved')
    expect(utf8Decode((await f.storage.read('note.md')).bytes)).not.toContain('stale')
  })
  it('publishes the retained draft before committing and reports typing during the commit', async () => {
    const f = await fixture()
    let release!: () => void
    const commit = vi.fn(async () => {
      await new Promise<void>((resolve) => (release = resolve))
      return {
        outcome: 'committed' as const,
        branch: 'main',
        commitOID: 'a'.repeat(40),
        treeOID: 'b'.repeat(40),
        parentOID: 'c'.repeat(40),
      }
    })
    const drafts = createNoteDrafts({
      remote: 'holi/notes',
      branch: 'main',
      storage: f.storage,
      settings: f.settings,
      commitWorkingCopy: commit,
    })
    coordinators.push(drafts)
    const draft = await drafts.open('note.md')
    draft.change('checkpoint body')
    const pending = drafts.checkpoint({
      message: 'checkpoint',
      author: { name: 'Ada', email: 'ada@example.com' },
    })
    await vi.waitFor(async () => {
      expect(utf8Decode((await f.storage.read('note.md')).bytes)).toContain('checkpoint body')
    })
    draft.change('newer body')
    const laterPublication = draft.flush()
    expect(utf8Decode((await f.storage.read('note.md')).bytes)).toBe('checkpoint body')
    release()
    await expect(pending).resolves.toMatchObject({ commit: { branch: 'main' }, pending: true })
    await laterPublication
    expect(utf8Decode((await f.storage.read('note.md')).bytes)).toBe('newer body')
  })

  it('recovers native Git before checkpoint storage reads and fails closed on refusal', async () => {
    const f = await fixture()
    const retained = await f.create().open('note.md')
    retained.change('retained before native recovery')
    let recoveryPending = true
    const read = f.storage.read.bind(f.storage)
    f.storage.read = async (path) => {
      if (recoveryPending) throw new Error('Git recovery is pending')
      return read(path)
    }
    const commit = vi.fn(async () => ({
      outcome: 'committed' as const,
      branch: 'main',
      commitOID: 'a'.repeat(40),
      treeOID: 'b'.repeat(40),
      parentOID: 'c'.repeat(40),
    }))
    let recoveryCalls = 0
    const drafts = createNoteDrafts({
      remote: 'holi/notes',
      branch: 'main',
      storage: f.storage,
      settings: f.settings,
      recoverBeforeCheckpoint: async () => {
        recoveryCalls++
        throw new Error('recovery refused')
      },
      commitWorkingCopy: commit,
    })
    coordinators.push(drafts)
    await expect(
      drafts.checkpoint({
        message: 'checkpoint',
        author: { name: 'Ada', email: 'ada@example.com' },
      }),
    ).rejects.toThrow('recovery refused')
    expect(recoveryCalls).toBe(1)
    expect(commit).not.toHaveBeenCalled()
    const retry = createNoteDrafts({
      remote: 'holi/notes',
      branch: 'main',
      storage: f.storage,
      settings: f.settings,
      recoverBeforeCheckpoint: async () => {
        recoveryCalls++
        recoveryPending = false
      },
      commitWorkingCopy: commit,
    })
    coordinators.push(retry)
    const blocked = await retry.open('note.md')
    expect(blocked.getState().editable).toBe(false)
    await expect(
      retry.checkpoint({
        message: 'checkpoint',
        author: { name: 'Ada', email: 'ada@example.com' },
      }),
    ).resolves.toMatchObject({ pending: false })
    expect(recoveryCalls).toBe(2)
    expect(commit).toHaveBeenCalledOnce()
    expect(utf8Decode((await f.storage.read('note.md')).bytes)).toBe(
      'retained before native recovery',
    )
  })

  it('checkpoints a retained draft after its original coordinator is gone', async () => {
    const f = await fixture()
    const original = f.create()
    const draft = await original.open('note.md')
    draft.change('recovered for checkpoint')
    const commit = vi.fn(async () => ({
      outcome: 'committed' as const,
      branch: 'main',
      commitOID: 'a'.repeat(40),
      treeOID: 'b'.repeat(40),
      parentOID: 'c'.repeat(40),
    }))
    const recovered = createNoteDrafts({
      remote: 'holi/notes',
      branch: 'main',
      storage: f.storage,
      settings: f.settings,
      commitWorkingCopy: commit,
    })
    coordinators.push(recovered)
    await expect(
      recovered.checkpoint({
        message: 'checkpoint',
        author: { name: 'Ada', email: 'ada@example.com' },
      }),
    ).resolves.toMatchObject({ pending: false, commit: { outcome: 'committed' } })
    expect(utf8Decode((await f.storage.read('note.md')).bytes)).toBe('recovered for checkpoint')
    expect(commit).toHaveBeenCalledOnce()
  })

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

  it('does not leave an exact recovered body pending after save and restart', async () => {
    const f = await fixture()
    const first = await f.create().open('note.md')
    first.change('recovered body')
    const original = await f.storage.read('note.md')
    await f.storage.save('note.md', utf8Encode('external'), original.revision)
    await expect(first.flush()).rejects.toThrow()
    await first.reloadSaved!()
    const recovered = await f.create().open('note.md')
    recovered.change('recovered body')
    await recovered.flush()
    const restarted = f.create()
    expect(restarted.hasPendingDrafts()).toBe(false)
    expect((await restarted.open('note.md')).getState()).toMatchObject({
      currentLFBody: 'recovered body',
      recoveredLFBodies: ['recovered body'],
      dirty: false,
    })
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

describe('mobile note relocation', () => {
  it('preserves a body added after an EOF frontmatter fence through save, move and cold open', async () => {
    const f = await fixture('---\ntitle: X\n---')
    const drafts = f.create()
    const draft = await drafts.open('note.md')
    draft.change('body')
    await draft.flush()
    const moved = await drafts.move('note.md', 'renamed.md')
    expect(moved.recoveryError).toBeUndefined()
    expect(moved.draft.getState()).toMatchObject({ currentLFBody: 'body', dirty: false })
    const cold = await f.create().open('renamed.md')
    expect(cold.getState()).toMatchObject({ editable: true, currentLFBody: 'body', dirty: false })
    cold.change('later body')
    await cold.flush()
    expect(utf8Decode((await f.storage.read('renamed.md')).bytes)).toBe(
      '---\ntitle: X\n---\nlater body',
    )
  })

  it('retains a new draft at the reused source path when relocation metadata finishes', async () => {
    const f = await fixture()
    await f.storage.create('other.md', utf8Encode('other'))
    const metadata = createNoteMetadata(f.settings, 'holi/notes')
    let unavailable = true
    const drafts = createNoteDrafts({
      remote: 'holi/notes',
      branch: 'main',
      storage: f.storage,
      settings: f.settings,
      metadataFor: () => {
        if (unavailable) throw new Error('unavailable')
        return metadata
      },
    })
    coordinators.push(drafts)
    expect((await drafts.move('note.md', 'renamed.md')).metadataError).toBeTruthy()
    await f.storage.create('note.md', utf8Encode(''))
    const newNote = await drafts.open('note.md')
    newNote.change('new document retained typing')
    await drafts.open('other.md')
    unavailable = false
    await drafts.retryMoveRecovery('renamed.md')
    const cold = await f.create().open('note.md')
    expect(cold.getState()).toMatchObject({
      editable: true,
      currentLFBody: 'new document retained typing',
      dirty: true,
      durability: 'durable-draft',
    })
    await cold.flush()
    expect(utf8Decode((await f.storage.read('note.md')).bytes)).toBe('new document retained typing')
  })

  it('keeps settled recovery explicit across editing and restart and publishes when it completes', async () => {
    const f = await fixture()
    const metadata = createNoteMetadata(f.settings, 'holi/notes')
    metadata.setFavourite('note.md', true)
    let unavailable = true
    const create = () => {
      const drafts = createNoteDrafts({
        remote: 'holi/notes',
        branch: 'main',
        storage: f.storage,
        settings: f.settings,
        metadataFor: () => {
          if (unavailable) throw new Error('unavailable')
          return metadata
        },
      })
      coordinators.push(drafts)
      return drafts
    }
    const drafts = create()
    const moved = await drafts.move('note.md', 'renamed.md')
    expect(moved.metadataError).toBeTruthy()
    unavailable = false
    moved.draft.change('typing after metadata becomes available')
    await moved.draft.flush()
    const cold = create()
    const reopened = await cold.open('renamed.md')
    expect(reopened.getState()).toMatchObject({
      editable: true,
      relocationPending: true,
      currentLFBody: 'typing after metadata becomes available',
    })
    const pending: boolean[] = []
    const unsubscribe = reopened.subscribe((state) => pending.push(!!state.relocationPending))
    const completed = await cold.retryMoveRecovery('renamed.md')
    expect(completed.metadataError).toBeUndefined()
    expect(completed.recoveryError).toBeUndefined()
    expect(pending.at(-1)).toBe(false)
    expect(completed.draft.getState().relocationPending).toBeFalsy()
    unsubscribe()
    expect(metadata.visible(['renamed.md']).favourites).toEqual(['renamed.md'])
    metadata.setFavourite('renamed.md', false)
    expect((await create().open('renamed.md')).getState().relocationPending).toBeFalsy()
    expect(createNoteMetadata(f.settings, 'holi/notes').visible(['renamed.md']).favourites).toEqual(
      [],
    )
  })

  it('flushes dirty source and retained unopened backlinks, rekeys existing handles, and leaves unrelated drafts unsaved', async ({
    onTestFinished,
  }) => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    onTestFinished(() => vi.useRealTimers())
    const f = await fixture('---\ntitle: Note\n---\noriginal\n')
    await mkdir(join(f.root, 'folder'))
    await f.storage.create('back.md', utf8Encode('[[note.md]]\n'))
    await f.storage.create('unrelated.md', utf8Encode('saved unrelated'))
    const prior = f.create()
    const back = await prior.open('back.md')
    back.change('dirty [[note.md|Note]]\n[ref][n]\n\n[n]: note.md#heading\n')
    const drafts = f.create()
    const source = await drafts.open('note.md')
    const unrelated = await drafts.open('unrelated.md')
    unrelated.change('unrelated typing')
    source.change('dirty source\n')
    const result = await drafts.move('note.md', 'folder/renamed.md')
    expect(result.path).toBe('folder/renamed.md')
    expect(result.draft).toBe(source)
    expect(utf8Decode((await f.storage.read('folder/renamed.md')).bytes)).toBe(
      '---\ntitle: Note\n---\ndirty source\n',
    )
    expect(utf8Decode((await f.storage.read('back.md')).bytes)).toBe(
      'dirty [[folder/renamed.md|Note]]\n[ref][n]\n\n[n]: folder/renamed.md#heading\n',
    )
    expect(utf8Decode((await f.storage.read('unrelated.md')).bytes)).toBe('saved unrelated')
    await vi.advanceTimersByTimeAsync(500)
    await vi.waitFor(async () => {
      expect(utf8Decode((await f.storage.read('unrelated.md')).bytes)).toBe('unrelated typing')
    })
    source.change('after relocation')
    await source.flush()
    expect(utf8Decode((await f.storage.read('folder/renamed.md')).bytes)).toBe(
      '---\ntitle: Note\n---\nafter relocation',
    )
    await expect(f.storage.read('note.md')).rejects.toThrow()
    const retainedBack = await drafts.open('back.md')
    retainedBack.change(retainedBack.getState().currentLFBody + 'new text')
    await retainedBack.flush()
    expect(utf8Decode((await f.storage.read('back.md')).bytes)).toBe(
      'dirty [[folder/renamed.md|Note]]\n[ref][n]\n\n[n]: folder/renamed.md#heading\nnew text',
    )
  })

  it('keeps typing and saves requested before relocation, including edits while the filesystem move awaits', async () => {
    const f = await fixture()
    const drafts = f.create()
    const source = await drafts.open('note.md')
    source.change('first')
    const saving = source.flush()
    const original = f.storage.move.bind(f.storage)
    let release!: () => void
    let entered!: () => void
    const waiting = new Promise<void>((resolve) => (release = resolve))
    const started = new Promise<void>((resolve) => (entered = resolve))
    f.storage.move = async (...args) => {
      entered()
      await waiting
      return original(...args)
    }
    const moving = drafts.move('note.md', 'renamed.md')
    source.change('before move starts')
    await started
    source.change('latest [[note.md]]')
    const pendingSave = source.flush()
    const pendingOpen = drafts.open('renamed.md')
    release()
    const result = await moving
    await saving
    await pendingSave
    expect((await pendingOpen).getState().currentLFBody).toBe('latest [[renamed.md]]')
    expect(result.draft.getState().currentLFBody).toBe('latest [[renamed.md]]')
    expect(utf8Decode((await f.storage.read('renamed.md')).bytes)).toBe('latest [[renamed.md]]')
    await expect(f.storage.read('note.md')).rejects.toThrow()
  })

  it('refuses collisions and stale acknowledged revisions without changing identity or discarding typing', async () => {
    const f = await fixture()
    await f.storage.create('collision.md', utf8Encode('keep'))
    const drafts = f.create()
    const source = await drafts.open('note.md')
    source.change('retained typing')
    await expect(drafts.move('note.md', 'collision.md')).rejects.toThrow()
    expect(source.getState().currentLFBody).toBe('retained typing')
    await source.flush()
    const old = await f.storage.read('note.md')
    await f.storage.save('note.md', utf8Encode('external change'), old.revision)
    await expect(drafts.move('note.md', 'new.md')).rejects.toThrow()
    expect(source.getState().currentLFBody).toBe('retained typing')
    expect(utf8Decode((await f.storage.read('note.md')).bytes)).toBe('external change')
    expect(utf8Decode((await f.storage.read('collision.md')).bytes)).toBe('keep')
    await expect(f.storage.read('new.md')).rejects.toThrow()
  })

  it('retains a flushed source as stale when relocation finds an external revision', async () => {
    const f = await fixture('# Note\nOriginal stale body.\n')
    const drafts = f.create()
    const source = await drafts.open('note.md')
    const localBody = 'Original stale body.\nstale retained'
    source.change(localBody)
    await source.flush()
    const external = join(f.root, 'note.md')
    const externalSource = '# Note\nExternal body.\n'
    await (await import('node:fs/promises')).writeFile(external, externalSource)
    await expect(drafts.move('note.md', 'renamed.md')).rejects.toThrow()
    const reopened = await drafts.open('note.md')
    expect(reopened.getState()).toMatchObject({
      currentLFBody: localBody,
      editable: false,
      error: expect.any(String),
    })
    expect(utf8Decode((await f.storage.read('note.md')).bytes)).toBe(externalSource)
    const restarted = f.create()
    const recovered = await restarted.open('note.md')
    expect(recovered.getState().currentLFBody).toBe(localBody)
    expect(recovered.getState().editable).toBe(false)
  })

  it('refreshes a clean source with unrelated recovered bodies after an explicit reload', async () => {
    const f = await fixture()
    const drafts = f.create()
    const source = await drafts.open('note.md')
    const localBody = 'retained local draft'
    source.change(localBody)
    await source.flush()
    const external = join(f.root, 'note.md')
    await (await import('node:fs/promises')).writeFile(external, 'external replacement')
    await expect(drafts.move('note.md', 'renamed.md')).rejects.toThrow()
    await source.reloadSaved!()
    const latestSource = 'new external replacement'
    await (await import('node:fs/promises')).writeFile(external, latestSource)
    const refreshed = await drafts.open('note.md')
    expect(refreshed.getState()).toMatchObject({
      currentLFBody: latestSource,
      editable: true,
      recoveredLFBodies: expect.arrayContaining([localBody]),
    })
  })

  it('refuses a destination with retained recovery even when that file is absent', async () => {
    const f = await fixture()
    await f.storage.create('destination.md', utf8Encode('old destination'))
    const drafts = f.create()
    const destination = await drafts.open('destination.md')
    destination.change('retained destination')
    await destination.flush()
    await rm(join(f.root, 'destination.md'))
    await expect(f.create().move('note.md', 'destination.md')).rejects.toThrow()
    expect((await drafts.open('destination.md')).getState().currentLFBody).toBe(
      'retained destination',
    )
    expect(utf8Decode((await f.storage.read('note.md')).bytes)).toBe('# Note\noriginal\n')
  })

  it('separates durable relocation from metadata failure and retries bookkeeping without another move', async () => {
    const f = await fixture()
    const metadata = createNoteMetadata(f.settings, 'holi/notes')
    metadata.recent('note.md')
    metadata.setFavourite('note.md', true)
    let unavailable = true
    const drafts = createNoteDrafts({
      remote: 'holi/notes',
      branch: 'main',
      storage: f.storage,
      settings: f.settings,
      metadataFor: () => {
        if (unavailable) throw new Error('metadata unavailable')
        return metadata
      },
    })
    coordinators.push(drafts)
    const result = await drafts.move('note.md', 'renamed.md')
    expect(result.path).toBe('renamed.md')
    expect(result.metadataError).toBeTruthy()
    expect(result.recoveryError).toBeUndefined()
    let resubmitted = 0
    f.storage.move = async () => {
      resubmitted++
      throw new Error('must never resubmit')
    }
    result.draft.change('typing while metadata is unavailable')
    await result.draft.flush()
    unavailable = false
    const retried = await drafts.retryMoveRecovery('renamed.md')
    expect(retried.metadataError).toBeUndefined()
    expect(resubmitted).toBe(0)
    expect(metadata.visible(['note.md', 'renamed.md'])).toEqual({
      recents: ['renamed.md'],
      favourites: ['renamed.md'],
    })
    retried.draft.change('after metadata recovery')
    await retried.draft.flush()
    expect(utf8Decode((await f.storage.read('renamed.md')).bytes)).toBe('after metadata recovery')
  })

  it('does not call storage when relocation evidence cannot be confirmed', async () => {
    const f = await fixture()
    const drafts = f.create()
    const source = await drafts.open('note.md')
    source.change('retained')
    await source.flush()
    const set = f.settings.set
    f.settings.set = () => {
      throw new Error('settings unavailable')
    }
    await expect(drafts.move('note.md', 'renamed.md')).rejects.toThrow()
    expect(source.getState().currentLFBody).toBe('retained')
    expect(utf8Decode((await f.storage.read('note.md')).bytes)).toBe('retained')
    await expect(f.storage.read('renamed.md')).rejects.toThrow()
    f.settings.set = set
  })

  it('returns the durable path and preserves new typing when post-move settings fail, then recovers cold', async () => {
    const f = await fixture('\ufeff---\r\ntitle: Note\n---\rbody\r\nsecond\n')
    const drafts = f.create()
    const source = await drafts.open('note.md')
    source.change('---\ntyped: body\n---\n[[note.md]]\nsecond\n')
    const original = f.storage.move.bind(f.storage)
    const set = f.settings.set
    f.storage.move = async (...args) => {
      const result = await original(...args)
      f.settings.set = () => {
        throw new Error('settings full')
      }
      return result
    }
    const result = await drafts.move('note.md', 'renamed.md')
    expect(result.path).toBe('renamed.md')
    expect(result.recoveryError).toBeTruthy()
    expect(source.getState().currentLFBody).toBe('---\ntyped: body\n---\n[[renamed.md]]\nsecond\n')
    f.settings.set = set
    const reopened = await f.create().open('renamed.md')
    expect(reopened.getState()).toMatchObject({
      editable: true,
      currentLFBody: '---\ntyped: body\n---\n[[renamed.md]]\nsecond\n',
    })
    reopened.change(reopened.getState().currentLFBody + 'tail')
    await reopened.flush()
    expect(utf8Decode((await f.storage.read('renamed.md')).bytes)).toBe(
      '\ufeff---\r\ntitle: Note\n---\r---\r\ntyped: body\r\n---\r\n[[renamed.md]]\r\nsecond\ntail',
    )
  })

  it('reconciles an uncertain journal rejection on cold read without resubmitting the move', async () => {
    const f = await fixture('[[note.md]]\n')
    await f.storage.create('back.md', utf8Encode('[ref][n]\n\n[n]: note.md\n'))
    let reject = true
    const interrupted = createVaultStorage(
      nodeFiles,
      { remote: 'holi/notes', root: f.root },
      {
        checkpoint: async ({ phase }) => {
          if (reject && (phase === 'journal-after' || phase === 'file-before'))
            throw new Error('uncertain journal')
        },
      },
    )
    const drafts = createNoteDrafts({
      remote: 'holi/notes',
      branch: 'main',
      storage: interrupted,
      settings: f.settings,
    })
    coordinators.push(drafts)
    await expect(drafts.move('note.md', 'renamed.md')).rejects.toThrow('uncertain journal')
    reject = false
    const cold = f.create()
    const recovered = await cold.open('renamed.md')
    expect(recovered.getState().currentLFBody).toBe('[[renamed.md]]\n')
    expect(utf8Decode((await f.storage.read('back.md')).bytes)).toBe(
      '[ref][n]\n\n[n]: renamed.md\n',
    )
    recovered.change('safe newer edit')
    await recovered.flush()
    expect(utf8Decode((await f.storage.read('renamed.md')).bytes)).toBe('safe newer edit')
  })

  it('never infers relocation from destination existence after a rejected move', async () => {
    const f = await fixture()
    const drafts = f.create()
    const source = await drafts.open('note.md')
    f.storage.move = async () => {
      await f.storage.create('renamed.md', utf8Encode('unrelated'))
      await rm(join(f.root, 'note.md'))
      throw new Error('move rejected')
    }
    await expect(drafts.move('note.md', 'renamed.md')).rejects.toThrow('move rejected')
    await expect(drafts.retryMoveRecovery('renamed.md')).rejects.toThrow()
    expect(source.getState().currentLFBody).toBe('# Note\noriginal\n')
    expect(utf8Decode((await f.storage.read('renamed.md')).bytes)).toBe('unrelated')
  })

  it('isolates pending relocation recovery by canonical remote and branch', async () => {
    const f = await fixture()
    const original = f.storage.move.bind(f.storage)
    f.storage.move = async (...args) => {
      const result = await original(...args)
      throw new Error(`lost response for ${result.path}`)
    }
    const drafts = createNoteDrafts({
      remote: 'HOLI/NOTES',
      branch: 'main',
      storage: f.storage,
      settings: f.settings,
      metadataFor: () => {
        throw new Error('retain recovery')
      },
    })
    coordinators.push(drafts)
    expect((await drafts.move('note.md', 'renamed.md')).metadataError).toBeTruthy()
    await expect(f.create('holi/other').retryMoveRecovery('renamed.md')).rejects.toThrow()
    await expect(f.create('holi/notes', 'other').retryMoveRecovery('renamed.md')).rejects.toThrow()
    expect((await f.create('holi/notes', 'main').retryMoveRecovery('renamed.md')).path).toBe(
      'renamed.md',
    )
  })
})

it('keeps retained backlink handles current and preserves recovered bodies and body-typed fences across a cold move', async () => {
  const f = await fixture('plain original\r\n')
  await f.storage.create('back.md', utf8Encode('[[note.md]]\n'))
  const drafts = f.create()
  const source = await drafts.open('note.md')
  const back = await drafts.open('back.md')
  source.change('recover this body')
  const old = await f.storage.read('note.md')
  await f.storage.save('note.md', utf8Encode('external\r\n'), old.revision)
  await expect(source.flush()).rejects.toThrow()
  await source.reloadSaved!()
  source.change('---\nbody: not frontmatter\n---\n[[note.md]]\n')
  back.change('dirty [[note.md]]\n')
  const result = await drafts.move('note.md', 'renamed.md')
  expect(back.getState().currentLFBody).toBe('dirty [[renamed.md]]\n')
  back.change(back.getState().currentLFBody + 'later')
  await back.flush()
  expect(utf8Decode((await f.storage.read('back.md')).bytes)).toBe('dirty [[renamed.md]]\nlater')
  expect(result.draft.getState().recoveredLFBodies).toEqual(['recover this body'])
  const reopened = await f.create().open('renamed.md')
  expect(reopened.getState()).toMatchObject({
    currentLFBody: '---\nbody: not frontmatter\n---\n[[renamed.md]]\n',
    recoveredLFBodies: ['recover this body'],
  })
  reopened.change(reopened.getState().currentLFBody + 'tail')
  await reopened.flush()
  expect(utf8Decode((await f.storage.read('renamed.md')).bytes)).toBe(
    '---\r\nbody: not frontmatter\r\n---\r\n[[renamed.md]]\r\ntail',
  )
})

it('waits for an already pending source save and moves its newest typing without writing the old identity again', async () => {
  const f = await fixture()
  const drafts = f.create()
  const source = await drafts.open('note.md')
  const save = f.storage.save.bind(f.storage)
  let release!: () => void
  let entered!: () => void
  const waiting = new Promise<void>((resolve) => (release = resolve))
  const started = new Promise<void>((resolve) => (entered = resolve))
  f.storage.save = async (...args) => {
    entered()
    await waiting
    return save(...args)
  }
  source.change('first pending publication')
  const saving = source.flush()
  await started
  source.change('newest before relocation')
  const moving = drafts.move('note.md', 'renamed.md')
  release()
  await saving
  const result = await moving
  expect(result.draft.getState()).toMatchObject({
    currentLFBody: 'newest before relocation',
    dirty: false,
  })
  expect(utf8Decode((await f.storage.read('renamed.md')).bytes)).toBe('newest before relocation')
  await expect(f.storage.read('note.md')).rejects.toThrow()
})

it('keeps older clean handles and subscriptions attached across refresh, move, and moving back to a reused path', async () => {
  const f = await fixture()
  const drafts = f.create()
  const original = await drafts.open('note.md')
  const observed: string[] = []
  const unsubscribe = original.subscribe((state) => observed.push(state.currentLFBody))
  await drafts.open('note.md')
  await drafts.move('note.md', 'renamed.md')
  original.change('edit through older handle')
  await original.flush()
  expect(utf8Decode((await f.storage.read('renamed.md')).bytes)).toBe('edit through older handle')
  expect(observed).toContain('edit through older handle')
  await drafts.move('renamed.md', 'note.md')
  original.change('after moving back')
  await original.flush()
  expect(utf8Decode((await f.storage.read('note.md')).bytes)).toBe('after moving back')
  expect(observed).toContain('after moving back')
  unsubscribe()
})

it('returns the new identity after acknowledged storage success even if subsequent reads fail', async () => {
  const f = await fixture('source [[note.md]]')
  await f.storage.create('back.md', utf8Encode('back [[note.md]]'))
  const drafts = f.create()
  const source = await drafts.open('note.md')
  const back = await drafts.open('back.md')
  const move = f.storage.move.bind(f.storage)
  const read = f.storage.read.bind(f.storage)
  let unreadable = false
  f.storage.read = async (...args) => {
    if (unreadable) throw new Error('read unavailable')
    return read(...args)
  }
  f.storage.move = async (...args) => {
    const result = await move(...args)
    unreadable = true
    return result
  }
  const result = await drafts.move('note.md', 'renamed.md')
  expect(result.path).toBe('renamed.md')
  expect(result.recoveryError).toBeTruthy()
  expect(result.draft).toBe(source)
  expect(source.getState().currentLFBody).toBe('source [[renamed.md]]')
  expect(back.getState().currentLFBody).toBe('back [[renamed.md]]')
  source.change('newest source')
  back.change('newest back [[note.md]]')
  unreadable = false
  await source.flush()
  await back.flush()
  expect(utf8Decode((await read('renamed.md')).bytes)).toBe('newest source')
  expect(utf8Decode((await read('back.md')).bytes)).toBe('newest back [[renamed.md]]')
  await expect(read('note.md')).rejects.toThrow()
})

it('recovers confirmed draft identity after an uncertain evidence-settings rejection without submitting a move', async () => {
  const f = await fixture()
  const drafts = f.create()
  const source = await drafts.open('note.md')
  source.change('retained typing')
  await source.flush()
  const set = f.settings.set
  f.settings.set = (key, value) => {
    set(key, value)
    throw new Error('confirmation rejected')
  }
  await expect(drafts.move('note.md', 'renamed.md')).rejects.toThrow('confirmation rejected')
  f.settings.set = set
  const reopened = await f.create().open('note.md')
  expect(reopened.getState().currentLFBody).toBe('retained typing')
  expect(utf8Decode((await f.storage.read('note.md')).bytes)).toBe('retained typing')
  await expect(f.storage.read('renamed.md')).rejects.toThrow()
})

it('reports cold post-proof bookkeeping failures as recovery warnings rather than failed moves', async () => {
  const f = await fixture('original body')
  const saved = await f.create().open('note.md')
  saved.change('preserved body')
  await saved.flush()
  const original = f.storage.move.bind(f.storage)
  const set = f.settings.set
  f.storage.move = async (...args) => {
    const result = await original(...args)
    f.settings.set = () => {
      throw new Error('settings unavailable')
    }
    return result
  }
  expect((await f.create().move('note.md', 'renamed.md')).recoveryError).toBeTruthy()
  f.settings.set = set
  const get = f.settings.get
  const draftKeys = new Set([...f.values.keys()].filter((key) => key.includes('note-draft')))
  f.settings.get = (key) => {
    if (draftKeys.has(key)) throw new Error('draft settings unreadable')
    return get(key)
  }
  const cold = f.create()
  const pending = await cold.retryMoveRecovery('renamed.md')
  expect(pending.path).toBe('renamed.md')
  expect(pending.recoveryError).toBeTruthy()
  f.settings.get = get
  f.storage.move = async () => {
    throw new Error('must not resubmit')
  }
  const recovered = await cold.retryMoveRecovery('renamed.md')
  expect(recovered.recoveryError).toBeUndefined()
  expect(recovered.draft.getState().currentLFBody).toBe('preserved body')
})

it('does not flush or discard an unrelated stale draft when relocating another note', async () => {
  const f = await fixture()
  await f.storage.create('unrelated.md', utf8Encode('original unrelated'))
  const drafts = f.create()
  const unrelated = await drafts.open('unrelated.md')
  unrelated.change('retained unrelated draft')
  const old = await f.storage.read('unrelated.md')
  await f.storage.save('unrelated.md', utf8Encode('external unrelated'), old.revision)
  const result = await drafts.move('note.md', 'renamed.md')
  expect(result.path).toBe('renamed.md')
  expect(unrelated.getState().currentLFBody).toBe('retained unrelated draft')
  expect(utf8Decode((await f.storage.read('unrelated.md')).bytes)).toBe('external unrelated')
  await expect(unrelated.flush()).rejects.toThrow()
})

it('serializes read-only retained merge inspection with note draft publication', async () => {
  const f = await fixture()
  const merge = {
    id: '11111111-1111-4111-8111-111111111111',
    headOID: 'a'.repeat(40),
    incomingOID: 'b'.repeat(40),
    baseOID: 'c'.repeat(40),
  }
  let release!: () => void
  let started!: () => void
  const entered = new Promise<void>((resolve) => (started = resolve))
  const inspection = {
    remote: 'holi/notes',
    branch: 'main',
    nativeId: 'native',
    ...merge,
    oursEntries: {},
    theirsEntries: {},
    conflicts: [],
    cleanEntries: {},
    acknowledged: false,
    acknowledgmentId: null,
    acknowledgedEntries: null,
  }
  let inspected = false
  const drafts = createNoteDrafts({
    remote: 'holi/notes',
    branch: 'main',
    storage: f.storage,
    settings: f.settings,
    inspectMerge: async () => {
      inspected = true
      return inspection
    },
    readMergeSide: async (_mergeId, _path, side) =>
      side === 'base'
        ? { present: false, bytes: null, mode: null, oid: null }
        : { present: true, bytes: new Uint8Array(), mode: 0o100644, oid: 'e'.repeat(40) },
    commitWorkingCopy: async () => {
      started()
      await new Promise<void>((resolve) => (release = resolve))
      return {
        outcome: 'unchanged' as const,
        branch: 'main',
        treeOID: 'd'.repeat(40),
        parentOID: 'a'.repeat(40),
      }
    },
  })
  const handle = await drafts.open('note.md')
  handle.change('retained typing')
  const checkpoint = drafts.checkpoint({
    message: 'Save',
    author: { name: 'Ada', email: 'ada@example.com' },
  })
  await entered
  inspected = false
  const queuedInspection = drafts.inspectMerge()
  await Promise.resolve()
  expect(inspected).toBe(false)
  release()
  await checkpoint
  expect((await queuedInspection)?.id).toBe(merge.id)
  expect(inspected).toBe(true)
  expect(await drafts.readMergeSide(merge.id, 'note.md', 'base')).toEqual({
    present: false,
    bytes: null,
    mode: null,
    oid: null,
  })
  const empty = await drafts.readMergeSide(merge.id, 'note.md', 'ours')
  expect(empty.present).toBe(true)
  if (empty.present) expect(empty.bytes).toEqual(new Uint8Array())
})

const mergeId = '33333333-3333-4333-8333-333333333333'
async function resolutionFixture(source = '# Note\noriginal\n', incoming = utf8Encode('incoming')) {
  const f = await fixture(source)
  const stage = (oid: string) => ({ path: 'note.md', oid: oid.repeat(40), mode: 0o100644 as const })
  const conflict = { base: stage('d'), ours: stage('e'), theirs: stage('f') }
  const inspection = {
    id: mergeId,
    headOID: 'a'.repeat(40),
    incomingOID: 'b'.repeat(40),
    baseOID: 'c'.repeat(40),
    remote: 'holi/notes',
    branch: 'main',
    nativeId: 'native',
    conflicts: [conflict],
    oursEntries: { 'note.md': conflict.ours },
    theirsEntries: { 'note.md': conflict.theirs },
    cleanEntries: {},
    acknowledged: false,
    acknowledgmentId: null,
    acknowledgedEntries: null,
  }
  const create = () => {
    const drafts = createNoteDrafts({
      remote: 'holi/notes',
      branch: 'main',
      storage: f.storage,
      settings: f.settings,
      inspectMerge: async () => inspection,
      readMergeSide: async (_id, _path, side) => ({
        present: true,
        ...conflict[side],
        bytes: side === 'theirs' ? incoming : utf8Encode(side === 'ours' ? source : 'base'),
      }),
    })
    coordinators.push(drafts)
    return drafts
  }
  return {
    ...f,
    create,
    inspection,
    read: async () => utf8Decode((await f.storage.read('note.md')).bytes),
  }
}

it.each([
  { source: '', mode: 0o100644, expected: { kind: 'text', text: '' } },
  { source: 'script', mode: 0o100755, expected: { kind: 'text', text: 'script' } },
  { source: 'a\0b', mode: 0o100644, expected: { kind: 'binary' } },
  { source: '', mode: null, expected: { kind: 'missing' } },
] as const)(
  'reads a $expected.kind result with mode $mode independently of missing stages',
  async ({ source, mode, expected }) => {
    const f = await resolutionFixture(source)
    const conflict = f.inspection.conflicts[0]!
    const drafts = createNoteDrafts({
      remote: 'holi/notes',
      branch: 'main',
      storage: f.storage,
      settings: f.settings,
      inspectMerge: async () => ({
        ...f.inspection,
        conflicts: [mode === null ? { ...conflict, ours: null } : { ...conflict, base: null }],
      }),
      captureMergeResult: async () =>
        Object.fromEntries(mode === null ? [] : [['note.md', { oid: conflict.ours.oid, mode }]]),
    })
    coordinators.push(drafts)
    expect(await drafts.readMergeResult(mergeId, 'note.md')).toEqual(expected)
  },
)

it('revokes a mounted body editor when full-source resolution takes ownership', async () => {
  const f = await resolutionFixture()
  const drafts = f.create()
  const body = await drafts.open('note.md')
  let editable = true
  const unsubscribe = body.subscribe((state) => {
    editable = state.editable
  })
  await drafts.openResolution(mergeId, 'note.md')
  expect(editable).toBe(false)
  unsubscribe()
})

it.each(['binary', 'add/add'] as const)(
  'preflights every conflict before preparing a supported sibling when another is %s',
  async (unsupported) => {
    const f = await resolutionFixture()
    const otherPath = unsupported === 'binary' ? 'binary.md' : 'added.md'
    const stage = (oid: string) => ({
      path: otherPath,
      oid: oid.repeat(40),
      mode: 0o100644 as const,
    })
    const second = {
      base: unsupported === 'add/add' ? null : stage('1'),
      ours: stage('2'),
      theirs: stage('3'),
    }
    const inspection = {
      ...f.inspection,
      conflicts: [...f.inspection.conflicts, second],
      oursEntries: { ...f.inspection.oursEntries, [otherPath]: second.ours },
      theirsEntries: { ...f.inspection.theirsEntries, [otherPath]: second.theirs },
    }
    await f.storage.create(otherPath, utf8Encode('other'))
    const drafts = createNoteDrafts({
      remote: 'holi/notes',
      branch: 'main',
      storage: f.storage,
      settings: f.settings,
      inspectMerge: async () => inspection,
      readMergeSide: async (_id, path, side) => {
        const stage = (path === otherPath ? second : inspection.conflicts[0]!)[side]
        if (!stage) return { present: false, bytes: null, mode: null, oid: null }
        return {
          present: true,
          ...stage,
          bytes:
            path === otherPath
              ? side === 'theirs' && unsupported === 'binary'
                ? Uint8Array.of(0)
                : utf8Encode('other')
              : utf8Encode('# Note\noriginal\n'),
        }
      },
    })
    coordinators.push(drafts)
    await expect(drafts.openResolution(mergeId, 'note.md')).rejects.toThrow(otherPath)
    await expect(drafts.prepareResolution(mergeId)).rejects.toThrow(otherPath)
    expect(await f.read()).toBe('# Note\noriginal\n')
  },
)

it('prepares every supported conflict in one review', async () => {
  const f = await resolutionFixture()
  const first = f.inspection.conflicts[0]!
  const secondPath = 'second.md'
  await f.storage.create(secondPath, utf8Encode('second original'))
  const second = {
    base: { path: secondPath, oid: '1'.repeat(40), mode: 0o100644 as const },
    ours: { path: secondPath, oid: '2'.repeat(40), mode: 0o100644 as const },
    theirs: { path: secondPath, oid: '3'.repeat(40), mode: 0o100644 as const },
  }
  f.inspection.conflicts.push(second)
  const readMergeSide = async (_id: string, path: string, side: 'base' | 'ours' | 'theirs') => {
    const conflict = path === 'note.md' ? first : second
    return {
      present: true,
      ...conflict[side],
      bytes: utf8Encode(
        side === 'ours' ? (path === 'note.md' ? '# Note\noriginal\n' : 'second original') : 'side',
      ),
    }
  }
  const drafts = createNoteDrafts({
    remote: 'holi/notes',
    branch: 'main',
    storage: f.storage,
    settings: f.settings,
    inspectMerge: async () => f.inspection,
    readMergeSide,
    captureMergeResult: async () => ({}),
  })
  coordinators.push(drafts)
  await expect(drafts.prepareResolution(mergeId)).resolves.toMatchObject({
    mergeId,
    prepared: expect.arrayContaining(['note.md', 'second.md']),
  })
})

it('prepares cold full source with mixed endings, BOM and frontmatter intact', async () => {
  const source = '\uFEFF---\ntitle: Note\n---\n\nbody\r\n'
  const f = await resolutionFixture(source)
  const drafts = f.create()
  const handle = await drafts.openResolution(mergeId, 'note.md')
  expect(() => handle.change('invalid\0source')).toThrow()
  const resolved = '---\ntitle: Complete\n---\n\nnew body\n'
  vi.useFakeTimers()
  try {
    handle.change(resolved)
  } finally {
    vi.clearAllTimers()
    vi.useRealTimers()
  }
  const restarted = f.create()
  await restarted.prepareResolution(mergeId)
  expect(await f.read()).toBe('\uFEFF---\ntitle: Complete\n---\n\nnew body\r\n')
  expect((await f.create().openResolution(mergeId, 'note.md')).getState().currentLFBody).toBe(
    resolved,
  )
})

it.each(['cold', 'live'])(
  'prepares a %s ordinary draft without competing body writers',
  async (mode) => {
    const f = await resolutionFixture('---\ntitle: Saved\n---\ntext')
    const drafts = f.create()
    const old = await drafts.open('note.md')
    vi.useFakeTimers()
    try {
      old.change('new body')
    } finally {
      vi.clearAllTimers()
      vi.useRealTimers()
    }
    const current = mode === 'live' ? drafts : f.create()
    await current.prepareResolution(mergeId)
    expect(await f.read()).toBe('---\ntitle: Saved\n---\nnew body')
    if (mode === 'live') expect(() => old.change('stale')).toThrow()
    f.inspection.id = 'another'
    const ordinary = await current.open('note.md')
    expect(ordinary.getState().currentLFBody).toBe('new body')
  },
)

it('preserves a body that looks like frontmatter after a resolution restart', async () => {
  const f = await resolutionFixture()
  const drafts = f.create()
  const ordinary = await drafts.open('note.md')
  const typed = '---\ntitle: body text\n---\nparagraph'
  ordinary.change(typed)
  await drafts.prepareResolution(mergeId)
  f.inspection.id = 'another'
  expect((await f.create().open('note.md')).getState().currentLFBody).toBe(typed)
})

it('keeps resolution typing through persistence and publication failures and drains newer edits', async () => {
  const f = await resolutionFixture()
  const drafts = f.create()
  const handle = await drafts.openResolution(mergeId, 'note.md')
  const set = f.settings.set
  f.settings.set = () => {
    throw new Error('full')
  }
  handle.change('first')
  await expect(drafts.prepareResolution(mergeId)).rejects.toThrow()
  expect(await f.read()).toBe('# Note\noriginal\n')
  f.settings.set = set
  const save = f.storage.save.bind(f.storage)
  f.storage.save = async () => {
    throw new Error('read only')
  }
  await expect(handle.retry()).rejects.toThrow('read only')
  expect(handle.getState().currentLFBody).toBe('first')
  f.storage.save = async (...args) => {
    handle.change('newer')
    return save(...args)
  }
  await handle.retry()
  await drafts.prepareResolution(mergeId)
  expect(await f.read()).toBe('newer')
})

it('isolates full source from body opens and refuses publication after a merge change', async () => {
  const f = await resolutionFixture()
  const drafts = f.create()
  const handle = await drafts.openResolution(mergeId, 'note.md')
  handle.change('retained')
  await expect(drafts.open('note.md')).rejects.toThrow()
  await expect(f.create().open('note.md')).rejects.toThrow()
  f.inspection.id = 'changed'
  await expect(handle.flush()).rejects.toThrow()
  expect(await f.read()).toBe('# Note\noriginal\n')
})

it.each(['binary', 'structural', 'changed'])(
  'rejects %s conflicts even without an open draft',
  async (kind) => {
    const f = await resolutionFixture(
      undefined,
      kind === 'binary' ? Uint8Array.of(0xff) : undefined,
    )
    if (kind === 'structural') f.inspection.conflicts[0]!.theirs.path = 'renamed.md'
    if (kind === 'changed')
      await f.storage.save(
        'note.md',
        utf8Encode('other'),
        (await f.storage.read('note.md')).revision,
      )
    const drafts = f.create()
    await expect(drafts.openResolution(mergeId, 'note.md')).rejects.toThrow()
    await expect(drafts.prepareResolution(mergeId)).rejects.toThrow()
    expect(f.values.size).toBe(0)
  },
)

it.each(['abort', 'complete'])(
  'retires resolution writers and recovers edits made during successful %s after restart',
  async (action) => {
    const f = await resolutionFixture()
    let active = true
    const drafts = createNoteDrafts({
      remote: 'holi/notes',
      branch: 'main',
      storage: f.storage,
      settings: f.settings,
      inspectMerge: async () => (active ? f.inspection : null),
      readMergeSide: async (_id, _path, side) => ({
        present: true,
        ...f.inspection.conflicts[0]![side],
        bytes: utf8Encode(side === 'ours' ? '# Note\noriginal\n' : 'side'),
      }),
      abortMerge: async () => {
        await Promise.resolve()
        handle.change('typed during native settlement')
        active = false
      },
      completeMerge: async () => {
        await Promise.resolve()
        handle.change('typed during native settlement')
        active = false
        return {
          outcome: 'completed',
          treeOID: '1'.repeat(40),
          branch: 'main',
          commitOID: '2'.repeat(40),
          parentOIDs: ['a'.repeat(40), 'b'.repeat(40)],
        }
      },
    })
    const handle = await drafts.openResolution(mergeId, 'note.md')
    if (action === 'abort') {
      handle.change('before native settlement')
      await drafts.abortMerge(mergeId)
    } else {
      f.inspection.acknowledged = true
      f.inspection.acknowledgmentId = 'ack'
      f.inspection.acknowledgedEntries = {}
      await drafts.completeMerge(mergeId, 'ack', {
        message: 'Complete',
        author: { name: 'Ada', email: 'ada@example.com' },
      })
    }
    expect(handle.getState().currentLFBody).toBe('typed during native settlement')
    expect(utf8Decode((await f.storage.read('note.md')).bytes)).toBe('# Note\noriginal\n')
    const reopened = await createNoteDrafts({
      remote: 'holi/notes',
      branch: 'main',
      storage: f.storage,
      settings: f.settings,
      inspectMerge: async () => null,
    }).open('note.md')
    expect(reopened.getState()).toMatchObject({
      currentLFBody: '# Note\noriginal\n',
      recoveredLFBodies: ['typed during native settlement'],
      dirty: false,
    })
    reopened.change('safe new edit')
    await reopened.flush()
    expect(utf8Decode((await f.storage.read('note.md')).bytes)).toBe('safe new edit')
  },
)

it('settled resolution handles no longer block checkpoint or relocation', async () => {
  const f = await resolutionFixture()
  const drafts = createNoteDrafts({
    remote: 'holi/notes',
    branch: 'main',
    storage: f.storage,
    settings: f.settings,
    inspectMerge: async () => f.inspection,
    readMergeSide: async (_id, _path, side) => ({
      present: true,
      ...f.inspection.conflicts[0]![side],
      bytes: utf8Encode(side === 'ours' ? '# Note\noriginal\n' : 'side'),
    }),
    abortMerge: async () => {
      f.inspection.id = 'settled'
    },
    commitWorkingCopy: async () => ({
      outcome: 'unchanged',
      branch: 'main',
      treeOID: 'a'.repeat(40),
      parentOID: 'b'.repeat(40),
    }),
  })
  const handle = await drafts.openResolution(mergeId, 'note.md')
  await drafts.abortMerge(mergeId)
  await expect(
    drafts.checkpoint({ message: 'Save', author: { name: 'Ada', email: 'ada@example.com' } }),
  ).resolves.toMatchObject({ commit: { outcome: 'unchanged' } })
  await expect(drafts.move('note.md', 'renamed.md')).resolves.toMatchObject({
    path: 'renamed.md',
  })
  expect(handle.getState().editable).toBe(false)
})

it('keeps unsaved settled text available when settlement bookkeeping cannot persist', async () => {
  const f = await resolutionFixture()
  const drafts = createNoteDrafts({
    remote: 'holi/notes',
    branch: 'main',
    storage: f.storage,
    settings: f.settings,
    inspectMerge: async () => f.inspection,
    readMergeSide: async (_id, _path, side) => ({
      present: true,
      ...f.inspection.conflicts[0]![side],
      bytes: utf8Encode(side === 'ours' ? '# Note\noriginal\n' : 'side'),
    }),
    abortMerge: async () => {
      f.inspection.id = 'settled'
    },
  })
  const handle = await drafts.openResolution(mergeId, 'note.md')
  handle.change('memory-only resolution')
  const set = f.settings.set
  f.settings.set = () => {
    throw new Error('settings unavailable')
  }
  await expect(drafts.abortMerge(mergeId)).resolves.toBeUndefined()
  expect(handle.getState()).toMatchObject({
    currentLFBody: 'memory-only resolution',
    editable: false,
    durability: 'memory-only',
  })
  f.settings.set = set
})

it('recovers unsaved full source over frontmatter after a cold native abort', async () => {
  const f = await resolutionFixture('---\ntitle: original\n---\nbody')
  const drafts = f.create()
  const handle = await drafts.openResolution(mergeId, 'note.md')
  handle.change('full source edit')
  const cold = createNoteDrafts({
    remote: 'holi/notes',
    branch: 'main',
    storage: f.storage,
    settings: f.settings,
    inspectMerge: async () => null,
  })
  const reopened = await cold.open('note.md')
  expect(reopened.getState()).toMatchObject({
    currentLFBody: 'body',
    recoveredLFBodies: ['full source edit'],
    dirty: false,
  })
  expect((await cold.open('note.md')).getState().editable).toBe(true)
  f.inspection.id = 'settled'
})

it('retains resolution text when cold recovery cannot parse unclosed frontmatter', async () => {
  const f = await resolutionFixture('---\ntitle: unclosed')
  const drafts = f.create()
  const resolution = await drafts.openResolution(mergeId, 'note.md')
  resolution.change('retained full source')
  f.inspection.id = 'settled'
  const reopened = await f.create().open('note.md')
  expect(reopened.getState()).toMatchObject({
    currentLFBody: 'retained full source',
    editable: false,
    dirty: true,
  })
})

it('prepares review and rejects edits made before acknowledgment even after autosave', async () => {
  const f = await resolutionFixture()
  const acknowledgeMerge = vi.fn(async () => {
    throw new Error('unexpected acknowledgment')
  })
  const drafts = createNoteDrafts({
    remote: 'holi/notes',
    branch: 'main',
    storage: f.storage,
    settings: f.settings,
    inspectMerge: async () => f.inspection,
    readMergeSide: async (_id, _path, side) => ({
      present: true,
      ...f.inspection.conflicts[0]![side],
      bytes: utf8Encode(side === 'ours' ? '# Note\noriginal\n' : 'side'),
    }),
    captureMergeResult: async () => f.inspection.oursEntries,
    acknowledgeMerge,
  })
  coordinators.push(drafts)
  const handle = await drafts.openResolution(mergeId, 'note.md')
  handle.change('review this')
  const review = await drafts.reviewMerge(mergeId)
  expect(await f.read()).toBe('review this')
  handle.change('later')
  await handle.flush()
  await expect(drafts.acknowledgeReviewedMerge(review)).rejects.toThrow('review again')
  expect(acknowledgeMerge).not.toHaveBeenCalled()
})

it('keeps resolution text and the retained merge after native abort refusal', async () => {
  const f = await resolutionFixture()
  const drafts = createNoteDrafts({
    remote: 'holi/notes',
    branch: 'main',
    storage: f.storage,
    settings: f.settings,
    inspectMerge: async () => f.inspection,
    readMergeSide: async (_id, _path, side) => ({
      present: true,
      ...f.inspection.conflicts[0]![side],
      bytes: utf8Encode(side === 'ours' ? '# Note\noriginal\n' : 'side'),
    }),
    abortMerge: async () => {
      throw new Error('safe native refusal')
    },
  })
  const handle = await drafts.openResolution(mergeId, 'note.md')
  handle.change('keep this resolution')
  await expect(drafts.abortMerge(mergeId)).rejects.toThrow('safe native refusal')
  expect(handle.getState()).toMatchObject({ currentLFBody: 'keep this resolution', dirty: true })
  expect(utf8Decode((await f.storage.read('note.md')).bytes)).toBe('# Note\noriginal\n')
})

it('rejects a review when a draft changes during native inspection', async () => {
  const f = await fixture()
  const inspection = {
    id: mergeId,
    headOID: 'b'.repeat(40),
    incomingOID: 'c'.repeat(40),
    baseOID: 'd'.repeat(40),
    remote: 'holi/notes',
    branch: 'main',
    nativeId: 'native',
    conflicts: [],
    oursEntries: {},
    theirsEntries: {},
    cleanEntries: {},
    acknowledged: false,
    acknowledgmentId: null,
    acknowledgedEntries: null,
  }
  const drafts = createNoteDrafts({
    remote: 'holi/notes',
    branch: 'main',
    storage: f.storage,
    settings: f.settings,
    inspectMerge: async () => inspection,
    captureMergeResult: async () => {
      handle.change('changed during inspection')
      return {}
    },
  })
  coordinators.push(drafts)
  const handle = await drafts.open('note.md')
  await expect(drafts.reviewMerge(mergeId)).rejects.toThrow('review again')
})

it('includes clean parent entries in review omissions', async () => {
  const f = await fixture()
  const inspection = {
    id: mergeId,
    headOID: 'b'.repeat(40),
    incomingOID: 'c'.repeat(40),
    baseOID: 'd'.repeat(40),
    remote: 'holi/notes',
    branch: 'main',
    nativeId: 'native',
    conflicts: [],
    oursEntries: {},
    theirsEntries: {},
    cleanEntries: {
      'clean.md': { oid: 'f'.repeat(40), mode: 0o100644 as const },
      toString: { oid: 'e'.repeat(40), mode: 0o100644 as const },
    },
    acknowledged: false,
    acknowledgmentId: null,
    acknowledgedEntries: null,
  }
  const drafts = createNoteDrafts({
    remote: 'holi/notes',
    branch: 'main',
    storage: f.storage,
    settings: f.settings,
    inspectMerge: async () => inspection,
    captureMergeResult: async () => ({}),
  })
  coordinators.push(drafts)
  expect((await drafts.reviewMerge(mergeId)).omissions).toEqual(['clean.md', 'toString'])
})

it('acknowledges only the unchanged inventory that was explicitly reviewed', async () => {
  const f = await fixture()
  const mergeId = '11111111-1111-4111-8111-111111111111'
  const entries = { 'note.md': { oid: 'a'.repeat(40), mode: 0o100644 as const } }
  const inspection = {
    id: mergeId,
    headOID: 'b'.repeat(40),
    incomingOID: 'c'.repeat(40),
    baseOID: 'd'.repeat(40),
    remote: 'holi/notes',
    branch: 'main',
    nativeId: 'native',
    conflicts: [],
    oursEntries: entries,
    theirsEntries: {
      'note.md': { oid: 'e'.repeat(40), mode: 0o100644 as const },
      'other.md': { oid: 'f'.repeat(40), mode: 0o100644 as const },
    },
    cleanEntries: {},
    acknowledged: false,
    acknowledgmentId: null,
    acknowledgedEntries: null,
  }
  const acknowledgeMerge = vi.fn(async () => ({
    acknowledgmentId: '22222222-2222-4222-8222-222222222222',
    mergeId,
    resultTreeOID: 'a'.repeat(40),
  }))
  const drafts = createNoteDrafts({
    remote: 'holi/notes',
    branch: 'main',
    storage: f.storage,
    settings: f.settings,
    inspectMerge: async () => inspection,
    captureMergeResult: async () => entries,
    acknowledgeMerge,
  })
  coordinators.push(drafts)
  const reviewed = await drafts.reviewMerge(mergeId)
  expect(reviewed.omissions).toEqual(['other.md'])
  const changed = {
    ...reviewed,
    entries: { 'note.md': { oid: '9'.repeat(40), mode: 0o100644 as const } },
  }
  await expect(drafts.acknowledgeReviewedMerge(changed)).rejects.toThrow('review again')
  expect(acknowledgeMerge).not.toHaveBeenCalled()
})

it('rejects reviewed consent after retained parent evidence changes', async () => {
  const f = await fixture()
  const inspection = {
    id: mergeId,
    headOID: 'b'.repeat(40),
    incomingOID: 'c'.repeat(40),
    baseOID: 'd'.repeat(40),
    remote: 'holi/notes',
    branch: 'main',
    nativeId: 'native',
    conflicts: [],
    oursEntries: {},
    theirsEntries: {},
    cleanEntries: {},
    acknowledged: false,
    acknowledgmentId: null,
    acknowledgedEntries: null,
  }
  const acknowledgeMerge = vi.fn(async () => {
    throw new Error('must not acknowledge stale review')
  })
  const drafts = createNoteDrafts({
    remote: 'holi/notes',
    branch: 'main',
    storage: f.storage,
    settings: f.settings,
    inspectMerge: async () => inspection,
    captureMergeResult: async () => ({}),
    acknowledgeMerge,
  })
  coordinators.push(drafts)
  const reviewed = await drafts.reviewMerge(mergeId)
  inspection.cleanEntries = { 'new-clean.md': { oid: 'f'.repeat(40), mode: 0o100644 as const } }
  await expect(drafts.acknowledgeReviewedMerge(reviewed)).rejects.toThrow('identity changed')
  expect(acknowledgeMerge).not.toHaveBeenCalled()
})

it('requires native acknowledgment evidence before accepting reviewed consent', async () => {
  const f = await fixture()
  const entries = { 'note.md': { oid: 'a'.repeat(40), mode: 0o100644 as const } }
  const inspection = {
    id: mergeId,
    headOID: 'b'.repeat(40),
    incomingOID: 'c'.repeat(40),
    baseOID: 'd'.repeat(40),
    remote: 'holi/notes',
    branch: 'main',
    nativeId: 'native',
    conflicts: [],
    oursEntries: entries,
    theirsEntries: entries,
    cleanEntries: {},
    acknowledged: false,
    acknowledgmentId: null as string | null,
    acknowledgedEntries: null as typeof entries | null,
  }
  const drafts = createNoteDrafts({
    remote: 'holi/notes',
    branch: 'main',
    storage: f.storage,
    settings: f.settings,
    inspectMerge: async () => inspection,
    captureMergeResult: async () => entries,
    acknowledgeMerge: async () => {
      inspection.acknowledged = true
      inspection.acknowledgmentId = '22222222-2222-4222-8222-222222222222'
      inspection.acknowledgedEntries = entries
      return {
        acknowledgmentId: inspection.acknowledgmentId,
        mergeId,
        resultTreeOID: 'a'.repeat(40),
      }
    },
  })
  coordinators.push(drafts)
  const reviewed = await drafts.reviewMerge(mergeId)
  await expect(drafts.acknowledgeReviewedMerge(reviewed)).resolves.toMatchObject({
    mergeId,
    acknowledgmentId: '22222222-2222-4222-8222-222222222222',
  })
})

it('does not accept an acknowledgment if a draft changes during native acknowledgment', async () => {
  const f = await fixture()
  const entries = { 'note.md': { oid: 'a'.repeat(40), mode: 0o100644 as const } }
  const inspection = {
    id: mergeId,
    headOID: 'b'.repeat(40),
    incomingOID: 'c'.repeat(40),
    baseOID: 'd'.repeat(40),
    remote: 'holi/notes',
    branch: 'main',
    nativeId: 'native',
    conflicts: [],
    oursEntries: entries,
    theirsEntries: entries,
    cleanEntries: {},
    acknowledged: false,
    acknowledgmentId: null as string | null,
    acknowledgedEntries: null as typeof entries | null,
  }
  const drafts = createNoteDrafts({
    remote: 'holi/notes',
    branch: 'main',
    storage: f.storage,
    settings: f.settings,
    inspectMerge: async () => inspection,
    captureMergeResult: async () => entries,
    acknowledgeMerge: async () => {
      handle.change('typing during acknowledgment')
      inspection.acknowledged = true
      inspection.acknowledgmentId = '22222222-2222-4222-8222-222222222222'
      inspection.acknowledgedEntries = entries
      return {
        acknowledgmentId: inspection.acknowledgmentId,
        mergeId,
        resultTreeOID: 'a'.repeat(40),
      }
    },
  })
  coordinators.push(drafts)
  const handle = await drafts.open('note.md')
  const review = await drafts.reviewMerge(mergeId)
  await expect(drafts.acknowledgeReviewedMerge(review)).rejects.toThrow('no longer matches')
  expect(handle.getState().currentLFBody).toBe('typing during acknowledgment')
  expect(utf8Decode((await f.storage.read('note.md')).bytes)).toBe('# Note\noriginal\n')
})

it('keeps queue ownership through a deferred native acknowledgment failure', async () => {
  const f = await fixture()
  const entries = { 'note.md': { oid: 'a'.repeat(40), mode: 0o100644 as const } }
  const inspection = {
    id: mergeId,
    headOID: 'b'.repeat(40),
    incomingOID: 'c'.repeat(40),
    baseOID: 'd'.repeat(40),
    remote: 'holi/notes',
    branch: 'main',
    nativeId: 'native',
    conflicts: [],
    oursEntries: entries,
    theirsEntries: entries,
    cleanEntries: {},
    acknowledged: false,
    acknowledgmentId: null,
    acknowledgedEntries: null,
  }
  let release!: () => void
  let entered!: () => void
  const started = new Promise<void>((resolve) => (entered = resolve))
  const drafts = createNoteDrafts({
    remote: 'holi/notes',
    branch: 'main',
    storage: f.storage,
    settings: f.settings,
    inspectMerge: async () => inspection,
    captureMergeResult: async () => entries,
    acknowledgeMerge: async () => {
      entered()
      await new Promise<void>((resolve) => (release = resolve))
      throw new Error('native refusal')
    },
  })
  const review = await drafts.reviewMerge(mergeId)
  const acknowledgment = drafts.acknowledgeReviewedMerge(review)
  await started
  let inspected = false
  const queuedInspection = drafts.inspectMerge().then((result) => {
    inspected = true
    return result
  })
  await new Promise((resolve) => setImmediate(resolve))
  expect(inspected).toBe(false)
  release()
  await expect(acknowledgment).rejects.toThrow('native refusal')
  await expect(queuedInspection).resolves.toBe(inspection)
})

it('rejects a stale native receipt before completion', async () => {
  const f = await fixture()
  const entries = { 'note.md': { oid: 'a'.repeat(40), mode: 0o100644 as const } }
  const inspection = {
    id: mergeId,
    headOID: 'b'.repeat(40),
    incomingOID: 'c'.repeat(40),
    baseOID: 'd'.repeat(40),
    remote: 'holi/notes',
    branch: 'main',
    nativeId: 'native',
    conflicts: [],
    oursEntries: entries,
    theirsEntries: entries,
    cleanEntries: {},
    acknowledged: true,
    acknowledgmentId: 'old-receipt',
    acknowledgedEntries: entries,
  }
  const drafts = createNoteDrafts({
    remote: 'holi/notes',
    branch: 'main',
    storage: f.storage,
    settings: f.settings,
    inspectMerge: async () => inspection,
    completeMerge: async () => {
      throw new Error('must not complete with stale receipt')
    },
  })
  await expect(
    drafts.completeMerge(mergeId, 'new-receipt', {
      message: 'Complete',
      author: { name: 'Ada', email: 'ada@example.com' },
    }),
  ).rejects.toThrow('acknowledgment or draft state changed')
})

it('completes an acknowledged native merge after coordinator restart', async () => {
  const f = await fixture()
  const entries = { 'note.md': { oid: 'a'.repeat(40), mode: 0o100644 as const } }
  const inspection = {
    id: mergeId,
    headOID: 'b'.repeat(40),
    incomingOID: 'c'.repeat(40),
    baseOID: 'd'.repeat(40),
    remote: 'holi/notes',
    branch: 'main',
    nativeId: 'native',
    conflicts: [],
    oursEntries: entries,
    theirsEntries: entries,
    cleanEntries: {},
    acknowledged: true,
    acknowledgmentId: 'native-receipt',
    acknowledgedEntries: entries,
  }
  let completed = false
  const drafts = createNoteDrafts({
    remote: 'holi/notes',
    branch: 'main',
    storage: f.storage,
    settings: f.settings,
    inspectMerge: async () => inspection,
    completeMerge: async (_id, acknowledgmentId) => {
      expect(acknowledgmentId).toBe('native-receipt')
      completed = true
      return {
        outcome: 'completed',
        treeOID: 'a'.repeat(40),
        branch: 'main',
        commitOID: 'b'.repeat(40),
        parentOIDs: ['c'.repeat(40), 'd'.repeat(40)],
      }
    },
  })
  await expect(
    drafts.completeMerge(mergeId, 'native-receipt', {
      message: 'Complete',
      author: { name: 'Ada', email: 'ada@example.com' },
    }),
  ).resolves.toMatchObject({ outcome: 'completed' })
  expect(completed).toBe(true)
})

it('recognizes a verified body publication when reopening a retained resolution', async () => {
  const f = await resolutionFixture()
  const drafts = f.create()
  const body = await drafts.open('note.md')
  body.change('published body edit')
  await body.flush()
  const restarted = createNoteDrafts({
    remote: 'holi/notes',
    branch: 'main',
    storage: f.storage,
    settings: f.settings,
    inspectMerge: async () => f.inspection,
    readMergeSide: async (_id, _path, side) => ({
      present: true,
      ...f.inspection.conflicts[0]![side],
      bytes: utf8Encode(side === 'ours' ? '# Note\noriginal\n' : 'side'),
    }),
    captureMergeResult: async () => ({
      'note.md': { oid: '1'.repeat(40), mode: 0o100644 },
    }),
  })
  const resolution = await restarted.openResolution(mergeId, 'note.md')
  expect(resolution.getState().currentLFBody).toBe('published body edit')
  await expect(restarted.reviewMerge(mergeId)).resolves.toMatchObject({ mergeId, omissions: [] })
  expect(await f.read()).toBe('published body edit')
})

it('keeps newer typing when converting a previously autosaved body', async () => {
  const f = await resolutionFixture()
  const drafts = f.create()
  const body = await drafts.open('note.md')
  body.change('autosaved')
  await body.flush()
  body.change('newer typing')
  const resolution = await drafts.openResolution(mergeId, 'note.md')
  expect(resolution.getState().currentLFBody).toBe('newer typing')
  expect(await f.read()).toBe('autosaved')
})

it('ignores a stale clean body when the working file is exactly ours', async () => {
  const f = await resolutionFixture()
  const body = await f.create().open('note.md')
  body.change('older saved body')
  await body.flush()
  const saved = await f.storage.read('note.md')
  const ours = '# Note\noriginal\n'
  await f.storage.save('note.md', utf8Encode(ours), saved.revision)
  const resolution = await f.create().openResolution(mergeId, 'note.md')
  expect(resolution.getState().currentLFBody).toBe(ours)
})

it('does not accept an external source over a retained body publication', async () => {
  const f = await resolutionFixture()
  const body = await f.create().open('note.md')
  body.change('published body edit')
  await body.flush()
  const saved = await f.storage.read('note.md')
  await f.storage.save('note.md', utf8Encode('external replacement'), saved.revision)
  await expect(f.create().openResolution(mergeId, 'note.md')).rejects.toThrow(
    'Working source no longer matches ours',
  )
})

it('preserves a clean body projection through merge settlement and restart', async () => {
  const source = 'ordinary body'
  const f = await resolutionFixture(source)
  const body = await f.create().open('note.md')
  const typed = '---\ntitle: body text\n---\nparagraph'
  body.change(typed)
  await body.flush()
  let active = true
  const drafts = createNoteDrafts({
    remote: 'holi/notes',
    branch: 'main',
    storage: f.storage,
    settings: f.settings,
    inspectMerge: async () => (active ? f.inspection : null),
    readMergeSide: async (_id, _path, side) => ({
      present: true,
      ...f.inspection.conflicts[0]![side],
      bytes: utf8Encode(side === 'ours' ? source : 'side'),
    }),
    abortMerge: async () => {
      active = false
    },
  })
  await drafts.openResolution(mergeId, 'note.md')
  await drafts.abortMerge(mergeId)
  const reopened = await f.create().open('note.md')
  expect(reopened.getState().currentLFBody).toBe(typed)
})

it('reconciles cold settled resolution records before relocating another note', async () => {
  const f = await resolutionFixture()
  await f.storage.create('other.md', utf8Encode('other note'))
  let active = true
  const drafts = createNoteDrafts({
    remote: 'holi/notes',
    branch: 'main',
    storage: f.storage,
    settings: f.settings,
    inspectMerge: async () => (active ? f.inspection : null),
    readMergeSide: async (_id, _path, side) => ({
      present: true,
      ...f.inspection.conflicts[0]![side],
      bytes: utf8Encode(side === 'ours' ? '# Note\noriginal\n' : 'side'),
    }),
  })
  const resolution = await drafts.openResolution(mergeId, 'note.md')
  resolution.change('unpublished resolution text')
  active = false
  const cold = createNoteDrafts({
    remote: 'holi/notes',
    branch: 'main',
    storage: f.storage,
    settings: f.settings,
    inspectMerge: async () => (active ? f.inspection : null),
  })
  await expect(cold.move('other.md', 'renamed.md')).resolves.toMatchObject({
    path: 'renamed.md',
  })
  expect(utf8Decode((await f.storage.read('note.md')).bytes)).toBe('# Note\noriginal\n')
  const recovered = await cold.open('note.md')
  expect(recovered.getState()).toMatchObject({
    currentLFBody: '# Note\noriginal\n',
    recoveredLFBodies: ['unpublished resolution text'],
  })
})

it('propagates merge-side refusal without flushing or changing a retained draft', async () => {
  const f = await fixture()
  const drafts = createNoteDrafts({
    remote: 'holi/notes',
    branch: 'main',
    storage: f.storage,
    settings: f.settings,
    readMergeSide: async (id, path, side) => {
      if (id !== '22222222-2222-4222-8222-222222222222') throw new Error('Merge identity changed')
      if (path !== 'note.md' || side !== 'theirs') throw new Error('Unexpected stage')
      return { present: true, bytes: Uint8Array.of(0xff, 0), mode: 0o100644, oid: 'f'.repeat(40) }
    },
    commitWorkingCopy: async () => {
      throw new Error('Unexpected commit')
    },
  })
  const handle = await drafts.open('note.md')
  handle.change('unflushed draft')
  await expect(
    drafts.readMergeSide('11111111-1111-4111-8111-111111111111', 'note.md', 'ours'),
  ).rejects.toThrow('Merge identity changed')
  const side = await drafts.readMergeSide(
    '22222222-2222-4222-8222-222222222222',
    'note.md',
    'theirs',
  )
  expect(side.bytes).toEqual(Uint8Array.of(0xff, 0))
  expect(handle.getState().currentLFBody).toBe('unflushed draft')
  expect(handle.getState().dirty).toBe(true)
  expect(utf8Decode((await f.storage.read('note.md')).bytes)).toBe('# Note\noriginal\n')
})
