import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, describe, expect, it } from 'vitest'
import { createSeenRevisions } from '../src/main/vault/subscriptions'
import { createUnreadReceipts } from '../src/main/vault/unread-receipts'
import {
  cleanupFixtures,
  commitFile,
  makeClone,
  makeRemote,
  plainGit,
} from './helpers/git-fixtures'

afterAll(cleanupFixtures)

describe('unread receipts', () => {
  let root: string
  afterEach(async () => {
    if (root) await rm(root, { recursive: true, force: true })
  })

  it('acknowledges captured revisions by file, folder, and vault without sampling HEAD', async () => {
    root = await mkdtemp(join(tmpdir(), 'unread-receipts-'))
    const repo = await makeClone(await makeRemote())
    const hashes = new Map<string, string>()
    for (const [path, content] of [
      ['notes/a.md', 'a1'],
      ['notes/b.md', 'b1'],
      ['elsewhere/c.md', 'c1'],
      ['notes/a.md', 'a2'],
    ]) {
      await commitFile(repo, path, content)
      hashes.set(`${path}:${content}`, (await plainGit(repo, ['rev-parse', 'HEAD'])).trim())
    }
    const ancestor = async (a: string, b: string) =>
      (await plainGit(repo, ['merge-base', a, b])).trim() === a
    const store = createSeenRevisions(join(root, 'seen.json'))
    const acknowledge = (path: string, revision: string, valid: () => boolean) =>
      store.acknowledge('owner/repo', path, revision, ancestor, {
        stillOwned: valid,
        publishOwned: valid,
      })
    const entries = [
      { path: 'notes/a.md', revision: hashes.get('notes/a.md:a1')! },
      { path: 'notes/b.md', revision: hashes.get('notes/b.md:b1')! },
      { path: 'elsewhere/c.md', revision: hashes.get('elsewhere/c.md:c1')! },
    ]
    const receipts = createUnreadReceipts()
    const token = receipts.capture({
      remote: 'owner/repo',
      entries,
      valid: () => true,
      acknowledge,
    })!
    entries[0]!.revision = hashes.get('notes/a.md:a2')!
    expect(
      await receipts.acknowledge({ remote: 'owner/repo', path: 'notes/a.md', receipt: token }),
    ).toBe(true)
    expect(await store.get('owner/repo', 'notes/a.md')).toEqual({
      seen: hashes.get('notes/a.md:a1'),
      previous: null,
    })
    expect(
      await receipts.acknowledge({ remote: 'owner/repo', path: 'notes/a.md', receipt: token }),
    ).toBe(false)
    await acknowledge('notes/a.md', hashes.get('notes/a.md:a2')!, () => true)
    const stale = receipts.capture({
      remote: 'owner/repo',
      entries: [{ path: 'notes/a.md', revision: hashes.get('notes/a.md:a1')! }],
      valid: () => true,
      acknowledge,
    })!
    expect(
      await receipts.acknowledge({ remote: 'owner/repo', path: 'notes/a.md', receipt: stale }),
    ).toBe(true)
    expect(await store.get('owner/repo', 'notes/a.md')).toEqual({
      seen: hashes.get('notes/a.md:a2'),
      previous: hashes.get('notes/a.md:a1'),
    })

    const folder = receipts.capture({
      remote: 'owner/repo',
      entries,
      valid: () => true,
      acknowledge,
    })!
    expect(
      await receipts.acknowledge({ remote: 'owner/repo', path: 'notes', receipt: folder }),
    ).toBe(true)
    expect(await store.get('owner/repo', 'notes/b.md')).toEqual({
      seen: hashes.get('notes/b.md:b1'),
      previous: null,
    })
    expect(await store.get('owner/repo', 'elsewhere/c.md')).toBeNull()

    const vault = receipts.capture({
      remote: 'owner/repo',
      entries,
      valid: () => true,
      acknowledge,
    })!
    expect(await receipts.acknowledge({ remote: 'owner/repo', path: '', receipt: vault })).toBe(
      true,
    )
    expect(await store.get('owner/repo', 'elsewhere/c.md')).toEqual({
      seen: hashes.get('elsewhere/c.md:c1'),
      previous: null,
    })
  })

  it('refuses invalid context, remote mismatch, and unsafe captured entries', async () => {
    const receipts = createUnreadReceipts()
    let active = true
    const acknowledge = async () => undefined
    const args = {
      remote: 'owner/repo',
      entries: [{ path: 'note.md', revision: 'a'.repeat(40) }],
      valid: () => active,
      acknowledge,
    }
    expect(
      receipts.capture({ ...args, entries: [{ path: '.env', revision: 'a'.repeat(40) }] }),
    ).toBeNull()
    const token = receipts.capture(args)!
    expect(await receipts.acknowledge({ remote: 'other/repo', path: '', receipt: token })).toBe(
      false,
    )
    const invalidated = receipts.capture(args)!
    active = false
    expect(
      await receipts.acknowledge({ remote: 'owner/repo', path: '', receipt: invalidated }),
    ).toBe(false)
  })
})
