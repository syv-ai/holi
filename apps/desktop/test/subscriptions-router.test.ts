import { captureRendererDocument } from '../src/main/mdx-document-lifetime'
import { execFile } from 'node:child_process'
import type { execFileSync as ExecFileSync } from 'node:child_process'
import { mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { EventEmitter } from 'node:events'
import type { WebContents, WebFrameMain } from 'electron'
import { createHtmlPages } from '../src/main/html-page-lifetime'
import { describe, expect, it, vi } from 'vitest'

vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>()
  const execFileSync: typeof ExecFileSync = ((...args: Parameters<typeof actual.execFileSync>) => {
    const last = args.at(-1)
    if (
      args[0] === 'git' &&
      last &&
      typeof last === 'object' &&
      'timeout' in last &&
      typeof last.timeout === 'number' &&
      last.timeout < 1_000
    ) {
      return actual.execFileSync(...args.slice(0, -1), { ...last, timeout: 1_000 } as never)
    }
    return actual.execFileSync(...(args as never))
  }) as typeof ExecFileSync
  return { ...actual, execFileSync }
})
import { rig, REMOTE, TASKS } from './helpers/router-fixtures'
import { createRouter } from '../src/main/router'
import { createSubscriptionDisplayOwners } from '../src/main/vault/subscription-display-owners'
import { seedVault } from './helpers/seed'
import { createManagedCommitProvenance } from '../src/main/managed-commit-provenance'
import { createSeenRevisions } from '../src/main/vault/subscriptions'
import { subscriptionChanges } from '../src/main/vault/subscription-changes'
import { openRepo } from '../src/main/git'

const exec = promisify(execFile)

