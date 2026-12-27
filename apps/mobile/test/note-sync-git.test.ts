import { execFile } from 'node:child_process'
import { mkdtemp, rm, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, expect, it } from 'vitest'
import { openRepo } from '../../desktop/src/main/git'
import { createNoteAgentController } from '../app/note-agent-controller'
import type { NoteAgentSession } from '../app/note-agent'
import { createNoteDrafts } from '../app/note-drafts'
import { createVaultStorage } from '../app/vault-storage'
import { nodeFiles } from './native-files-node'
import { vaultRelPath } from '@holi/shared/mobile-path-safety'

const exec = promisify(execFile)
const cleanups: Array<() => Promise<void>> = []
const metadata = {
  message: 'sync notes',
  author: { name: 'Holi Test', email: 'holi@example.test' },
}

afterEach(async () => {
  await Promise.all(cleanups.splice(0).map((cleanup) => cleanup()))
})

async function git(cwd: string, ...args: string[]) {
  const result = await exec(
    'git',
    ['-c', 'user.name=Holi Test', '-c', 'user.email=holi@example.test', ...args],
    { cwd },
  )
  return result.stdout.trimEnd()
}

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'holi-note-sync-git-'))
  cleanups.push(() => rm(root, { recursive: true, force: true }))
  const bare = join(root, 'remote.git')
  const local = join(root, 'local')
  const peer = join(root, 'peer')
  await git(root, 'init', '--bare', '--initial-branch=main', bare)
  await git(root, 'clone', bare, local)
  await git(root, 'clone', bare, peer)
  await writeFile(join(local, 'note.md'), '# Note\n\nbase\n')
  await git(local, 'add', '.')
  await git(local, 'commit', '-m', 'initial')
  await git(local, 'push', '-u', 'origin', 'main')
  await git(peer, 'fetch', 'origin')
  await git(peer, 'checkout', '-b', 'main', 'origin/main')
  await git(peer, 'remote', 'set-head', 'origin', '--auto')
  const storage = createVaultStorage(nodeFiles, { root: local, remote: 'holi/notes' })
  const settings = new Map<string, string>()
  const settingAdapter = {
    get: (key: string) => settings.get(key),
    set: (key: string, value: string) => void settings.set(key, value),
    remove: (key: string) => void settings.delete(key),
    keys: () => [...settings.keys()],
  }
  let fetched = false
  let failPush = false
  const drafts = createNoteDrafts({
    remote: 'holi/notes',
    branch: 'main',
    storage,
    settings: settingAdapter,
    commitWorkingCopy: async () => {
      await git(local, 'add', '-A')
      const before = await git(local, 'rev-parse', 'HEAD')
      const changes = await git(local, 'status', '--porcelain')
      if (changes) await git(local, 'commit', '-m', metadata.message)
      const commitOID = await git(local, 'rev-parse', 'HEAD')
      return {
        outcome: changes ? ('committed' as const) : ('unchanged' as const),
        branch: 'main',
        treeOID: await git(local, 'rev-parse', 'HEAD^{tree}'),
        parentOID: before,
        commitOID,
      }
    },
    fetchWorkingCopy: async () => {
      await git(local, 'fetch', 'origin', 'main')
      fetched = true
    },
    integrateFetched: async () => {
      if (!fetched) throw new Error('fetch required')
      fetched = false
      try {
        await git(local, 'merge', '--no-edit', 'FETCH_HEAD')
        return null
      } catch (error) {
        const status = await git(local, 'status', '--porcelain')
        if (!status || !status.includes('UU')) throw error
        return {
          id: '00000000-0000-4000-8000-000000000001',
          headOID: await git(local, 'rev-parse', 'HEAD'),
          incomingOID: await git(local, 'rev-parse', 'FETCH_HEAD'),
          baseOID: await git(local, 'merge-base', 'HEAD', 'FETCH_HEAD'),
        }
      }
    },
    publishWorkingCopy: async () => {
      if (failPush)
        throw Object.assign(new Error('offline'), {
          refusal: { code: 'offline', message: 'offline' },
        })
      await git(local, 'push', 'origin', 'HEAD:main')
    },
    workingCopyStatus: async () => ({
      changes: (await git(local, 'status', '--porcelain'))
        .split('\n')
        .filter(Boolean)
        .map((line) => ({
          path: vaultRelPath(line.slice(3)),
          staged: line[0] !== ' ',
          worktree: line[1] !== ' ',
          conflict: line.includes('U'),
        })),
      merge: null,
    }),
  })
  const desktop = openRepo(peer, { identity: metadata.author })
  const peerWrite = async (path: string, text: string) => {
    await writeFile(join(peer, path), text)
    await desktop.commitAll('peer change', [path])
    await git(peer, 'push', 'origin', 'main')
  }
  return {
    root,
    bare,
    local,
    peer,
    storage,
    settings,
    drafts,
    desktop,
    peerWrite,
    setFailPush: (value: boolean) => {
      failPush = value
    },
  }
}

