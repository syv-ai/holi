import { mkdtemp, mkdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { createCancellation } from '../app/device-auth'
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
    outcome: 'committed' as const,
    branch: 'main',
    treeOID: 'a'.repeat(40),
    parentOID: 'b'.repeat(40),
    commitOID: 'c'.repeat(40),
  }))
  const publish = vi.fn(async () => {})
  const merge = { id: 'merge', headOID: 'a', incomingOID: 'b', baseOID: 'c' }
  const integrate = vi.fn(async () => merge)
  const create = (
    remote = 'holi/notes',
    branch = 'main',
    fetchWorkingCopy: () => Promise<void> = async () => {},
  ) => {
    const drafts = createNoteDrafts({
      remote,
      branch,
      storage,
      settings,
      commitWorkingCopy: commit,
      publishWorkingCopy: publish,
      integrateFetched: integrate,
      fetchWorkingCopy,
      workingCopyStatus: async () => ({ changes: [], merge: null }),
    })
    cleanup.push(() => drafts.flushAll())
    return drafts
  }
  return {
    storage,
    values,
    settings,
    commit,
    publish,
    integrate,
    create,
    failSettings: (value: boolean) => {
      rejectSettings = value
    },
  }
}

it('syncs only after integration is conflict-free and observes pending work', async () => {
  const f = await fixture()
  f.integrate.mockResolvedValueOnce(null)
  const drafts = f.create()
  const result = await drafts.sync(metadata)
  expect(f.publish).toHaveBeenCalledOnce()
  expect(result.pending).toBe(false)
})

it('publishes retained cold drafts only for the matching vault and branch', async () => {
  const f = await fixture()
  const original = f.create()
  const draft = await original.open('a.md')
  draft.change('retained without a live editor')
  const save = f.storage.save.bind(f.storage)
  f.storage.save = async (...args) => {
    await save(...args)
    throw new Error('publication receipt lost')
  }
  await expect(draft.flush()).rejects.toThrow()
  f.storage.save = save
  const otherBranch = f.create('holi/notes', 'other')
  const otherVault = f.create('other/vault')
  await expect(otherBranch.checkpoint(metadata)).resolves.toMatchObject({ pending: false })
  await expect(otherVault.checkpoint(metadata)).resolves.toMatchObject({ pending: false })
  expect(utf8Decode((await f.storage.read('a.md')).bytes)).toBe('retained without a live editor')
  await expect(f.create('HOLI/NOTES').checkpoint(metadata)).resolves.toMatchObject({
    pending: false,
  })
  expect(f.commit).toHaveBeenCalledTimes(3)
  expect(utf8Decode((await f.storage.read('a.md')).bytes)).toBe('retained without a live editor')
})

it('returns a faithful unchanged commit receipt on retry after publication confirmation fails', async () => {
  const f = await fixture()
  f.commit.mockResolvedValueOnce({
    outcome: 'unchanged',
    branch: 'main',
    treeOID: 'd'.repeat(40),
    parentOID: 'e'.repeat(40),
  })
  const drafts = f.create()
  const draft = await drafts.open('a.md')
  draft.change('already committed')
  const save = f.storage.save.bind(f.storage)
  f.storage.save = async (...args) => {
    await save(...args)
    f.failSettings(true)
    return
  }
  await expect(drafts.checkpoint(metadata)).rejects.toThrow()
  f.failSettings(false)
  f.storage.save = save
  await expect(drafts.checkpoint(metadata)).resolves.toMatchObject({
    pending: false,
    commit: {
      outcome: 'unchanged',
      branch: 'main',
      treeOID: 'd'.repeat(40),
      parentOID: 'e'.repeat(40),
    },
  })
  expect(f.commit).toHaveBeenCalledOnce()
  expect(draft.getState()).toMatchObject({ currentLFBody: 'already committed', dirty: false })
})

it('refuses managed publication when checkpoint persistence fails', async () => {
  const f = await fixture()
  const drafts = f.create()
  const draft = await drafts.open('a.md')
  draft.change('must be retained')
  f.failSettings(true)
  await expect(drafts.publish(metadata)).rejects.toThrow()
  expect(f.publish).not.toHaveBeenCalled()
  expect(f.commit).not.toHaveBeenCalled()
  expect(draft.getState()).toMatchObject({ currentLFBody: 'must be retained', dirty: true })
})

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