describe('subscriptions IPC', () => {
  async function realRepo(
    path = '',
    htmlPages?: ReturnType<typeof createHtmlPages>,
    owners?: ReturnType<typeof createSubscriptionDisplayOwners>,
  ) {
    const fixture = await rig({}, undefined, {
      seed: seedVault,
      htmlPages,
      htmlPageOwner: () => 7,
      initializeGit: false,
    })
    const { root, host, session } = fixture
    const caller =
      owners === undefined
        ? fixture.caller
        : createRouter({
            subscriptionDisplayOwners: owners,
            htmlPages,
            htmlPageOwner: () => 7,
            registry: fixture.registry,
            session,
            host,
            userData: fixture.userData,
            seed: seedVault,
            plugins: {
              reconcile: async () => {},
              invalidate: () => {},
              setDisplayed: () => {},
              syncBackground: async () => {},
              failures: () => ({}),
              scanClaimsFor: TASKS,
            },
            vaultRoot: join(fixture.base, 'Holi'),
            openExternal: async () => {},
            trashItem: fixture.trashItem,
            showItemInFolder: fixture.showItemInFolder,
          }).createCaller({})
    if (path !== '') await mkdir(join(root, path), { recursive: true })
    await exec('git', ['init', '-b', 'main', root])
    await exec('git', ['-C', root, 'config', '--local', 'commit.gpgsign', 'false'])
    await exec('git', ['-C', root, 'config', '--local', 'tag.gpgsign', 'false'])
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
    await writeFile(join(root, 'seed.md'), 'seed\n', 'utf8')
    await gitCommit(root, ['seed.md'], 'seed')
    const localRemote = join(fixture.base, 'query-origin.git')
    await exec('git', ['clone', '--bare', root, localRemote])
    await exec('git', ['-C', root, 'remote', 'set-url', '--push', 'origin', localRemote])
    expect((await exec('git', ['-C', root, 'remote', 'get-url', 'origin'])).stdout.trim()).toBe(
      'https://github.com/syv-ai/1brain.git',
    )
    expect(
      (await exec('git', ['-C', root, 'remote', 'get-url', '--push', 'origin'])).stdout.trim(),
    ).toBe(localRemote)
    await exec('git', ['-C', root, 'config', '--local', 'protocol.https.allow', 'never'])
    await caller.vaults.open({ remote: REMOTE })
    const active = host.active()!
    active.pause('subscription history fixture')
    await active.drainSync()
    active.repo.push = vi.fn(async () => ({ kind: 'nothing-to-push' as const }))
    active.repo.pull = vi.fn(async () => ({ kind: 'up-to-date' as const }))
    active.repo.fetch = vi.fn(async () => {})
    await caller.subscriptions.set({ remote: REMOTE, path, enabled: true })
    return { ...fixture, caller, active, session }
  }

  async function gitCommit(root: string, paths: string[], message: string, author?: string) {
    await exec('git', ['-C', root, 'add', '-f', '--', ...paths])
    await exec('git', [
      '-C',
      root,
      '-c',
      'core.hooksPath=/dev/null',
      '-c',
      'commit.gpgsign=false',
      ...(author
        ? ['-c', `user.name=${author}`, '-c', `user.email=${author}@example.invalid`]
        : []),
      'commit',
      '-m',
      message,
    ])
    return (await exec('git', ['-C', root, 'rev-parse', 'HEAD'])).stdout.trim()
  }

  async function addFile(root: string, path: string, text = `${path}\n`) {
    await mkdir(join(root, path, '..'), { recursive: true })
    await writeFile(join(root, path), text, 'utf8')
  }

  it('returns exact explicit-scope history with conservative ownership through IPC', async () => {
    const { caller, host } = await realRepo()
    const active = host.active()!
    const sha = 'a'.repeat(40)
    active.repo.revisionChanges = vi.fn(async () => ({
      complete: true,
      reason: 'ok' as const,
      changes: [{ sha, path: 'note.md' }],
    }))

    await expect(caller.subscriptions.changes({ remote: REMOTE, path: '' })).resolves.toMatchObject(
      {
        baseline: expect.any(String),
        complete: true,
        history: 'ok',
        changes: [{ sha, path: 'note.md', ownership: 'unknown', reviewed: false }],
      },
    )
    expect(active.repo.revisionChanges).toHaveBeenCalledOnce()
  })
  it('suppresses an exact commit recorded by the managed provenance recorder', async () => {
    const { caller, host, userData, session } = await realRepo()
    const active = host.active()!
    const baseline = await active.repo.head()
    const recorder = createManagedCommitProvenance({
      file: join(userData, 'managed-commit-provenance.json'),
      remote: REMOTE,
      identity: () => ({ accountId: 42, generation: 0 }),
      subscribed: async () => true,
      subscribedNow: () => true,
    })
    const managedTicket = await recorder.begin(active.root)
    await exec('git', ['-C', active.root, 'config', 'user.name', 'Test'])
    await exec('git', ['-C', active.root, 'config', 'user.email', 'test@example.invalid'])
    await writeFile(join(active.root, 'owned.md'), 'owned\n', 'utf8')
    await exec('git', ['-C', active.root, 'add', 'owned.md'])
    await exec('git', ['-C', active.root, 'commit', '-m', 'managed'])
    const sha = await active.repo.head()
    await recorder.record(managedTicket, active.root, sha)
    expect(await readFile(join(userData, 'managed-commit-provenance.json'), 'utf8')).toContain(sha)
    Object.defineProperty(session, 'viewer', { configurable: true, value: { accountId: 42 } })
    await expect(caller.subscriptions.changes({ remote: REMOTE, path: '' })).resolves.toMatchObject(
      {
        baseline,
        tip: await active.repo.head(),
        complete: true,
        history: 'ok',
        changes: [],
      },
    )
  })

  it('suppresses only a recorded commit, regardless of matching or changed authorship', async () => {
    const { caller, active, userData, session } = await realRepo()
    const recorder = createManagedCommitProvenance({
      file: join(userData, 'managed-commit-provenance.json'),
      remote: REMOTE,
      identity: () => ({ accountId: 42, generation: 0 }),
      subscribed: async () => true,
      subscribedNow: () => true,
    })
    await addFile(active.root, 'same.md', 'managed\n')
    const ticket = await recorder.begin(active.root)
    const ownSha = await gitCommit(active.root, ['same.md'], 'managed')
    await recorder.record(ticket, active.root, ownSha)
    await addFile(active.root, 'same.md', 'manual same author\n')
    const sameAuthorSha = await gitCommit(active.root, ['same.md'], 'manual same author')
    await addFile(active.root, 'same.md', 'manual other author\n')
    const otherAuthorSha = await gitCommit(active.root, ['same.md'], 'manual other author', 'Agent')
    Object.defineProperty(session, 'viewer', { configurable: true, value: { accountId: 42 } })

    const result = await caller.subscriptions.changes({ remote: REMOTE, path: '' })
    expect(result.changes.map(({ sha }) => sha)).toEqual([otherAuthorSha, sameAuthorSha])
    expect(result.changes).toEqual([
      { sha: otherAuthorSha, path: 'same.md', ownership: 'unknown', reviewed: false },
      { sha: sameAuthorSha, path: 'same.md', ownership: 'unknown', reviewed: false },
    ])
  })

  it('keeps ownership tied to repository lifetime and account, not auth generation', async () => {
    const { caller, active, userData, session } = await realRepo()
    const baseline = await active.repo.head()
    const recorder = createManagedCommitProvenance({
      file: join(userData, 'managed-commit-provenance.json'),
      remote: REMOTE,
      identity: () => ({ accountId: 42, generation: 2 }),
      subscribed: async () => true,
      subscribedNow: () => true,
    })
    const ticket = await recorder.begin(active.root)
    await addFile(active.root, 'owned.md')
    const sha = await gitCommit(active.root, ['owned.md'], 'managed')
    await recorder.record(ticket, active.root, sha)
    Object.defineProperty(session, 'viewer', { configurable: true, value: { accountId: 42 } })
    await expect(caller.subscriptions.changes({ remote: REMOTE, path: '' })).resolves.toMatchObject(
      {
        baseline,
        tip: await active.repo.head(),
        complete: true,
        history: 'ok',
        changes: [],
      },
    )
    Object.defineProperty(session, 'viewer', { configurable: true, value: { accountId: 43 } })
    await expect(caller.subscriptions.changes({ remote: REMOTE, path: '' })).resolves.toMatchObject(
      {
        changes: [{ sha, path: 'owned.md', ownership: 'unknown', reviewed: false }],
      },
    )
  })

  it('retains unknown branch commits but suppresses the exact recorded merge', async () => {
    const { caller, active, userData, session } = await realRepo()
    Object.defineProperty(session, 'viewer', { configurable: true, value: { accountId: 42 } })
    const recorder = createManagedCommitProvenance({
      file: join(userData, 'managed-commit-provenance.json'),
      remote: REMOTE,
      identity: () => ({ accountId: 42, generation: 0 }),
      subscribed: async () => true,
      subscribedNow: () => true,
    })
    const base = await active.repo.head()
    await exec('git', ['-C', active.root, 'checkout', '-b', 'side'])
    await addFile(active.root, 'branch.md')
    const branch = await gitCommit(active.root, ['branch.md'], 'branch')
    await exec('git', ['-C', active.root, 'checkout', 'main'])
    await addFile(active.root, 'main.md')
    const mainCommit = await gitCommit(active.root, ['main.md'], 'main')
    const ticket = await recorder.begin(active.root)
    await exec('git', [
      '-C',
      active.root,
      '-c',
      'core.hooksPath=/dev/null',
      'merge',
      '--no-ff',
      'side',
      '-m',
      'merge',
    ])
    const merge = await active.repo.head()
    await recorder.record(ticket, active.root, merge!)
    const result = await caller.subscriptions.changes({ remote: REMOTE, path: '' })
    expect(result).toMatchObject({ baseline: base, complete: true, history: 'ok' })
    expect(result.changes.map(({ sha }) => sha)).toHaveLength(2)
    expect(result.changes.map(({ sha }) => sha)).toEqual(
      expect.arrayContaining([mainCommit, branch]),
    )
    expect(result.changes.map(({ sha }) => sha)).not.toContain(merge)
  })

  it('reports null and missing baselines as explicitly incomplete', async () => {
    const { caller, active, userData } = await realRepo()
    const scopeFile = join(userData, 'subscriptions.json')
    const saved = JSON.parse(await readFile(scopeFile, 'utf8'))
    saved.remotes[REMOTE][0].baseline = null
    await writeFile(scopeFile, JSON.stringify(saved), 'utf8')
    await expect(caller.subscriptions.changes({ remote: REMOTE, path: '' })).resolves.toMatchObject(
      {
        baseline: null,
        tip: null,
        complete: false,
        history: 'pending-baseline',
        changes: [],
      },
    )
    saved.remotes[REMOTE][0].baseline = '0'.repeat(40)
    await writeFile(scopeFile, JSON.stringify(saved), 'utf8')
    const missing = await caller.subscriptions.changes({ remote: REMOTE, path: '' })
    expect(missing).toMatchObject({ complete: false, history: 'history-unavailable', changes: [] })
    expect(missing.tip).toBe(await active.repo.head())
    saved.remotes[REMOTE][0].baseline = await active.repo.head()
    await writeFile(scopeFile, JSON.stringify(saved), 'utf8')
    await exec('git', ['-C', active.root, 'checkout', '--orphan', 'rewritten'])
    await exec('git', ['-C', active.root, 'rm', '-rf', '.'])
    await addFile(active.root, 'rewritten.md')
    await gitCommit(active.root, ['rewritten.md'], 'rewritten root')
    await expect(caller.subscriptions.changes({ remote: REMOTE, path: '' })).resolves.toMatchObject(
      {
        complete: false,
        history: 'history-unavailable',
        changes: [],
      },
    )
  })

  it('rejects a query whose subscription is removed during real traversal', async () => {
    const { caller, active } = await realRepo()
    await addFile(active.root, 'race.md')
    await gitCommit(active.root, ['race.md'], 'race')
    let release!: () => void
    let entered!: () => void
    const gate = new Promise<void>((resolve) => (release = resolve))
    const started = new Promise<void>((resolve) => (entered = resolve))
    const original = active.repo.revisionChanges.bind(active.repo)
    active.repo.revisionChanges = vi.fn(async (...args) => {
      entered()
      await gate
      return original(...args)
    })
    try {
      const query = caller.subscriptions.changes({ remote: REMOTE, path: '' })
      await started
      await caller.subscriptions.set({ remote: REMOTE, path: '', enabled: false })
      release()
      await expect(query).resolves.toMatchObject({
        complete: false,
        history: 'unavailable',
        changes: [],
      })
      expect(active.repo.revisionChanges).toHaveBeenCalledOnce()
    } finally {
      release()
    }
  })

  it.each([
    [
      'the signed-in account changes',
      async ({ session }: Awaited<ReturnType<typeof realRepo>>) => {
        Object.defineProperty(session, 'viewer', {
          configurable: true,
          value: { accountId: 42 },
        })
      },
    ],
    [
      'the auth generation changes for the same account',
      async ({ session }: Awaited<ReturnType<typeof realRepo>>) => {
        const generation = session.generation
        vi.spyOn(session, 'generation', 'get').mockReturnValue(generation + 1)
      },
    ],
    [
      'the active runtime changes',
      async ({ host }: Awaited<ReturnType<typeof realRepo>>) => {
        vi.spyOn(host, 'active').mockReturnValue(null)
      },
    ],
    [
      'the origin remote changes',
      async ({ active }: Awaited<ReturnType<typeof realRepo>>) => {
        await exec('git', [
          '-C',
          active.root,
          'remote',
          'set-url',
          'origin',
          'https://github.com/other/repo.git',
        ])
      },
    ],
    [
      'the repository lifetime marker changes',
      async ({ active }: Awaited<ReturnType<typeof realRepo>>) => {
        const marker = join(active.root, '.git', 'holi-managed-provenance-id')
        await writeFile(marker, 'replacement-lifetime\n', 'utf8')
      },
    ],
    [
      'the saved baseline changes',
      async ({ userData }: Awaited<ReturnType<typeof realRepo>>) => {
        const file = join(userData, 'subscriptions.json')
        const saved = JSON.parse(await readFile(file, 'utf8'))
        saved.remotes[REMOTE][0].baseline = 'f'.repeat(40)
        await writeFile(file, JSON.stringify(saved), 'utf8')
      },
    ],
  ])('rejects real history when %s during traversal', async (_context, invalidate) => {
    const fixture = await realRepo()
    const { caller, active } = fixture
    await writeFile(
      join(active.root, '.git', 'holi-managed-provenance-id'),
      'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa\n',
      'utf8',
    )
    await addFile(active.root, 'context-race.md')
    await gitCommit(active.root, ['context-race.md'], 'context race')
    const original = active.repo.revisionChanges.bind(active.repo)
    let release!: () => void
    let entered!: () => void
    const gate = new Promise<void>((resolve) => (release = resolve))
    const started = new Promise<void>((resolve) => (entered = resolve))
    active.repo.revisionChanges = vi.fn(async (...args) => {
      entered()
      await gate
      return original(...args)
    })

    try {
      const query = caller.subscriptions.changes({ remote: REMOTE, path: '' })
      await started
      await invalidate(fixture)
      release()
      await expect(query).resolves.toMatchObject({
        complete: false,
        history: 'unavailable',
        changes: [],
      })
      expect(active.repo.revisionChanges).toHaveBeenCalledOnce()
    } finally {
      release()
    }
  })

  it('does not let provenance from another root suppress the same commit OID', async () => {
    const first = await realRepo()
    const second = await realRepo()
    const lifetime = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc\n'
    for (const active of [first.active, second.active])
      await writeFile(join(active.root, '.git', 'holi-managed-provenance-id'), lifetime, 'utf8')
    await addFile(first.active.root, 'shared.md')
    const sha = await gitCommit(first.active.root, ['shared.md'], 'shared history')
    const baseline = await exec('git', ['-C', first.active.root, 'rev-parse', `${sha}^`])
    await exec('git', ['-C', second.active.root, 'fetch', first.active.root, sha])
    await exec('git', ['-C', second.active.root, 'checkout', '--detach', sha])
    const secondScope = join(second.userData, 'subscriptions.json')
    const saved = JSON.parse(await readFile(secondScope, 'utf8'))
    saved.remotes[REMOTE][0].baseline = baseline.stdout.trim()
    await writeFile(secondScope, JSON.stringify(saved), 'utf8')

    const recorder = createManagedCommitProvenance({
      file: join(first.userData, 'managed-commit-provenance.json'),
      remote: REMOTE,
      identity: () => ({ accountId: 42, generation: 0 }),
      subscribed: async () => true,
      subscribedNow: () => true,
    })
    const ticket = await recorder.begin(first.active.root)
    await recorder.record(ticket, first.active.root, sha)
    await writeFile(
      join(second.userData, 'managed-commit-provenance.json'),
      await readFile(join(first.userData, 'managed-commit-provenance.json'), 'utf8'),
      'utf8',
    )
    for (const session of [first.session, second.session])
      Object.defineProperty(session, 'viewer', { configurable: true, value: { accountId: 42 } })

    await expect(
      second.caller.subscriptions.changes({ remote: REMOTE, path: '' }),
    ).resolves.toMatchObject({
      complete: true,
      changes: [{ sha, path: 'shared.md', ownership: 'unknown', reviewed: false }],
    })
  })

  it('keeps the captured HEAD when HEAD advances during real traversal', async () => {
    const { caller, active } = await realRepo()
    await addFile(active.root, 'captured-tip.md')
    const capturedTip = await gitCommit(active.root, ['captured-tip.md'], 'captured tip')
    const original = active.repo.revisionChanges.bind(active.repo)
    let release!: () => void
    let entered!: () => void
    const gate = new Promise<void>((resolve) => (release = resolve))
    const started = new Promise<void>((resolve) => (entered = resolve))
    active.repo.revisionChanges = vi.fn(async (...args) => {
      entered()
      await gate
      return original(...args)
    })

    try {
      const query = caller.subscriptions.changes({ remote: REMOTE, path: '' })
      await started
      await addFile(active.root, 'later.md')
      await gitCommit(active.root, ['later.md'], 'later tip')
      release()
      await expect(query).resolves.toMatchObject({
        tip: capturedTip,
        complete: true,
        history: 'ok',
      })
      expect(active.repo.revisionChanges).toHaveBeenCalledOnce()
    } finally {
      release()
    }
  })

  it('reports a true unborn HEAD as a pending baseline', async () => {
    const { caller, active } = await realRepo()
    await exec('git', ['-C', active.root, 'update-ref', '-d', 'refs/heads/main'])
    await expect(caller.subscriptions.changes({ remote: REMOTE, path: '' })).resolves.toMatchObject(
      {
        baseline: expect.any(String),
        tip: null,
        complete: false,
        history: 'pending-baseline',
        changes: [],
      },
    )
  })

  it('returns a pending baseline when the subscription has none', async () => {
    const { caller, userData } = await realRepo()
    const scopeFile = join(userData, 'subscriptions.json')
    const saved = JSON.parse(await readFile(scopeFile, 'utf8'))
    saved.remotes[REMOTE][0].baseline = null
    await writeFile(scopeFile, JSON.stringify(saved), 'utf8')
    await expect(caller.subscriptions.changes({ remote: REMOTE, path: '' })).resolves.toMatchObject(
      {
        baseline: null,
        tip: null,
        complete: false,
        history: 'pending-baseline',
        changes: [],
      },
    )
  })

  it('keeps overlapping scopes on their independently captured baselines', async () => {
    const { caller, active } = await realRepo('folder')
    await addFile(active.root, 'folder/first.md')
    const first = await gitCommit(active.root, ['folder/first.md'], 'first')
    await caller.subscriptions.set({ remote: REMOTE, path: 'folder/first.md', enabled: true })
    const later = await active.repo.head()
    await addFile(active.root, 'folder/second.md')
    const second = await gitCommit(active.root, ['folder/second.md'], 'second')
    const folder = await caller.subscriptions.changes({ remote: REMOTE, path: 'folder' })
    const file = await caller.subscriptions.changes({ remote: REMOTE, path: 'folder/first.md' })
    expect(folder.baseline).not.toBe(later)
    expect(folder.changes.map(({ sha }) => sha)).toContain(second)
    expect(file.baseline).toBe(later)
    expect(file.changes).toEqual([])
    expect(first).not.toBe(second)
  })

  it('includes deleted, renamed and literal wildcard-character paths', async () => {
    const { caller, active } = await realRepo()
    await addFile(active.root, 'gone.md')
    await addFile(active.root, 'old.md')
    await addFile(active.root, 'literal[?].md')
    await gitCommit(active.root, ['gone.md', 'old.md', 'literal[?].md'], 'add paths')
    await caller.subscriptions.set({ remote: REMOTE, path: 'literal[?].md', enabled: true })
    await exec('git', ['-C', active.root, 'rm', 'gone.md', 'old.md'])
    await addFile(active.root, 'new.md')
    const changed = await gitCommit(active.root, ['new.md'], 'rename and delete')
    await exec('git', ['-C', active.root, 'mv', 'new.md', 'old.md'])
    await addFile(active.root, 'literal[?].md', 'changed\n')
    const renamed = await gitCommit(active.root, ['old.md', 'literal[?].md'], 'rename and literal')
    const result = await caller.subscriptions.changes({ remote: REMOTE, path: '' })
    expect(result).toMatchObject({ complete: true, history: 'ok' })
    expect(result.changes.map(({ sha, path }) => [sha, path])).toContainEqual([changed, 'gone.md'])
    expect(result.changes.map(({ sha, path }) => [sha, path])).toContainEqual([renamed, 'old.md'])
    expect(result.changes.map(({ sha, path }) => [sha, path])).toContainEqual([
      renamed,
      'literal[?].md',
    ])
    const literal = await caller.subscriptions.changes({ remote: REMOTE, path: 'literal[?].md' })
    expect(literal.changes).toEqual([
      { sha: renamed, path: 'literal[?].md', ownership: 'unknown', reviewed: false },
    ])
  })

  it('fences secret, local, ignored and current symlink history paths', async () => {
    const { caller, active, base } = await realRepo()
    await exec('git', ['-C', active.root, 'config', 'core.excludesFile', '/dev/null'])
    await writeFile(join(active.root, '.gitignore'), 'node_modules/\n', 'utf8')
    const outside = join(base, 'outside')
    await mkdir(outside)
    await symlink(outside, join(active.root, 'outside-link'))
    await mkdir(join(active.root, 'swapped'), { recursive: true })
    for (const path of [
      'safe.md',
      'USER.local.md',
      '.env.token',
      'node_modules/ignored.md',
      '.DS_Store',
      'Thumbs.db',
      '.holi-tmp-note.md',
      'swapped/historical.md',
    ])
      await addFile(active.root, path)
    await gitCommit(
      active.root,
      [
        '.gitignore',
        'safe.md',
        'USER.local.md',
        '.env.token',
        'node_modules/ignored.md',
        '.DS_Store',
        'Thumbs.db',
        '.holi-tmp-note.md',
        'swapped/historical.md',
      ],
      'fenced',
    )
    await exec('git', ['-C', active.root, 'add', '-f', 'outside-link'])
    await exec('git', [
      '-C',
      active.root,
      '-c',
      'core.hooksPath=/dev/null',
      'commit',
      '-m',
      'symlink',
    ])
    await rm(join(active.root, 'swapped'), { recursive: true })
    await symlink(outside, join(active.root, 'swapped'))
    const result = await caller.subscriptions.changes({ remote: REMOTE, path: '' })
    expect(result.changes.map(({ path }) => path)).toContain('safe.md')
    for (const path of [
      'USER.local.md',
      '.env.token',
      'node_modules/ignored.md',
      '.DS_Store',
      'Thumbs.db',
      '.holi-tmp-note.md',
      'swapped/historical.md',
      'outside-link',
    ])
      expect(result.changes.map(({ path }) => path)).not.toContain(path)
  })

  it('does not create provenance or mutate subscription state when records are absent', async () => {
    const { caller, active, userData, session } = await realRepo()
    Object.defineProperty(session, 'viewer', { configurable: true, value: { accountId: 42 } })
    await addFile(active.root, 'unknown.md')
    const sha = await gitCommit(active.root, ['unknown.md'], 'manual')
    const scopeFile = join(userData, 'subscriptions.json')
    const before = await readFile(scopeFile, 'utf8')
    const lifetime = join(active.root, '.git', 'holi-managed-provenance-id')
    const provenance = join(userData, 'managed-commit-provenance.json')
    expect(await readFile(lifetime, 'utf8').catch(() => null)).toBeNull()
    expect(await readFile(provenance, 'utf8').catch(() => null)).toBeNull()
    await expect(caller.subscriptions.changes({ remote: REMOTE, path: '' })).resolves.toMatchObject(
      {
        complete: true,
        history: 'ok',
        changes: [{ sha, ownership: 'unknown', reviewed: false }],
      },
    )
    expect(await readFile(scopeFile, 'utf8')).toBe(before)
    expect(await readFile(lifetime, 'utf8').catch(() => null)).toBeNull()
    expect(await readFile(provenance, 'utf8').catch(() => null)).toBeNull()
  })

  it('reads a corrupt provenance record as unknown for a valid lifetime and account', async () => {
    const { caller, active, userData, session } = await realRepo()
    Object.defineProperty(session, 'viewer', { configurable: true, value: { accountId: 42 } })
    const lifetime = join(active.root, '.git', 'holi-managed-provenance-id')
    const validLifetime = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd\n'
    await writeFile(lifetime, validLifetime, 'utf8')
    await addFile(active.root, 'unknown.md')
    const sha = await gitCommit(active.root, ['unknown.md'], 'manual')
    await mkdir(userData, { recursive: true })
    await writeFile(join(userData, 'managed-commit-provenance.json'), '{broken', 'utf8')
    await expect(caller.subscriptions.changes({ remote: REMOTE, path: '' })).resolves.toMatchObject(
      {
        complete: true,
        history: 'ok',
        changes: [{ sha, ownership: 'unknown', reviewed: false }],
      },
    )
  })

  it('treats a malformed lifetime marker as unavailable ownership without repairing it', async () => {
    const { caller, active, session } = await realRepo()
    Object.defineProperty(session, 'viewer', { configurable: true, value: { accountId: 42 } })
    await addFile(active.root, 'manual.md')
    const sha = await gitCommit(active.root, ['manual.md'], 'manual')
    const marker = join(active.root, '.git', 'holi-managed-provenance-id')
    await writeFile(marker, 'not-a-uuid\n', 'utf8')

    await expect(caller.subscriptions.changes({ remote: REMOTE, path: '' })).resolves.toMatchObject(
      {
        complete: true,
        changes: [{ sha, path: 'manual.md', ownership: 'unknown', reviewed: false }],
      },
    )
    expect(await readFile(marker, 'utf8')).toBe('not-a-uuid\n')
  })

  it('accepts a case-preserved canonical GitHub origin through the registered caller', async () => {
    const { caller, active } = await realRepo()
    await addFile(active.root, 'case.md')
    const sha = await gitCommit(active.root, ['case.md'], 'case')
    await exec('git', [
      '-C',
      active.root,
      'remote',
      'set-url',
      'origin',
      'https://github.com/Syv-AI/1Brain.git',
    ])

    await expect(caller.subscriptions.changes({ remote: REMOTE, path: '' })).resolves.toMatchObject(
      {
        complete: true,
        history: 'ok',
        changes: expect.arrayContaining([expect.objectContaining({ sha, path: 'case.md' })]),
      },
    )
  })

  it('captures the active repository and userData before awaiting HEAD', async () => {
    const { caller, host, registry, base, userData, root } = await rig({}, undefined, {
      initializeGit: false,
    })
    await exec('git', ['init', '-b', 'main', root])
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
    await exec('git', ['-C', root, 'add', '-A'])
    await exec('git', [
      '-C',
      root,
      '-c',
      'core.hooksPath=/dev/null',
      '-c',
      'commit.gpgsign=false',
      'commit',
      '-m',
      'seed',
    ])
    const localRemote = join(base, 'capture-origin.git')
    await exec('git', ['clone', '--bare', root, localRemote])
    await exec('git', ['-C', root, 'remote', 'set-url', '--push', 'origin', localRemote])
    await exec('git', ['-C', root, 'config', '--local', 'protocol.https.allow', 'never'])
    await caller.vaults.open({ remote: REMOTE })
    const activeA = host.active()!
    activeA.repo.push = vi.fn(async () => ({ kind: 'nothing-to-push' as const }))
    activeA.repo.pull = vi.fn(async () => ({ kind: 'up-to-date' as const }))
    activeA.repo.fetch = vi.fn(async () => {})
    let release!: (sha: string) => void
    const delayed = new Promise<string>((resolve) => (release = resolve))
    const capturedHead = vi.fn(() => delayed)
    activeA.repo.head = capturedHead

    const setting = caller.subscriptions.set({ remote: REMOTE, path: '', enabled: true })
    await vi.waitFor(() => expect(capturedHead).toHaveBeenCalledOnce())

    const betaRoot = join(base, 'beta-subscriptions')
    await mkdir(betaRoot, { recursive: true })
    await seedVault(betaRoot)
    await exec('git', ['init', '-b', 'main', betaRoot])
    await exec('git', ['-C', betaRoot, 'config', 'user.name', 'Test'])
    await exec('git', ['-C', betaRoot, 'config', 'user.email', 'test@example.invalid'])
    await exec('git', [
      '-C',
      betaRoot,
      'remote',
      'add',
      'origin',
      'https://github.com/syv-ai/beta-subscriptions.git',
    ])
    await exec('git', ['-C', betaRoot, 'add', '-A'])
    await exec('git', [
      '-C',
      betaRoot,
      '-c',
      'core.hooksPath=/dev/null',
      '-c',
      'commit.gpgsign=false',
      'commit',
      '-m',
      'seed',
    ])
    const betaRemote = join(base, 'beta-origin.git')
    await exec('git', ['clone', '--bare', betaRoot, betaRemote])
    await exec('git', ['-C', betaRoot, 'remote', 'set-url', '--push', 'origin', betaRemote])
    await exec('git', ['-C', betaRoot, 'config', '--local', 'protocol.https.allow', 'never'])
    await registry.add({
      remote: 'syv-ai/beta-subscriptions',
      path: betaRoot,
      name: 'beta-subscriptions',
      lastOpenedAt: '2026-07-01T00:00:00Z',
    })
    await caller.vaults.open({ remote: 'syv-ai/beta-subscriptions' })
    const activeB = host.active()!
    activeB.repo.push = vi.fn(async () => ({ kind: 'nothing-to-push' as const }))
    activeB.repo.pull = vi.fn(async () => ({ kind: 'up-to-date' as const }))
    activeB.repo.fetch = vi.fn(async () => {})
    release('a'.repeat(40))
    await setting

    const persisted = JSON.parse(await readFile(join(userData, 'subscriptions.json'), 'utf8')) as {
      remotes: Record<string, { path: string; baseline: string | null }[]>
    }
    expect(persisted.remotes[REMOTE]).toEqual([{ path: '', baseline: 'a'.repeat(40) }])
    expect(persisted.remotes).not.toHaveProperty('syv-ai/beta-subscriptions')
    expect(host.active()?.remote).toBe('syv-ai/beta-subscriptions')
  })

  it(
    'keeps later HTML changes unread after acknowledging native-displayed bytes and reload',
    { retry: 2 },
    async () => {
      let frame: WebFrameMain | null = null
      const pages = createHtmlPages({ frameFromId: () => frame })
      const contents = new EventEmitter()
      pages.track(contents as unknown as WebContents, 7)
      const { caller, active, session, userData } = await realRepo('', pages)
      Object.defineProperty(session, 'viewer', { configurable: true, value: { accountId: 42 } })
      const path = 'page.html'
      const sourceA = '<h1>revision A</h1>'
      await addFile(active.root, path, sourceA)
      const revisionA = await gitCommit(active.root, [path], 'revision A')
      const publication = await caller.htmlPages.acquire({ remote: REMOTE, path })
      pages.served(
        {
          request: { url: publication.url },
          nonce: publication.nonce,
          bytes: Buffer.from(sourceA),
        },
        7,
        99,
      )
      frame = {
        url: publication.url,
        frameTreeNodeId: 99,
        detached: false,
      } as unknown as WebFrameMain
      contents.emit('did-frame-finish-load', {}, false, 1, 12)
      const display = await caller.subscriptions.fingerprintForDisplay({
        remote: REMOTE,
        path,
        publication: publication.nonce,
      })
      expect(display.receipt).toEqual(expect.any(String))
      await addFile(active.root, path, '<h1>revision B</h1>')
      const revisionB = await gitCommit(active.root, [path], 'revision B')
      const newer = await caller.subscriptions.fingerprintForDisplay({
        remote: REMOTE,
        path,
        publication: publication.nonce,
      })
      expect(newer.receipt).toBeNull()
      await caller.subscriptions.acknowledgeDisplay({
        remote: REMOTE,
        path,
        receipt: display.receipt!,
      })
      const reopened = await createSeenRevisions(join(userData, 'subscription-seen.json')).get(
        REMOTE,
        path,
      )
      expect(reopened?.seen).toBe(revisionA)
      const changes = await caller.subscriptions.changes({ remote: REMOTE, path: '' })
      expect(changes.changes.some((change) => change.sha === revisionB && !change.reviewed)).toBe(
        true,
      )
    },
  )

  it('expires an HTML receipt if its native document navigates before acknowledgement', async () => {
    let frame: WebFrameMain | null = null
    const pages = createHtmlPages({ frameFromId: () => frame })
    const contents = new EventEmitter()
    pages.track(contents as unknown as WebContents, 7)
    const { caller, active, session } = await realRepo('', pages)
    Object.defineProperty(session, 'viewer', { configurable: true, value: { accountId: 42 } })
    const path = 'page.html'
    const source = '<h1>displayed</h1>'
    await addFile(active.root, path, source)
    await gitCommit(active.root, [path], 'displayed')
    const publication = await caller.htmlPages.acquire({ remote: REMOTE, path })
    pages.served(
      { request: { url: publication.url }, nonce: publication.nonce, bytes: Buffer.from(source) },
      7,
      99,
    )
    frame = {
      url: publication.url,
      frameTreeNodeId: 99,
      detached: false,
    } as unknown as WebFrameMain
    contents.emit('did-frame-finish-load', {}, false, 1, 12)
    const display = await caller.subscriptions.fingerprintForDisplay({
      remote: REMOTE,
      path,
      publication: publication.nonce,
    })
    expect(display.receipt).toEqual(expect.any(String))
    contents.emit('did-start-navigation', { isMainFrame: false, isSameDocument: false, frame })
    await expect(
      caller.subscriptions.acknowledgeDisplay({ remote: REMOTE, path, receipt: display.receipt! }),
    ).rejects.toThrow('invalid or expired')
  })

  it('acknowledges only a receipt returned by the active display query', async () => {
    const { caller, host, session } = await realRepo('notes')
    Object.defineProperty(session, 'viewer', { configurable: true, value: { accountId: 42 } })
    const active = host.active()!
    await mkdir(join(active.root, 'notes'), { recursive: true })
    await addFile(active.root, 'notes/display.md', 'displayed text\n')
    const revision = await gitCommit(active.root, ['notes/display.md'], 'display')
    await caller.subscriptions.set({ remote: REMOTE, path: 'notes', enabled: true })
    const display = await caller.subscriptions.readForDisplay({
      remote: REMOTE,
      path: 'notes/display.md',
    })
    expect(display).toMatchObject({
      text: 'displayed text\n',
      receipt: expect.any(String),
      revision,
      priorSeen: null,
    })
    await expect(
      caller.subscriptions.acknowledgeDisplay({
        remote: REMOTE,
        path: 'notes/display.md',
        receipt: display.receipt!,
      }),
    ).resolves.toMatchObject({ seen: revision, previous: null })
    await expect(
      caller.subscriptions.acknowledgeDisplay({
        remote: REMOTE,
        path: 'notes/display.md',
        receipt: display.receipt!,
      }),
    ).rejects.toThrow()
  })

  it('refuses supplied invalid display owners instead of issuing ordinary proof', async () => {
    const owners = createSubscriptionDisplayOwners()
    const { caller, active, session } = await realRepo('assets', undefined, owners)
    Object.defineProperty(session, 'viewer', { configurable: true, value: { accountId: 42 } })
    const path = 'assets/display.bin'
    await writeFile(join(active.root, path), Buffer.from([0xff, 0x00]))
    await gitCommit(active.root, [path], 'binary')
    const context = { remote: REMOTE, root: active.root, path }
    const wrongOwners = [
      'invented',
      ...[
        { remote: 'other/vault' },
        { root: join(active.root, 'replacement') },
        { path: 'assets/other.bin' },
        { valid: () => false },
        {
          valid: () => {
            throw new Error('retired')
          },
        },
      ].map((change) => owners.issue({ ...context, valid: () => true, ...change }).token),
    ]
    for (const ownerToken of wrongOwners)
      await expect(
        caller.subscriptions.fingerprintForDisplay({ remote: REMOTE, path, ownerToken }),
      ).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' })
    await expect(
      caller.subscriptions.fingerprintForDisplay({ remote: REMOTE, path }),
    ).resolves.toMatchObject({ receipt: expect.any(String) })
  })

  it.each([
    'after capture',
    'during persistence',
    'navigation during persistence',
    'crash during persistence',
    'destruction during persistence',
  ] as const)('does not publish a seen revision when the owner retires %s', async (when) => {
    const owners = createSubscriptionDisplayOwners()
    const { caller, active, session, userData } = await realRepo('assets', undefined, owners)
    Object.defineProperty(session, 'viewer', { configurable: true, value: { accountId: 42 } })
    const path = 'assets/display.bin'
    await writeFile(join(active.root, path), Buffer.from([0xff, 0x00]))
    const first = await gitCommit(active.root, [path], 'binary')
    const ordinary = await caller.subscriptions.fingerprintForDisplay({ remote: REMOTE, path })
    await caller.subscriptions.acknowledgeDisplay({
      remote: REMOTE,
      path,
      receipt: ordinary.receipt!,
    })
    const file = join(userData, 'subscription-seen.json')
    const before = await readFile(file, 'utf8')
    await writeFile(join(active.root, path), Buffer.from([0xfe, 0x00]))
    await gitCommit(active.root, [path], 'changed binary')
    const contents = new EventEmitter()
    const owner = owners.issue({
      remote: REMOTE,
      root: active.root,
      path,
      valid: captureRendererDocument(contents as unknown as WebContents),
    })
    const retire = () => {
      if (when === 'navigation during persistence') {
        contents.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false })
        contents.emit('did-navigate', {}, 'file:///holi/index.html', -1, '')
      } else if (when === 'crash during persistence')
        contents.emit('render-process-gone', {}, { reason: 'crashed' })
      else if (when === 'destruction during persistence') contents.emit('destroyed')
      else owner.dispose()
    }
    const display = await caller.subscriptions.fingerprintForDisplay({
      remote: REMOTE,
      path,
      ownerToken: owner.token,
    })
    expect(display.receipt).toBeTruthy()
    if (when === 'after capture') retire()
    else {
      const ancestry = active.repo.isAncestor.bind(active.repo)
      active.repo.isAncestor = async (ancestor, descendant) => {
        const result = await ancestry(ancestor, descendant)
        if (ancestor === display.revision) retire()
        return result
      }
    }
    await expect(
      caller.subscriptions.acknowledgeDisplay({
        remote: REMOTE,
        path,
        receipt: display.receipt!,
      }),
    ).rejects.toThrow()
    expect(await readFile(file, 'utf8')).toBe(before)
    expect(await createSeenRevisions(file).get(REMOTE, path)).toMatchObject({ seen: first })
  })

  it('persists the captured older commit for a live owned receipt and consumes it once', async () => {
    const owners = createSubscriptionDisplayOwners()
    const { caller, active, session, userData } = await realRepo('assets', undefined, owners)
    Object.defineProperty(session, 'viewer', { configurable: true, value: { accountId: 42 } })
    const path = 'assets/display.bin'
    await writeFile(join(active.root, path), Buffer.from([0xff, 0x00]))
    const first = await gitCommit(active.root, [path], 'first binary')
    const owner = owners.issue({ remote: REMOTE, root: active.root, path, valid: () => true })
    const display = await caller.subscriptions.fingerprintForDisplay({
      remote: REMOTE,
      path,
      ownerToken: owner.token,
    })
    await writeFile(join(active.root, path), Buffer.from([0xfe, 0x00]))
    const later = await gitCommit(active.root, [path], 'later binary')
    await expect(
      caller.subscriptions.acknowledgeDisplay({ remote: REMOTE, path, receipt: display.receipt! }),
    ).resolves.toMatchObject({ seen: first })
    expect(
      await createSeenRevisions(join(userData, 'subscription-seen.json')).get(REMOTE, path),
    ).toMatchObject({ seen: first })
    expect(
      (await caller.subscriptions.changes({ remote: REMOTE, path: 'assets' })).changes,
    ).toContainEqual(expect.objectContaining({ sha: later, path, reviewed: false }))
    await expect(
      caller.subscriptions.acknowledgeDisplay({ remote: REMOTE, path, receipt: display.receipt! }),
    ).rejects.toThrow()
    owner.dispose()
  })

  it('acknowledges captured binary bytes while leaving a later commit unread', async () => {
    const { caller, host, session } = await realRepo('assets')
    Object.defineProperty(session, 'viewer', { configurable: true, value: { accountId: 42 } })
    const active = host.active()!
    const path = 'assets/display.bin'
    await writeFile(join(active.root, path), Buffer.from([0xff, 0x00, 0x80]))
    const first = await gitCommit(active.root, [path], 'first binary')
    const display = await caller.subscriptions.fingerprintForDisplay({ remote: REMOTE, path })
    expect(display).toEqual({
      fingerprint: expect.stringMatching(/^[0-9a-f]{64}$/),
      receipt: expect.any(String),
      revision: first,
    })
    await writeFile(join(active.root, path), Buffer.from([0xfe, 0x00, 0x80]))
    const later = await gitCommit(active.root, [path], 'later binary')
    await expect(
      caller.subscriptions.acknowledgeDisplay({ remote: REMOTE, path, receipt: display.receipt! }),
    ).resolves.toMatchObject({ seen: first })
    const changes = await caller.subscriptions.changes({ remote: REMOTE, path: 'assets' })
    expect(changes.changes).toContainEqual(
      expect.objectContaining({ sha: later, path, reviewed: false }),
    )
    await expect(
      caller.subscriptions.acknowledgeDisplay({ remote: REMOTE, path, receipt: display.receipt! }),
    ).rejects.toThrow()
  })

  it('acknowledges only committed displays and never regresses an already-seen revision', async () => {
    const { caller, host, session, userData } = await realRepo('notes')
    Object.defineProperty(session, 'viewer', { configurable: true, value: { accountId: 42 } })
    const active = host.active()!
    await addFile(active.root, 'notes/display.md', 'revision A\n')
    const revisionA = await gitCommit(active.root, ['notes/display.md'], 'revision A')
    await caller.subscriptions.set({ remote: REMOTE, path: 'notes', enabled: true })
    const displayA = await caller.subscriptions.readForDisplay({
      remote: REMOTE,
      path: 'notes/display.md',
    })
    expect(displayA.text).toBe('revision A\n')
    expect(displayA.receipt).toBeTruthy()
    const delayedA = await caller.subscriptions.readForDisplay({
      remote: REMOTE,
      path: 'notes/display.md',
    })
    expect(
      await readFile(join(userData, 'subscription-seen.json'), 'utf8').catch(() => null),
    ).toBeNull()

    await addFile(active.root, 'notes/display.md', 'revision B\n')
    const revisionB = await gitCommit(active.root, ['notes/display.md'], 'revision B')
    await expect(
      caller.subscriptions.acknowledgeDisplay({
        remote: REMOTE,
        path: 'notes/display.md',
        receipt: displayA.receipt!,
      }),
    ).resolves.toMatchObject({ seen: revisionA, previous: null })
    const displayB = await caller.subscriptions.readForDisplay({
      remote: REMOTE,
      path: 'notes/display.md',
    })
    expect(displayB).toMatchObject({ revision: revisionB, priorSeen: revisionA })
    await expect(
      caller.subscriptions.acknowledgeDisplay({
        remote: REMOTE,
        path: 'notes/display.md',
        receipt: displayB.receipt!,
      }),
    ).resolves.toMatchObject({ seen: revisionB, previous: revisionA })
    await expect(
      caller.subscriptions.acknowledgeDisplay({
        remote: REMOTE,
        path: 'notes/display.md',
        receipt: delayedA.receipt!,
      }),
    ).resolves.toMatchObject({ seen: revisionB, previous: revisionA })
  })

  it('queries only later arrivals after acknowledging a captured display, including after reload', async () => {
    const { caller, active, session, userData } = await realRepo('notes')
    Object.defineProperty(session, 'viewer', { configurable: true, value: { accountId: 42 } })
    await addFile(active.root, 'notes/display.md', 'revision A\n')
    const revisionA = await gitCommit(active.root, ['notes/display.md'], 'revision A')
    const display = await caller.subscriptions.readForDisplay({
      remote: REMOTE,
      path: 'notes/display.md',
    })
    await addFile(active.root, 'notes/display.md', 'revision B\n')
    const revisionB = await gitCommit(active.root, ['notes/display.md'], 'revision B')
    await caller.subscriptions.acknowledgeDisplay({
      remote: REMOTE,
      path: 'notes/display.md',
      receipt: display.receipt!,
    })
    const reopened = await caller.subscriptions.readForDisplay({
      remote: REMOTE,
      path: 'notes/display.md',
    })
    expect(reopened).toMatchObject({ priorSeen: revisionA })
    const expected = [
      { sha: revisionB, path: 'notes/display.md', ownership: 'unknown', reviewed: false },
    ]
    const result = await caller.subscriptions.changes({ remote: REMOTE, path: 'notes' })
    expect(result).toMatchObject({ complete: true, history: 'ok', changes: expected })

    const file = join(userData, 'subscription-seen.json')
    const before = await readFile(file, 'utf8')
    const store = createSeenRevisions(file)
    expect(await store.get(REMOTE, 'notes/display.md')).toEqual({ seen: revisionA, previous: null })
    expect(await store.read('other/vault')).toEqual(new Map())
    const scope = { path: 'notes', baseline: result.baseline }
    const reloaded = await subscriptionChanges({
      repo: openRepo(active.root),
      root: active.root,
      remote: REMOTE,
      baseline: scope.baseline,
      path: scope.path,
      provenanceFile: join(userData, 'managed-commit-provenance.json'),
      accountId: 42,
      current: () => true,
      currentScope: async () => scope,
      seen: await store.read(REMOTE),
    })
    expect(reloaded).toMatchObject({ complete: true, history: 'ok', changes: expected })
    expect(await readFile(file, 'utf8')).toBe(before)
  })

  it('preserves independent overlapping baselines without carrying seen state to renamed paths', async () => {
    const { caller, active, session } = await realRepo()
    Object.defineProperty(session, 'viewer', { configurable: true, value: { accountId: 42 } })
    await addFile(active.root, 'notes/old.md', 'original\n')
    await gitCommit(active.root, ['notes/old.md'], 'original')
    const display = await caller.subscriptions.readForDisplay({
      remote: REMOTE,
      path: 'notes/old.md',
    })
    await caller.subscriptions.acknowledgeDisplay({
      remote: REMOTE,
      path: 'notes/old.md',
      receipt: display.receipt!,
    })
    await caller.subscriptions.set({ remote: REMOTE, path: 'notes', enabled: true })
    await exec('git', ['-C', active.root, 'mv', 'notes/old.md', 'notes/new.md'])
    const renameRevision = await gitCommit(active.root, ['notes'], 'rename')
    await rm(join(active.root, 'notes/new.md'))
    const deleteRevision = await gitCommit(active.root, ['notes'], 'delete')
    const expected = [
      { sha: deleteRevision, path: 'notes/new.md', ownership: 'unknown', reviewed: false },
      { sha: renameRevision, path: 'notes/new.md', ownership: 'unknown', reviewed: false },
      { sha: renameRevision, path: 'notes/old.md', ownership: 'unknown', reviewed: false },
    ]
    for (const path of ['', 'notes']) {
      expect(await caller.subscriptions.changes({ remote: REMOTE, path })).toMatchObject({
        complete: true,
        history: 'ok',
        changes: expected,
      })
    }
    await caller.subscriptions.set({ remote: REMOTE, path: 'notes', enabled: false })
    await caller.subscriptions.set({ remote: REMOTE, path: 'notes', enabled: true })
    expect(await caller.subscriptions.changes({ remote: REMOTE, path: 'notes' })).toMatchObject({
      complete: true,
      changes: [],
    })
    expect(await caller.subscriptions.changes({ remote: REMOTE, path: '' })).toMatchObject({
      complete: true,
      changes: expected,
    })
  })

  it('does not claim complete unread history after an acknowledged branch is rewritten', async () => {
    const { caller, active, session } = await realRepo()
    Object.defineProperty(session, 'viewer', { configurable: true, value: { accountId: 42 } })
    const baseline = (await active.repo.head())!
    await addFile(active.root, 'display.md', 'original\n')
    await gitCommit(active.root, ['display.md'], 'original')
    const display = await caller.subscriptions.readForDisplay({
      remote: REMOTE,
      path: 'display.md',
    })
    await caller.subscriptions.acknowledgeDisplay({
      remote: REMOTE,
      path: 'display.md',
      receipt: display.receipt!,
    })
    await exec('git', ['-C', active.root, 'reset', '--hard', baseline])
    await addFile(active.root, 'display.md', 'rewritten\n')
    await gitCommit(active.root, ['display.md'], 'rewritten')
    expect(await caller.subscriptions.changes({ remote: REMOTE, path: '' })).toMatchObject({
      complete: false,
      history: 'history-unavailable',
    })
  })

  it('acknowledges one path without hiding another path from the same commit', async () => {
    const { caller, host, session } = await realRepo()
    Object.defineProperty(session, 'viewer', { configurable: true, value: { accountId: 42 } })
    const active = host.active()!
    await addFile(active.root, 'first.md', 'first\n')
    await addFile(active.root, 'second.md', 'second\n')
    const revision = await gitCommit(active.root, ['first.md', 'second.md'], 'both paths')

    const first = await caller.subscriptions.readForDisplay({ remote: REMOTE, path: 'first.md' })
    expect(first.receipt).toBeTruthy()
    await caller.subscriptions.acknowledgeDisplay({
      remote: REMOTE,
      path: 'first.md',
      receipt: first.receipt!,
    })

    const result = await caller.subscriptions.changes({ remote: REMOTE, path: '' })
    expect(result).toMatchObject({ complete: true, history: 'ok' })
    expect(result.changes).toContainEqual({
      sha: revision,
      path: 'second.md',
      ownership: 'unknown',
      reviewed: false,
    })
    expect(result.changes).not.toContainEqual(expect.objectContaining({ path: 'first.md' }))
  })

  it('acknowledges a mixed-case GitHub remote through the registered router', async () => {
    const { caller, host, session, root, registry } = await realRepo('notes')
    Object.defineProperty(session, 'viewer', { configurable: true, value: { accountId: 42 } })
    const remote = REMOTE.toUpperCase()
    await registry.add({
      remote,
      path: root,
      name: 'mixed-case',
      lastOpenedAt: '2026-07-01T00:00:00Z',
    })
    await caller.vaults.open({ remote })
    const active = host.active()!
    active.pause('mixed-case receipt fixture')
    await active.drainSync()
    await addFile(root, 'notes/display.md', 'mixed-case\n')
    const revision = await gitCommit(root, ['notes/display.md'], 'mixed-case')
    await caller.subscriptions.set({ remote, path: 'notes', enabled: true })
    const display = await caller.subscriptions.readForDisplay({ remote, path: 'notes/display.md' })
    expect(display.receipt).toBeTruthy()
    await expect(
      caller.subscriptions.acknowledgeDisplay({
        remote,
        path: 'notes/display.md',
        receipt: display.receipt!,
      }),
    ).resolves.toMatchObject({ seen: revision, previous: null })
  })

  it('rejects invented, mismatched, and outdated overlapping-scope receipts without publishing state', async () => {
    const { caller, host, session, userData } = await realRepo('notes')
    Object.defineProperty(session, 'viewer', { configurable: true, value: { accountId: 42 } })
    const root = host.active()!.root
    const path = 'notes/display.md'
    await addFile(root, path, 'display\n')
    await addFile(root, 'notes/other.md', 'other\n')
    await gitCommit(root, [path, 'notes/other.md'], 'display')
    await caller.subscriptions.set({ remote: REMOTE, path: '', enabled: true })
    const display = await caller.subscriptions.readForDisplay({ remote: REMOTE, path })
    expect(display.receipt).toBeTruthy()
    for (const input of [
      { path, receipt: 'invented' },
      { path: 'notes/other.md', receipt: display.receipt! },
    ])
      await expect(
        caller.subscriptions.acknowledgeDisplay({ remote: REMOTE, ...input }),
      ).rejects.toThrow()
    const beforeScopeChange = await caller.subscriptions.readForDisplay({ remote: REMOTE, path })
    await caller.subscriptions.set({ remote: REMOTE, path: 'notes', enabled: false })
    await expect(
      caller.subscriptions.acknowledgeDisplay({
        remote: REMOTE,
        path,
        receipt: beforeScopeChange.receipt!,
      }),
    ).rejects.toThrow()
    const inherited = await caller.subscriptions.readForDisplay({ remote: REMOTE, path })
    await expect(
      caller.subscriptions.acknowledgeDisplay({
        remote: REMOTE,
        path,
        receipt: inherited.receipt!,
      }),
    ).resolves.toMatchObject({ seen: expect.any(String), previous: null })
    const before = await readFile(join(userData, 'subscription-seen.json'), 'utf8')
    const missingHistory = await caller.subscriptions.readForDisplay({ remote: REMOTE, path })
    await rm(join(root, '.git', 'objects'), { recursive: true, force: true })
    await expect(
      caller.subscriptions.acknowledgeDisplay({
        remote: REMOTE,
        path,
        receipt: missingHistory.receipt!,
      }),
    ).rejects.toThrow()
    expect(await readFile(join(userData, 'subscription-seen.json'), 'utf8')).toBe(before)
  })

  it.each(['subscription', 'account', 'vault', 'origin', 'rewrite'] as const)(
    'rejects a receipt after %s context changes without changing durable state',
    async (change) => {
      const { caller, host, session, userData, base, registry } = await realRepo('notes')
      Object.defineProperty(session, 'viewer', { configurable: true, value: { accountId: 42 } })
      const active = host.active()!
      const path = 'notes/display.md'
      await addFile(active.root, path, 'revision A\n')
      await gitCommit(active.root, [path], 'revision A')
      const display = await caller.subscriptions.readForDisplay({ remote: REMOTE, path })
      expect(display.receipt).toBeTruthy()
      const before = await readFile(join(userData, 'subscription-seen.json'), 'utf8').catch(
        () => null,
      )
      if (change === 'subscription') {
        await caller.subscriptions.set({ remote: REMOTE, path: 'notes', enabled: false })
        await caller.subscriptions.set({ remote: REMOTE, path: 'notes', enabled: true })
      } else if (change === 'account') {
        Object.defineProperty(session, 'generation', {
          configurable: true,
          value: session.generation + 1,
        })
      } else if (change === 'vault') {
        const betaRoot = join(base, 'receipt-beta')
        await exec('git', ['clone', active.root, betaRoot])
        await exec('git', [
          '-C',
          betaRoot,
          'remote',
          'set-url',
          'origin',
          'https://github.com/test/receipt-beta.git',
        ])
        await exec('git', ['-C', betaRoot, 'config', '--local', 'protocol.https.allow', 'never'])
        await registry.add({
          remote: 'test/receipt-beta',
          path: betaRoot,
          name: 'receipt-beta',
          lastOpenedAt: '2026-07-01T00:00:00Z',
        })
        await caller.vaults.open({ remote: 'test/receipt-beta' })
        host.active()!.pause('receipt context fixture')
        await host.active()!.drainSync()
        await caller.vaults.open({ remote: REMOTE })
      } else if (change === 'origin') {
        await exec('git', [
          '-C',
          active.root,
          'remote',
          'set-url',
          'origin',
          'https://github.com/other/vault.git',
        ])
      } else {
        await exec('git', ['-C', active.root, 'checkout', '--orphan', 'rewritten'])
        await gitCommit(active.root, [path], 'unrelated history')
      }
      await expect(
        caller.subscriptions.acknowledgeDisplay({
          remote: REMOTE,
          path,
          receipt: display.receipt!,
        }),
      ).rejects.toThrow()
      expect(
        await readFile(join(userData, 'subscription-seen.json'), 'utf8').catch(() => null),
      ).toBe(before)
    },
  )

  it('refuses a rewrite during ancestry validation without losing the preceding checkpoint', async () => {
    const { caller, host, session, userData } = await realRepo('notes')
    Object.defineProperty(session, 'viewer', { configurable: true, value: { accountId: 42 } })
    const active = host.active()!
    const path = 'notes/display.md'
    await addFile(active.root, path, 'revision A\n')
    const revisionA = await gitCommit(active.root, [path], 'revision A')
    const first = await caller.subscriptions.readForDisplay({ remote: REMOTE, path })
    await caller.subscriptions.acknowledgeDisplay({ remote: REMOTE, path, receipt: first.receipt! })
    const before = await readFile(join(userData, 'subscription-seen.json'), 'utf8')
    await addFile(active.root, path, 'revision B\n')
    const revisionB = await gitCommit(active.root, [path], 'revision B')
    const second = await caller.subscriptions.readForDisplay({ remote: REMOTE, path })
    const realAncestry = active.repo.isAncestor.bind(active.repo)
    active.repo.isAncestor = async (ancestor, descendant) => {
      const answer = await realAncestry(ancestor, descendant)
      if (ancestor === revisionB && descendant === revisionB)
        await exec('git', ['-C', active.root, 'reset', '--hard', revisionA])
      return answer
    }
    await expect(
      caller.subscriptions.acknowledgeDisplay({ remote: REMOTE, path, receipt: second.receipt! }),
    ).rejects.toThrow()
    expect(await readFile(join(userData, 'subscription-seen.json'), 'utf8')).toBe(before)
  })

  it('rejects a wrong active remote and validates set inputs through the caller', async () => {
    const { caller } = await rig()
    await caller.vaults.open({ remote: REMOTE })
    await expect(
      caller.subscriptions.set({ remote: 'other/repo', path: '', enabled: true }),
    ).rejects.toThrow(/vault changed/)
    await expect(
      caller.subscriptions.set({ remote: REMOTE, path: '../escape', enabled: true }),
    ).rejects.toThrow()
    await expect(caller.subscriptions.list({ remote: REMOTE, paths: '{invalid' })).rejects.toThrow(
      /invalid subscription paths/i,
    )
  })
})