it('syncs a dirty local draft with a disjoint peer change and records a two-parent merge', async () => {
  const f = await fixture()
  const note = await f.drafts.open('note.md')
  note.change('local draft')
  await f.peerWrite('other.md', '# Other\n\npeer\n')
  const incoming = await git(f.peer, 'rev-parse', 'HEAD')
  const result = await f.drafts.sync(metadata)
  expect(result.pending).toBe(false)
  expect(await readFile(join(f.local, 'note.md'), 'utf8')).toContain('local draft')
  expect(await readFile(join(f.local, 'other.md'), 'utf8')).toContain('peer')
  await git(f.peer, 'fetch', 'origin', 'main')
  await git(f.peer, 'reset', '--hard', 'FETCH_HEAD')
  expect(await readFile(join(f.peer, 'note.md'), 'utf8')).toContain('local draft')
  expect(await readFile(join(f.peer, 'other.md'), 'utf8')).toContain('peer')
  const parents = (await git(f.local, 'rev-list', '--parents', '-n', '1', 'HEAD')).split(' ')
  expect(parents).toHaveLength(3)
  expect(parents.slice(1)).toEqual([result.checkpoint.commit.commitOID, incoming])
})

it('retains a conflicting merge and its local checkpoint for recovery', async () => {
  const f = await fixture()
  const note = await f.drafts.open('note.md')
  note.change('local draft')
  await f.peerWrite('note.md', '# Note\n\npeer draft\n')
  await expect(f.drafts.sync(metadata)).rejects.toMatchObject({
    refusal: { code: 'retained-merge' },
  })
  expect(await git(f.peer, 'rev-parse', 'HEAD')).toBe(
    await git(f.bare, 'rev-parse', 'refs/heads/main'),
  )
  expect(await readFile(join(f.local, 'note.md'), 'utf8')).toContain('local draft')
  expect(await git(f.local, 'show', 'HEAD:note.md')).toContain('local draft')
  expect(await git(f.local, 'show', ':3:note.md')).toContain('peer draft')
  expect(await git(f.local, 'rev-parse', 'MERGE_HEAD')).toBe(
    await git(f.local, 'rev-parse', 'FETCH_HEAD'),
  )
  expect(await git(f.local, 'ls-files', '-u')).toContain('note.md')
})