it('publishes the strict checkpoint and reports newer typing without losing it', async () => {
  const f = await fixture()
  const drafts = f.create()
  const draft = await drafts.open('a.md')
  draft.change('checkpointed body')
  let release!: () => void
  let entered!: () => void
  const held = new Promise<void>((resolve) => {
    entered = resolve
  })
  f.publish.mockImplementationOnce(async () => {
    entered()
    await new Promise<void>((resolve) => {
      release = resolve
    })
  })
  const publishing = drafts.publish(metadata)
  await held
  draft.change('newer typed body')
  release()
  await expect(publishing).resolves.toMatchObject({
    checkpoint: { commit: { outcome: 'committed' }, pending: false },
    pending: true,
  })
  expect(draft.getState()).toMatchObject({ currentLFBody: 'newer typed body', dirty: true })
  expect(utf8Decode((await f.storage.read('a.md')).bytes)).toBe('checkpointed body')
  expect(f.publish).toHaveBeenCalledOnce()
})

it('retains the local checkpoint and structured refusal when managed publication fails', async () => {
  const f = await fixture()
  const drafts = f.create()
  const draft = await drafts.open('a.md')
  draft.change('retained for retry')
  f.publish.mockRejectedValueOnce(
    Object.assign(new Error('transport failed'), { refusal: { code: 'offline' } }),
  )
  await expect(drafts.publish(metadata)).rejects.toMatchObject({
    message: 'transport failed',
    refusal: { code: 'offline' },
  })
  expect(utf8Decode((await f.storage.read('a.md')).bytes)).toBe('retained for retry')
  expect(f.commit).toHaveBeenCalledOnce()
  await expect(drafts.publish(metadata)).resolves.toMatchObject({ pending: false })
  expect(f.commit).toHaveBeenCalledTimes(2)
})

it.each(['integrateFetched', 'fetchAndIntegrate'] as const)(
  '%s checkpoints cold drafts before integration and returns retained conflicts',
  async (operation) => {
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
    await expect(cold[operation](metadata)).resolves.toMatchObject({
      checkpoint: { pending: false },
      merge,
      pending: false,
    })
    expect(f.commit).toHaveBeenCalledOnce()
    expect(f.integrate).toHaveBeenCalledOnce()
  },
)

it.each(['integrateFetched', 'fetchAndIntegrate'] as const)(
  '%s retains typing during integration and prevents stale saves',
  async (operation) => {
    const f = await fixture()
    const drafts = f.create()
    const draft = await drafts.open('a.md')
    draft.change('confirmed body')
    let release!: () => void
    let entered!: () => void
    const held = new Promise<void>((resolve) => {
      entered = resolve
    })
    f.integrate.mockImplementationOnce(async () => {
      entered()
      await new Promise<void>((resolve) => {
        release = resolve
      })
      const current = await f.storage.read('a.md')
      await f.storage.save('a.md', utf8Encode('integrated remote bytes'), current.revision)
      return { id: 'merge', headOID: 'a', incomingOID: 'b', baseOID: 'c' }
    })
    const integration = drafts[operation](metadata)
    await held
    draft.change('newer typed body')
    release()
    await expect(integration).resolves.toMatchObject({ pending: true })
    expect(draft.getState()).toMatchObject({ currentLFBody: 'newer typed body', dirty: true })
    expect(utf8Decode((await f.storage.read('a.md')).bytes)).toBe('integrated remote bytes')
    await expect(draft.flush()).rejects.toThrow()
    expect(utf8Decode((await f.storage.read('a.md')).bytes)).toBe('integrated remote bytes')
  },
)

it.each(['integrateFetched', 'fetchAndIntegrate'] as const)(
  '%s refuses integration after checkpoint publication failure and continues the queue',
  async (operation) => {
    const f = await fixture()
    const drafts = f.create()
    const draft = await drafts.open('a.md')
    draft.change('retained body')
    const save = f.storage.save.bind(f.storage)
    let refuseSave = true
    f.storage.save = async (...args) => {
      if (refuseSave) {
        refuseSave = false
        throw new Error('revision refused')
      }
      return save(...args)
    }
    const refused = drafts[operation](metadata)
    const later = drafts.checkpoint(metadata)
    await expect(refused).rejects.toThrow()
    await expect(later).resolves.toMatchObject({ pending: false })
    expect(f.integrate).not.toHaveBeenCalled()
    expect(utf8Decode((await f.storage.read('a.md')).bytes)).toBe('retained body')
  },
)

