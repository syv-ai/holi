import { mkdtemp, mkdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { createNoteDrafts } from '../app/note-drafts'
import { createVaultStorage } from '../app/vault-storage'
import { utf8Decode, utf8Encode } from '../app/utf8'
import { nodeFiles } from './native-files-node'

const cleanup: (() => Promise<unknown>)[] = []
afterEach(async () => {
  for (const dispose of cleanup.splice(0).reverse()) await dispose()
})
const metadata = { message: 'save notes', author: { name: 'Ada', email: 'ada@example.test' } }
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'holi-checkpoints-'))
  cleanup.push(() => rm(root, { recursive: true, force: true }))
  await mkdir(join(root, 'vault'))
  const storage = createVaultStorage(nodeFiles, { root: join(root, 'vault'), remote: 'holi/notes' })
  await storage.create('a.md', utf8Encode('original A'))
  await storage.create('b.md', utf8Encode('original B'))
  const values = new Map<string, string>()
  let rejectSettings = false
  const settings = {
    get: (key: string) => values.get(key),
    set: (key: string, value: string) => {
      if (rejectSettings) throw new Error('settings unavailable')
      values.set(key, value)
    },
    remove: (key: string) => {
      values.delete(key)
    },
    keys: () => [...values.keys()],
  }
  const commit = vi.fn(async () => ({
    outcome: 'unchanged' as const,
    branch: 'main',
    treeOID: 'a'.repeat(40),
    parentOID: 'b'.repeat(40),
  }))
  const integrate = vi.fn(async () => null)
  const create = (remote = 'holi/notes', branch = 'main') => {
    const drafts = createNoteDrafts({
      remote,
      branch,
      storage,
      settings,
      commitWorkingCopy: commit,
      integrateFetched: integrate,
    })
    cleanup.push(() => drafts.flushAll())
    return drafts
  }
  return {
    storage,
    values,
    settings,
    commit,
    integrate,
    create,
    failSettings: (value: boolean) => {
      rejectSettings = value
    },
  }
}

it('refuses a settings failure on a previously published draft and can retry', async () => {
  const f = await fixture()
  const drafts = f.create()
  const a = await drafts.open('a.md')
  const b = await drafts.open('b.md')
  a.change('saved A')
  b.change('saved B')
  let release!: () => void
  let entered!: () => void
  const held = new Promise<void>((resolve) => {
    entered = resolve
  })
  const save = f.storage.save.bind(f.storage)
  f.storage.save = async (...args) => {
    if (args[0] === 'b.md') {
      entered()
      await new Promise<void>((resolve) => {
        release = resolve
      })
    }
    return save(...args)
  }
  const checkpoint = drafts.checkpoint(metadata)
  const rejection = expect(checkpoint).rejects.toThrow()
  await held
  f.failSettings(true)
  a.change('newest A')
  f.failSettings(false)
  release()
  await rejection
  expect(f.commit).not.toHaveBeenCalled()
  f.storage.save = save
  await expect(drafts.checkpoint(metadata)).resolves.toMatchObject({ pending: false })
  expect(utf8Decode((await f.storage.read('a.md')).bytes)).toBe('newest A')
  expect(f.commit).toHaveBeenCalledOnce()
})

it('retries final settings confirmation after successful file publication', async () => {
  const f = await fixture()
  const drafts = f.create()
  const draft = await drafts.open('a.md')
  draft.change('published')
  const save = f.storage.save.bind(f.storage)
  f.storage.save = async (...args) => {
    const result = await save(...args)
    f.failSettings(true)
    return result
  }
  await expect(drafts.checkpoint(metadata)).rejects.toThrow()
  expect(f.commit).not.toHaveBeenCalled()
  f.failSettings(false)
  f.storage.save = save
  await expect(drafts.checkpoint(metadata)).resolves.toMatchObject({ pending: false })
  expect(draft.getState()).toMatchObject({ error: undefined, dirty: false })
})

it('durably settles a cold candidate already published and does not replay over later edits', async () => {
  const f = await fixture()
  const original = f.create()
  const draft = await original.open('a.md')
  draft.change('published')
  const save = f.storage.save.bind(f.storage)
  f.storage.save = async (...args) => {
    await save(...args)
    throw new Error('publication receipt lost')
  }
  await expect(draft.flush()).rejects.toThrow()
  f.storage.save = save
  const cold = f.create()
  await expect(cold.checkpoint(metadata)).resolves.toMatchObject({ pending: false })
  const published = await f.storage.read('a.md')
  await save('a.md', utf8Encode('external edit'), published.revision)
  await expect(f.create().checkpoint(metadata)).resolves.toMatchObject({ pending: false })
  expect(utf8Decode((await f.storage.read('a.md')).bytes)).toBe('external edit')
})

it('captures metadata before queued publication and leaves other branches and vaults alone', async () => {
  const f = await fixture()
  const otherBranch = await f.create('holi/notes', 'other').open('b.md')
  otherBranch.change('other branch')
  const otherVault = await f.create('other/vault').open('b.md')
  otherVault.change('other vault')
  const drafts = f.create('HOLI/NOTES')
  const a = await drafts.open('a.md')
  a.change('selected')
  const input = {
    message: 'original message',
    author: { name: 'Original', email: 'original@example.test' },
  }
  const pending = drafts.checkpoint(input)
  input.message = 'mutated'
  input.author.name = 'Mutated'
  await expect(pending).resolves.toMatchObject({ pending: false })
  expect(f.commit).toHaveBeenCalledWith({
    message: 'original message',
    author: { name: 'Original', email: 'original@example.test' },
  })
  expect(utf8Decode((await f.storage.read('b.md')).bytes)).toBe('original B')
})

it('checkpoints cold drafts before applying fetched integration and returns retained conflicts', async () => {
  const f = await fixture()
  const first = f.create()
  const draft = await first.open('a.md')
  draft.change('retained before merge')
  const save = f.storage.save.bind(f.storage)
  f.storage.save = async (...args) => {
    await save(...args)
    throw new Error('publication receipt lost')
  }
  await expect(draft.flush()).rejects.toThrow()
  f.storage.save = save
  const cold = f.create()
  const merge = { id: 'merge', headOID: 'a', incomingOID: 'b', baseOID: 'c' }
  f.integrate.mockImplementationOnce(async () => {
    expect(utf8Decode((await f.storage.read('a.md')).bytes)).toBe('retained before merge')
    return merge
  })
  await expect(cold.integrateFetched(metadata)).resolves.toMatchObject({
    checkpoint: { pending: false },
    merge,
    pending: false,
  })
  expect(f.commit).toHaveBeenCalledOnce()
})

it('refuses corrupt scoped records and dirty missing sources without a commit', async () => {
  const f = await fixture()
  const drafts = f.create()
  const a = await drafts.open('a.md')
  a.change('retained')
  const key = [...f.values.keys()][0]!
  const original = f.values.get(key)!
  f.values.set(key, '{bad')
  await expect(drafts.checkpoint(metadata)).rejects.toThrow()
  expect(f.commit).not.toHaveBeenCalled()
  f.values.set(key, original)
  const read = f.storage.read.bind(f.storage)
  f.storage.read = async () => {
    throw new Error('missing source')
  }
  await expect(f.create().checkpoint(metadata)).rejects.toThrow()
  expect(f.commit).not.toHaveBeenCalled()
  f.storage.read = read
})