it('retains a checkpoint after publication failure and cold-retries both contributions', async () => {
  const f = await fixture()
  const note = await f.drafts.open('note.md')
  note.change('local draft')
  await f.peerWrite('other.md', 'peer contribution\n')
  f.setFailPush(true)
  await expect(f.drafts.sync(metadata)).rejects.toMatchObject({ refusal: { code: 'offline' } })
  expect(await readFile(join(f.local, 'note.md'), 'utf8')).toContain('local draft')
  f.setFailPush(false)
  const cold = createNoteDrafts({
    remote: 'holi/notes',
    branch: 'main',
    storage: f.storage,
    settings: {
      get: (key) => f.settings.get(key),
      set: (key, value) => void f.settings.set(key, value),
      remove: (key) => void f.settings.delete(key),
      keys: () => [...f.settings.keys()],
    },
    commitWorkingCopy: async () => {
      await git(f.local, 'add', '-A')
      const before = await git(f.local, 'rev-parse', 'HEAD')
      const changes = await git(f.local, 'status', '--porcelain')
      if (changes) await git(f.local, 'commit', '-m', metadata.message)
      return {
        outcome: changes ? ('committed' as const) : ('unchanged' as const),
        branch: 'main',
        treeOID: await git(f.local, 'rev-parse', 'HEAD^{tree}'),
        parentOID: before,
        commitOID: await git(f.local, 'rev-parse', 'HEAD'),
      }
    },
    fetchWorkingCopy: async () => {
      await git(f.local, 'fetch', 'origin', 'main')
    },
    integrateFetched: async () => {
      await git(f.local, 'merge', '--no-edit', 'FETCH_HEAD')
      return null
    },
    publishWorkingCopy: async () => {
      await git(f.local, 'push', 'origin', 'HEAD:main')
    },
    workingCopyStatus: async () => ({ changes: [], merge: null }),
  })
  cleanups.push(() => cold.flushAll())
  const result = await cold.sync(metadata)
  expect(result.pending).toBe(false)
  await git(f.peer, 'fetch', 'origin', 'main')
  await git(f.peer, 'reset', '--hard', 'FETCH_HEAD')
  expect(await readFile(join(f.peer, 'other.md'), 'utf8')).toContain('peer contribution')
  expect(await readFile(join(f.peer, 'note.md'), 'utf8')).toContain('local draft')
})

it('round-trips an approved passage through desktop Git without changing metadata, links or private files', async () => {
  const { desktop: repo, peer: desktop, local: mobile, drafts } = await fixture()
  const original =
    '---\ntags: [field]\n---\n\n# Entry\n\nSee [sibling](sibling.md) and [[Other note]].\n'
  await writeFile(join(desktop, 'entry.md'), original)
  await writeFile(join(desktop, 'sibling.md'), '# Sibling\n')
  await writeFile(join(desktop, 'USER.local.md'), 'desktop-only\n')
  await repo.commitAll('desktop note', ['entry.md', 'sibling.md', 'USER.local.md'])
  await git(desktop, 'push', 'origin', 'main')
  await drafts.sync(metadata)
  const note = await drafts.open('entry.md')
  const body = note.getState().currentLFBody
  let turn!: Promise<void>
  const session: NoteAgentSession = {
    start(_, tool, event) {
      turn = (async () => {
        expect(await tool({ kind: 'read' })).not.toContain('sibling')
        await tool({ kind: 'propose', replacement: 'Updated mobile body.' })
        event({ kind: 'complete', text: 'Ready' })
      })()
      return { cancel() {} }
    },
    dispose() {},
  }
  const agent = createNoteAgentController(() => session)
  agent.open('entry.md', note, { body, location: body.indexOf('Entry'), length: 5 }, () => true)
  agent.improve()
  await turn
  expect(await readFile(join(mobile, 'entry.md'), 'utf8')).toBe(original)
  await agent.approve()
  agent.dismiss()
  expect(await readFile(join(mobile, 'entry.md'), 'utf8')).toBe(
    original.replace('Entry', 'Updated mobile body.'),
  )
  await drafts.sync(metadata)
  await git(desktop, 'pull', '--ff-only')
  const received = await readFile(join(desktop, 'entry.md'), 'utf8')
  expect(received).toBe(original.replace('Entry', 'Updated mobile body.'))

  expect(await readFile(join(desktop, 'USER.local.md'), 'utf8')).toBe('desktop-only\n')
  expect(await git(desktop, 'ls-tree', '-r', '--name-only', 'HEAD')).not.toContain('USER.local.md')
  await writeFile(join(desktop, 'sibling.md'), '# Sibling\n\nDesktop update.\n')
  await repo.commitAll('desktop note edit', ['sibling.md'])
  await git(desktop, 'push', 'origin', 'main')
  await drafts.sync(metadata)
  expect(await readFile(join(mobile, 'sibling.md'), 'utf8')).toContain('Desktop update.')
  expect(await readFile(join(mobile, 'entry.md'), 'utf8')).toContain('Updated mobile body.')
}, 15000)