it('fetches only after checkpoint and never integrates a stale ref after fetch failure', async () => {
  const f = await fixture()
  let offline = true
  let checkpointedBody: string | undefined
  const drafts = f.create('holi/notes', 'main', async () => {
    checkpointedBody = utf8Decode((await f.storage.read('a.md')).bytes)
    if (offline) throw new Error('offline')
  })
  const draft = await drafts.open('a.md')
  draft.change('checkpoint first')
  const request = {
    message: 'captured request',
    author: { name: 'Captured', email: 'captured@example.test' },
  }
  f.commit.mockImplementationOnce(async () => {
    return {
      outcome: 'committed',
      branch: 'main',
      treeOID: 'a'.repeat(40),
      parentOID: 'b'.repeat(40),
      commitOID: 'c'.repeat(40),
    }
  })
  const pending = drafts.fetchAndIntegrate(request)
  request.message = 'mutated'
  request.author.name = 'Mutated'
  await expect(pending).rejects.toThrow('offline')
  expect(checkpointedBody).toBe('checkpoint first')
  expect(f.commit).toHaveBeenCalledWith({
    message: 'captured request',
    author: { name: 'Captured', email: 'captured@example.test' },
  })
  expect(f.integrate).not.toHaveBeenCalled()
  expect(utf8Decode((await f.storage.read('a.md')).bytes)).toBe('checkpoint first')
  offline = false
  await expect(drafts.fetchAndIntegrate(metadata)).resolves.toMatchObject({
    merge: { id: 'merge' },
    pending: false,
  })
})

it('refuses invalid fetch-and-integrate metadata before transport', async () => {
  const f = await fixture()
  const fetchWorkingCopy = vi.fn(async () => {})
  const drafts = f.create('holi/notes', 'main', fetchWorkingCopy)
  await expect(
    drafts.fetchAndIntegrate({ message: '', author: { name: 'Ada', email: 'ada@example.test' } }),
  ).rejects.toThrow()
  expect(fetchWorkingCopy).not.toHaveBeenCalled()
  expect(f.commit).not.toHaveBeenCalled()
  expect(f.integrate).not.toHaveBeenCalled()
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

it.each(['publish', 'fetchAndIntegrate'] as const)(
  '%s preserves checkpointed and newer draft work when cancelled during commit',
  async (operation) => {
    const f = await fixture()
    const drafts = f.create()
    const draft = await drafts.open('a.md')
    draft.change('checkpointed body')
    const cancellation = createCancellation()
    f.commit.mockImplementationOnce(async () => {
      cancellation.abort()
      draft.change('newer retained body')
      return {
        outcome: 'committed',
        branch: 'main',
        treeOID: 'a'.repeat(40),
        parentOID: 'b'.repeat(40),
        commitOID: 'c'.repeat(40),
      }
    })
    await expect(
      drafts[operation](metadata, { signal: cancellation.signal }),
    ).rejects.toMatchObject({ cancelled: true })
    expect(utf8Decode((await f.storage.read('a.md')).bytes)).toBe('checkpointed body')
    expect(draft.getState()).toMatchObject({ currentLFBody: 'newer retained body', dirty: true })
    expect(f.publish).not.toHaveBeenCalled()
    expect(f.integrate).not.toHaveBeenCalled()
    await draft.flush()
    expect(utf8Decode((await f.storage.read('a.md')).bytes)).toBe('newer retained body')
  },
)

it('does not integrate an older fetched ref after cancellation of the current fetch', async () => {
  const f = await fixture()
  const cancellation = createCancellation()
  const drafts = f.create('holi/notes', 'main', async () => {
    cancellation.abort()
  })
  await expect(
    drafts.fetchAndIntegrate(metadata, { signal: cancellation.signal }),
  ).rejects.toMatchObject({ cancelled: true })
  expect(f.integrate).not.toHaveBeenCalled()
})

it.each(['publish', 'fetchAndIntegrate'] as const)(
  '%s cancels queued work without publishing a draft or starting another checkpoint',
  async (operation) => {
    const f = await fixture()
    const drafts = f.create()
    let release!: () => void
    const blocked = new Promise<void>((resolve) => {
      release = resolve
    })
    let enter!: () => void
    const entered = new Promise<void>((resolve) => {
      enter = resolve
    })
    const receipt = {
      outcome: 'committed' as const,
      branch: 'main',
      treeOID: 'a'.repeat(40),
      parentOID: 'b'.repeat(40),
      commitOID: 'c'.repeat(40),
    }
    f.commit.mockImplementationOnce(async () => {
      enter()
      await blocked
      return receipt
    })
    const owner = drafts.checkpoint(metadata)
    await entered
    const cancellation = createCancellation()
    const options = { signal: cancellation.signal }
    const queued = drafts[operation](metadata, options)
    const rejected = expect(queued).rejects.toMatchObject({ cancelled: true })
    options.signal = createCancellation().signal
    cancellation.abort()
    release()
    await owner
    await rejected
    expect(f.commit).toHaveBeenCalledTimes(1)
    expect(f.publish).not.toHaveBeenCalled()
    expect(f.integrate).not.toHaveBeenCalled()
  },
)
