import { execFile } from 'node:child_process'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { TRPCError } from '@trpc/server'
import { describe, expect, it, vi } from 'vitest'
import { rig, REMOTE } from './helpers/router-fixtures'
import { commitChanges } from './commit-changes'
import { createSeenRevisions } from '../src/main/vault/subscriptions'

const exec = promisify(execFile)

describe('subscribed unread IPC', () => {
  async function realRepo() {
    const fixture = await rig({}, undefined, { initializeGit: false })
    const { root, caller, host, session } = fixture
    await mkdir(join(root, 'notes'), { recursive: true })
    await exec('git', ['init', '-b', 'main', root])
    await exec('git', ['-C', root, 'config', 'commit.gpgsign', 'false'])
    await exec('git', ['-C', root, 'config', 'user.name', 'Test'])
    await exec('git', ['-C', root, 'config', 'user.email', 'test@example.invalid'])
    await exec('git', [
      '-C',
      root,
      'remote',
      'add',
      'origin',
      'https://github.com/syv-ai/1brain.git',
    ])
    await writeFile(join(root, 'seed.md'), 'seed\n')
    await commit(root, ['seed.md'], 'seed')
    const localRemote = join(fixture.base, 'query-origin.git')
    await exec('git', ['clone', '--bare', root, localRemote])
    await exec('git', ['-C', root, 'remote', 'set-url', '--push', 'origin', localRemote])
    await exec('git', ['-C', root, 'config', '--local', 'protocol.https.allow', 'never'])
    await caller.vaults.open({ remote: REMOTE })
    const active = host.active()!
    active.pause('unread history fixture')
    await active.drainSync()
    active.repo.push = vi.fn(async () => ({ kind: 'nothing-to-push' as const }))
    active.repo.pull = vi.fn(async () => ({ kind: 'up-to-date' as const }))
    active.repo.fetch = vi.fn(async () => {})
    Object.defineProperty(session, 'viewer', { configurable: true, value: { accountId: 42 } })
    return { ...fixture, active }
  }

  async function commit(root: string, paths: string[], message: string) {
    await exec('git', ['-C', root, 'add', '-f', '--', ...paths])
    await exec('git', [
      '-C',
      root,
      '-c',
      'core.hooksPath=/dev/null',
      '-c',
      'commit.gpgsign=false',
      'commit',
      '-m',
      message,
    ])
    return (await exec('git', ['-C', root, 'rev-parse', 'HEAD'])).stdout.trim()
  }

  async function add(root: string, path: string, text = `${path}\n`) {
    await mkdir(join(root, path, '..'), { recursive: true })
    await writeFile(join(root, path), text)
  }

  it('is empty by default, then captures a subscribed revision and keeps later work unread', async () => {
    const { caller, active, userData } = await realRepo()
    await expect(caller.files.unread({ remote: REMOTE })).resolves.toMatchObject({
      paths: [],
      receipt: null,
      histories: [],
    })
    await caller.subscriptions.set({ remote: REMOTE, path: '', enabled: true })
    const baseline = await active.repo.head()
    await add(active.root, 'notes/one.md')
    const capturedSha = await commit(active.root, ['notes/one.md'], 'add note')
    const captured = await caller.files.unread({ remote: REMOTE })
    expect(captured.paths).toEqual(['notes/one.md'])
    expect(captured.histories).toEqual([{ path: '', complete: true, history: 'ok' }])
    expect(captured.receipt).toBeTruthy()
    await add(active.root, 'notes/one.md', 'later\n')
    const laterSha = await commit(active.root, ['notes/one.md'], 'later edit')
    await expect(
      caller.files.markRead({
        remote: REMOTE,
        path: 'notes/one.md',
        receipt: captured.receipt!,
      }),
    ).resolves.toBeTruthy()
    const next = await caller.files.unread({ remote: REMOTE })
    expect(next.paths).toEqual(['notes/one.md'])
    expect(await caller.subscriptions.changes({ remote: REMOTE, path: '' })).toMatchObject({
      baseline,
      complete: true,
    })
    expect(capturedSha).not.toBe(laterSha)
    expect(
      await createSeenRevisions(join(userData, 'subscription-seen.json')).get(
        REMOTE,
        'notes/one.md',
      ),
    ).toMatchObject({
      seen: capturedSha,
    })
    expect((await caller.files.unread({ remote: REMOTE })).paths).toContain('notes/one.md')
  })

  it('keeps long-lived unread receipts bounded to acknowledged prefixes without moving the baseline', async () => {
    const { caller, active } = await realRepo()
    await caller.subscriptions.set({ remote: REMOTE, path: 'notes', enabled: true })
    const baseline = (await active.repo.head())!
    await commitChanges(active.root, 'notes/early.md', 1)
    await commitChanges(active.root, 'outside.md', 1100)
    await commitChanges(active.root, 'notes/reviewed.md', 380)
    const captured = await caller.files.unread({ remote: REMOTE })
    expect(captured.histories).toEqual([{ path: 'notes', complete: true, history: 'ok' }])
    expect(captured.paths.sort()).toEqual(['notes/early.md', 'notes/reviewed.md'])
    expect(captured.receipt).toBeTruthy()
    await commitChanges(active.root, 'notes/reviewed.md', 3)
    await caller.files.markRead({
      remote: REMOTE,
      path: 'notes/reviewed.md',
      receipt: captured.receipt!,
    })
    const next = await caller.files.unread({ remote: REMOTE })
    expect(next.paths.sort()).toEqual(['notes/early.md', 'notes/reviewed.md'])
    const changes = await caller.subscriptions.changes({ remote: REMOTE, path: 'notes' })
    expect(changes).toMatchObject({ baseline, complete: true })
    expect(changes.changes).toHaveLength(4)
    await caller.files.markRead({ remote: REMOTE, path: 'notes', receipt: next.receipt! })
    expect((await caller.files.unread({ remote: REMOTE })).paths).toEqual([])
    expect(await caller.subscriptions.changes({ remote: REMOTE, path: 'notes' })).toMatchObject({
      baseline,
      complete: true,
      changes: [],
    })
  })

  it('uses the captured scope tip for overlapping scopes with different baselines', async () => {
    const { caller, active } = await realRepo()
    await caller.subscriptions.set({ remote: REMOTE, path: '', enabled: true })
    await add(active.root, 'notes/one.md')
    await commit(active.root, ['notes/one.md'], 'first')
    await caller.subscriptions.set({ remote: REMOTE, path: 'notes', enabled: true })
    await add(active.root, 'notes/two.md')
    await commit(active.root, ['notes/two.md'], 'second')
    const result = await caller.files.unread({ remote: REMOTE })
    expect(new Set(result.paths)).toEqual(new Set(['notes/one.md', 'notes/two.md']))
    expect(result.histories).toHaveLength(2)
  })

  it('acknowledges only a folder selection and invalidates receipts across unsubscribe and resubscribe', async () => {
    const { caller, active, userData } = await realRepo()
    await caller.subscriptions.set({ remote: REMOTE, path: '', enabled: true })
    await add(active.root, 'notes/a.md')
    await add(active.root, 'other/b.md')
    await commit(active.root, ['notes/a.md', 'other/b.md'], 'initial files')
    const captured = await caller.files.unread({ remote: REMOTE })
    expect(new Set(captured.paths)).toEqual(new Set(['notes/a.md', 'other/b.md']))

    const folderReceipt = await caller.files.unread({ remote: REMOTE })
    await caller.files.markRead({ remote: REMOTE, path: 'notes', receipt: folderReceipt.receipt! })
    const afterFolderAck = await caller.files.unread({ remote: REMOTE })
    expect(afterFolderAck.paths).toEqual(['other/b.md'])

    await add(active.root, 'notes/a.md', 'changed\n')
    const freshSha = await commit(active.root, ['notes/a.md'], 'change acknowledged file')
    await expect(
      caller.files.markRead({
        remote: REMOTE,
        path: 'notes/a.md',
        receipt: folderReceipt.receipt!,
      }),
    ).resolves.toBeFalsy()
    expect((await caller.files.unread({ remote: REMOTE })).paths).toContain('notes/a.md')

    const fresh = await caller.files.unread({ remote: REMOTE })
    await caller.files.markRead({ remote: REMOTE, path: '', receipt: fresh.receipt! })
    expect((await caller.files.unread({ remote: REMOTE })).paths).toEqual([])
    expect(
      await createSeenRevisions(join(userData, 'subscription-seen.json')).get(REMOTE, 'notes/a.md'),
    ).toMatchObject({
      seen: freshSha,
    })

    await add(active.root, 'notes/a.md', 'after bulk acknowledgment\n')
    await commit(active.root, ['notes/a.md'], 'new unread change')
    const beforeResubscribe = await caller.files.unread({ remote: REMOTE })
    await caller.subscriptions.set({ remote: REMOTE, path: '', enabled: false })
    await caller.subscriptions.set({ remote: REMOTE, path: '', enabled: true })
    await expect(
      caller.files.markRead({ remote: REMOTE, path: '', receipt: beforeResubscribe.receipt! }),
    ).resolves.toBe(false)
    expect(
      await createSeenRevisions(join(userData, 'subscription-seen.json')).get(REMOTE, 'notes/a.md'),
    ).toMatchObject({ seen: freshSha })
  })

  it('rejects unread queries when subscription storage becomes unreadable', async () => {
    const { caller, userData } = await realRepo()
    await caller.subscriptions.set({ remote: REMOTE, path: '', enabled: true })
    const file = join(userData, 'subscriptions.json')
    await writeFile(file, '{invalid json')
    await expect(caller.files.unread({ remote: REMOTE })).rejects.toThrow()
  })

  it('reports rewritten history without fabricating a complete unread result', async () => {
    const { caller, active } = await realRepo()
    await caller.subscriptions.set({ remote: REMOTE, path: '', enabled: true })
    await exec('git', ['-C', active.root, 'checkout', '--orphan', 'rewritten'])
    await exec('git', ['-C', active.root, 'rm', '-rf', '.'])
    await add(active.root, 'replacement.md')
    await commit(active.root, ['replacement.md'], 'unrelated history')
    const result = await vi.waitUntil(
      async () => {
        try {
          return await caller.files.unread({ remote: REMOTE })
        } catch (error) {
          if (error instanceof TRPCError && error.code === 'PRECONDITION_FAILED') return false
          throw error
        }
      },
      { timeout: 20_000 },
    )
    expect(result).toMatchObject({
      paths: [],
      receipt: null,
      histories: [{ path: '', complete: false, history: 'history-unavailable' }],
    })
  })

  it('keeps content read actions usable when the same commit changes internal settings', async () => {
    const { caller, active, userData } = await realRepo()
    await caller.subscriptions.set({ remote: REMOTE, path: '', enabled: true })
    await add(active.root, 'notes/mixed.md')
    await add(active.root, '.holi/settings/unread-fixture.yaml', 'value: true\n')
    const capturedSha = await commit(
      active.root,
      ['notes/mixed.md', '.holi/settings/unread-fixture.yaml'],
      'content and internal settings',
    )
    const captured = await caller.files.unread({ remote: REMOTE })
    expect(captured.paths).toEqual(['notes/mixed.md'])
    expect(captured.receipt).toBeTruthy()
    await add(active.root, 'notes/mixed.md', 'a later arrival\n')
    await commit(active.root, ['notes/mixed.md'], 'later content')
    await expect(
      caller.files.markRead({ remote: REMOTE, path: '', receipt: captured.receipt! }),
    ).resolves.toBe(true)
    expect((await caller.files.unread({ remote: REMOTE })).paths).toEqual(['notes/mixed.md'])
    expect(
      await createSeenRevisions(join(userData, 'subscription-seen.json')).get(
        REMOTE,
        'notes/mixed.md',
      ),
    ).toMatchObject({ seen: capturedSha })
  })

  it('records an explicitly acknowledged revision as seen durably', async () => {
    const { caller, active, userData } = await realRepo()
    await caller.subscriptions.set({ remote: REMOTE, path: '', enabled: true })
    await add(active.root, 'notes/display.md')
    const sha = await commit(active.root, ['notes/display.md'], 'displayed')
    const captured = await caller.files.unread({ remote: REMOTE })
    expect(captured.paths).toContain('notes/display.md')
    expect(
      await caller.files.markRead({
        remote: REMOTE,
        path: 'notes/display.md',
        receipt: captured.receipt!,
      }),
    ).toBeTruthy()
    const durable = await caller.subscriptions.changes({ remote: REMOTE, path: '' })
    expect(durable.changes).toEqual([])
    expect(
      await createSeenRevisions(join(userData, 'subscription-seen.json')).get(
        REMOTE,
        'notes/display.md',
      ),
    ).toMatchObject({
      seen: sha,
    })
  })
})
