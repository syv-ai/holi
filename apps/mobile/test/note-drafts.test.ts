import { mkdtemp, mkdir, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createNoteDrafts } from '../app/note-drafts'
import { createVaultStorage } from '../app/vault-storage'
import { utf8Decode, utf8Encode } from '../app/utf8'
import { nodeFiles } from './native-files-node'

const roots: string[] = []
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
  const create = (remote = 'holi/notes', branch = 'main') =>
    createNoteDrafts({ remote, branch, storage, settings })
  return { root: vault, storage, values, settings, create }
}
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

describe('mobile note drafts', () => {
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

  it('keeps the original newline convention over repeated saves', async () => {
    const f = await fixture('# Note\r\noriginal\r\n')
    const draft = await f.create().open('note.md')
    draft.change('first')
    await draft.flush()
    draft.change('second\nline')
    await draft.flush()
    expect(utf8Decode((await f.storage.read('note.md')).bytes)).toBe('second\r\nline')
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

  it('preserves corrupt records and blocks editing', async () => {
    const f = await fixture()
    f.values.set('holi.mobile.note-draft.v2:holi%2Fnotes:main:note.md', '{broken')
    const handle = await f.create().open('note.md')
    expect(handle.getState().error).toBe('Draft recovery unavailable')
    expect(f.values.get('holi.mobile.note-draft.v2:holi%2Fnotes:main:note.md')).toBe('{broken')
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
    expect(stale.getState().currentLFBody).toBe('stale')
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
