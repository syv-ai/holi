import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { isPrivateTask, parseTaskFile, serializeTaskFile, type VaultSnapshot } from '@holi/shared'
import { withFileLock } from '../../../main/plugin-api'
import type { GoogleAccountsManager } from '../main/accounts'
import type { MailLabelState } from '../shared/mail-labels'
import {
  createMailLabelTaskProjection,
  mailLabelTaskPath,
  type MailLabelTaskLabels,
} from '../main/mail-label-tasks'

const roots: string[] = []
const projections: Array<ReturnType<typeof createMailLabelTaskProjection>> = []

afterEach(async () => {
  await Promise.all(projections.splice(0).map((projection) => projection.stop()))
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

async function fixture() {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'mail-label-task-')))
  roots.push(root)
  const path = mailLabelTaskPath('account', 'thread')
  let state: MailLabelState = {
    labels: ['reply-needed', 'action-needed', 'fyi'],
    revision: 1,
    subject: 'Review plan',
    webUrl: 'https://mail.google.com/thread',
  }
  let connected = true
  let enabled = true
  let boardSync = true
  let annotationRead = () => {}
  let currentSnapshot: VaultSnapshot | null = {
    claimed: { tasks: { items: [], broken: [] } },
  } as unknown as VaultSnapshot
  let snapshotChanged = (_snapshot: VaultSnapshot) => {}
  let labelsChanged = () => {}
  let accountsChanged = () => {}
  let entriesRead = () => {}
  let completions = 0
  const labels: MailLabelTaskLabels = {
    async preferences() {
      return {
        enabled: ['reply-needed', 'action-needed', 'decision-needed'],
        automatic: false,
        boardSync,
        revision: 0,
      }
    },
    async entries() {
      const entries = [{ threadId: 'thread', ...state }]
      entriesRead()
      return entries
    },
    async read() {
      annotationRead()
      return state
    },
    async complete(_connectionId, _threadId, revision, assertCurrent) {
      await assertCurrent?.()
      if (!boardSync) throw new Error('Mail board sync is paused')
      if (state.revision === revision) {
        completions++
        state = {
          ...state,
          labels: state.labels.filter((label) =>
            ['subscriptions', 'notification', 'fyi'].includes(label),
          ),
          revision: revision + 1,
        }
        labelsChanged()
      }
      return state
    },
    subscribe(listener) {
      labelsChanged = listener
      return () => {
        labelsChanged = () => {}
      }
    },
  }
  const accounts = {
    list: () => (connected ? [{ sub: 'account', email: 'person@example.com' }] : []),
    onChange(listener: () => void) {
      accountsChanged = listener
      return () => {
        accountsChanged = () => {}
      }
    },
  } as unknown as GoogleAccountsManager
  const start = () => {
    const projection = createMailLabelTaskProjection({
      ctx: {
        root,
        remote: 'owner/repo',
        onSnapshot(listener) {
          snapshotChanged = listener
          if (currentSnapshot) listener(currentSnapshot)
          return () => {
            snapshotChanged = () => {}
          }
        },
      },
      accounts,
      labels,
      enabled: async () => enabled,
    })
    projections.push(projection)
    return projection
  }
  return {
    root,
    path,
    start,
    labels,
    get state() {
      return state
    },
    get completions() {
      return completions
    },
    setState(next: MailLabelState) {
      state = next
      labelsChanged()
    },
    enable(value: boolean) {
      enabled = value
    },
    boardSync(value: boolean) {
      boardSync = value
      labelsChanged()
    },
    onRead(listener: () => void) {
      annotationRead = listener
    },
    disconnect() {
      connected = false
      accountsChanged()
    },
    onEntries(listener: () => void) {
      entriesRead = listener
    },
    deferSnapshot() {
      currentSnapshot = null
    },
    snapshot(paths: string[]) {
      currentSnapshot = {
        claimed: { tasks: { items: paths.map((path) => ({ path })), broken: [] } },
      } as unknown as VaultSnapshot
      snapshotChanged(currentSnapshot)
    },
    text: () => readFile(join(root, path), 'utf8'),
    async edit(update: (task: ReturnType<typeof parseTaskFile>) => void) {
      const task = parseTaskFile(await readFile(join(root, path), 'utf8'), path)
      update(task)
      await writeFile(join(root, path), serializeTaskFile(task))
    },
  }
}

function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

describe('mail label task projection', () => {
  it('deduplicates actionable labels into one private task and deletes it without a snapshot', async () => {
    const f = await fixture()
    const projection = f.start()
    await Promise.all([projection.reconcile(), projection.reconcile()])
    expect(isPrivateTask(f.path)).toBe(true)
    expect(f.path).not.toContain('thread')
    const task = parseTaskFile(await f.text(), f.path)
    expect(task.title).toBe('Review plan')
    expect(task.tags).toEqual(['reply-needed', 'action-needed'])
    expect(task.description).toContain('https://mail.google.com/thread')
    expect((await readdir(f.root)).filter((path) => path.startsWith('task.'))).toEqual([f.path])
    f.setState({ labels: ['fyi'], revision: 2 })
    await projection.reconcile()
    await expect(f.text()).rejects.toMatchObject({ code: 'ENOENT' })
    expect(f.state.labels).toEqual(['fyi'])
    f.setState({ labels: ['decision-needed'], revision: 3 })
    await projection.reconcile()
    expect(parseTaskFile(await f.text(), f.path).tags).toEqual(['decision-needed'])
  })

  it('preserves personal edits and unrelated task properties while updating only actionable tags', async () => {
    const f = await fixture()
    const projection = f.start()
    await projection.reconcile()
    await f.edit((task) => {
      task.description = '# My title\n\nMy notes'
      task.tags.push('personal')
      task.assignees = ['ada']
      task.extra = { ...task.extra, custom: 'keep' }
    })
    f.setState({ labels: ['decision-needed'], revision: 2, subject: 'New subject' })
    await projection.reconcile()
    const task = parseTaskFile(await f.text(), f.path)
    expect(task).toMatchObject({
      title: 'My title',
      description: '# My title\n\nMy notes',
      tags: ['personal', 'decision-needed'],
      assignees: ['ada'],
      extra: { custom: 'keep' },
    })
  })

  it('uses the actual completed custom status on cold startup and keeps informational labels after restart', async () => {
    const f = await fixture()
    const first = f.start()
    await first.reconcile()
    await first.stop()
    await mkdir(join(f.root, '.holi'), { recursive: true })
    await writeFile(
      join(f.root, '.holi/statuses.yaml'),
      'statuses:\n  - id: next\n    category: unstarted\n  - id: shipped\n    name: Shipped\n    category: completed\n',
    )
    await f.edit((task) => {
      task.status = 'shipped'
    })
    const restarted = f.start()
    await restarted.reconcile()
    await expect(f.text()).rejects.toMatchObject({ code: 'ENOENT' })
    expect(f.state.labels).toEqual(['fyi'])
    expect(f.completions).toBe(1)
    await restarted.stop()
    await f.start().reconcile()
    await expect(f.text()).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('follows renamed private tasks without recreating the root while a snapshot catches up', async () => {
    const f = await fixture()
    const projection = f.start()
    await projection.reconcile()
    await f.edit((task) => {
      task.description = '# My follow-up\n\nKeep my notes'
      task.tags.push('personal')
    })
    const moved = 'project/task.follow-up.local.md'
    await mkdir(join(f.root, 'project'))
    await rename(join(f.root, f.path), join(f.root, moved))
    f.setState({ labels: ['decision-needed'], revision: 2 })
    await projection.reconcile()
    await expect(f.text()).rejects.toMatchObject({ code: 'ENOENT' })
    f.snapshot([moved])
    await projection.reconcile()
    const task = parseTaskFile(await readFile(join(f.root, moved), 'utf8'), moved)
    expect(task).toMatchObject({
      description: '# My follow-up\n\nKeep my notes',
      tags: ['personal', 'decision-needed'],
    })
    expect(await readdir(join(f.root, 'project'))).toEqual(['task.follow-up.local.md'])
    await expect(f.text()).rejects.toMatchObject({ code: 'ENOENT' })
    await projection.stop()
    await f.start().reconcile()
    await expect(f.text()).rejects.toMatchObject({ code: 'ENOENT' })
    expect(await readFile(join(f.root, moved), 'utf8')).toBe(serializeTaskFile(task))
  })

  it('waits for the initial snapshot before projecting and deduplicates an owned root copy', async () => {
    const f = await fixture()
    const first = f.start()
    await first.reconcile()
    await first.stop()
    const moved = 'task.my-follow-up.local.md'
    await rename(join(f.root, f.path), join(f.root, moved))
    const before = await readFile(join(f.root, moved), 'utf8')
    f.deferSnapshot()
    const restarted = f.start()
    await restarted.reconcile()
    await expect(f.text()).rejects.toMatchObject({ code: 'ENOENT' })
    await writeFile(join(f.root, f.path), before)
    f.snapshot([f.path, moved])
    await restarted.reconcile()
    expect(await readdir(f.root)).toEqual([moved])
    expect(await readFile(join(f.root, moved), 'utf8')).toBe(before)
    await restarted.reconcile()
    await expect(f.text()).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('clears actionable labels when a moved task closes under legacy done with custom statuses', async () => {
    const f = await fixture()
    const first = f.start()
    await first.reconcile()
    await first.stop()
    await mkdir(join(f.root, '.holi'), { recursive: true })
    await writeFile(
      join(f.root, '.holi/statuses.yaml'),
      'statuses:\n  - id: next\n    category: unstarted\n  - id: shipped\n    name: Shipped\n    category: completed\n',
    )
    await f.edit((task) => {
      task.status = 'done'
    })
    const moved = 'task.finished.local.md'
    await rename(join(f.root, f.path), join(f.root, moved))
    f.snapshot([moved])
    await f.start().reconcile()
    expect(f.completions).toBe(1)
    expect(f.state.labels).toEqual(['fyi'])
    await expect(readFile(join(f.root, moved), 'utf8')).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(f.text()).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('removes a moved private projection when its final actionable label is removed', async () => {
    const f = await fixture()
    const projection = f.start()
    await projection.reconcile()
    const moved = 'task.renamed.local.md'
    await rename(join(f.root, f.path), join(f.root, moved))
    f.snapshot([moved])
    f.setState({ labels: ['subscriptions'], revision: 2 })
    await projection.reconcile()
    await expect(readFile(join(f.root, moved), 'utf8')).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(f.text()).rejects.toMatchObject({ code: 'ENOENT' })
    expect(f.completions).toBe(0)
    expect(f.state.labels).toEqual(['subscriptions'])
  })

  it('never overwrites an unmanaged collision or follows a symlink', async () => {
    const f = await fixture()
    await writeFile(join(f.root, f.path), 'My unrelated document')
    const projection = f.start()
    await projection.reconcile()
    expect(await f.text()).toBe('My unrelated document')
    await rm(join(f.root, f.path))
    await projection.reconcile()
    const before = await f.text()
    const outside = await mkdtemp(join(tmpdir(), 'mail-label-target-'))
    roots.push(outside)
    const target = join(outside, f.path)
    await rename(join(f.root, f.path), target)
    await symlink(target, join(f.root, f.path))
    f.setState({ labels: ['decision-needed'], revision: 2 })
    await projection.reconcile()
    expect(await readFile(target, 'utf8')).toBe(before)
  })

  it('does not rewrite a shared projection or recreate its private counterpart', async () => {
    const f = await fixture()
    const projection = f.start()
    await projection.reconcile()
    const shared = f.path.replace('.local.md', '.md')
    await rename(join(f.root, f.path), join(f.root, shared))
    const before = await readFile(join(f.root, shared), 'utf8')
    f.snapshot([shared])
    f.setState({ labels: ['decision-needed'], revision: 2 })
    await projection.reconcile()
    expect(await readFile(join(f.root, shared), 'utf8')).toBe(before)
    await expect(f.text()).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('reads annotations and task edits after acquiring the file lock', async () => {
    const f = await fixture()
    const projection = f.start()
    await projection.reconcile()
    const entered = deferred()
    const release = deferred()
    const lock = withFileLock(join(f.root, f.path), async () => {
      entered.resolve()
      await release.promise
      await f.edit((task) => {
        task.description = '# Concurrent edit\n\nKeep these notes'
        task.tags.push('keep')
      })
    })
    await entered.promise
    const entries = deferred()
    f.onEntries(entries.resolve)
    const pending = projection.reconcile()
    await entries.promise
    f.setState({ labels: ['decision-needed'], revision: 2 })
    release.resolve()
    await lock
    await pending
    await projection.reconcile()
    expect(parseTaskFile(await f.text(), f.path)).toMatchObject({
      title: 'Concurrent edit',
      tags: ['keep', 'decision-needed'],
    })
  })

  it('reads completion from disk rather than a stale snapshot', async () => {
    const f = await fixture()
    const projection = f.start()
    await projection.reconcile()
    f.snapshot([f.path])
    await projection.reconcile()
    await f.edit((task) => {
      task.status = 'done'
    })
    await projection.reconcile()
    expect(f.completions).toBe(1)
    await expect(f.text()).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('does nothing while tasks are disabled and reconciles existing labels when enabled', async () => {
    const f = await fixture()
    f.enable(false)
    const projection = f.start()
    await projection.reconcile()
    await expect(f.text()).rejects.toMatchObject({ code: 'ENOENT' })
    f.enable(true)
    await projection.reconcile()
    const before = await f.text()
    f.enable(false)
    f.setState({ labels: [], revision: 2 })
    await projection.reconcile()
    expect(await f.text()).toBe(before)
    f.enable(true)
    await projection.reconcile()
    await expect(f.text()).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('pauses creation, updates, deletion and completion independently, then resumes without duplicates', async () => {
    const f = await fixture()
    f.boardSync(false)
    const projection = f.start()
    await projection.reconcile()
    await expect(f.text()).rejects.toMatchObject({ code: 'ENOENT' })
    f.boardSync(true)
    await projection.reconcile()
    const before = await f.text()
    f.boardSync(false)
    f.setState({ labels: ['decision-needed'], revision: 2 })
    await projection.reconcile()
    expect(await f.text()).toBe(before)
    f.setState({ labels: [], revision: 3 })
    await projection.reconcile()
    expect(await f.text()).toBe(before)
    f.setState({ labels: ['reply-needed', 'notification'], revision: 4 })
    await f.edit((task) => {
      task.status = 'done'
    })
    const completed = await f.text()
    await projection.reconcile()
    expect(f.completions).toBe(0)
    expect(f.state.labels).toEqual(['reply-needed', 'notification'])
    expect(await f.text()).toBe(completed)
    f.boardSync(true)
    await projection.reconcile()
    expect(f.completions).toBe(1)
    expect(f.state.labels).toEqual(['notification'])
    await expect(f.text()).rejects.toMatchObject({ code: 'ENOENT' })
    f.setState({ labels: ['decision-needed'], revision: 6 })
    await projection.reconcile()
    await projection.reconcile()
    expect((await readdir(f.root)).filter((path) => path.startsWith('task.'))).toEqual([f.path])
  })

  it.each(['create', 'update', 'delete', 'complete'] as const)(
    'rechecks board sync after asynchronous annotation reads before %s',
    async (operation) => {
      const f = await fixture()
      const projection = f.start()
      await projection.reconcile()
      if (operation === 'create') {
        await projection.stop()
        await rm(join(f.root, f.path))
      } else if (operation === 'complete') {
        await f.edit((task) => {
          task.status = 'done'
        })
      }
      const before = operation === 'create' ? null : await f.text()
      f.onRead(() => f.boardSync(false))
      f.setState({ labels: operation === 'delete' ? [] : ['decision-needed'], revision: 2 })
      const active = operation === 'create' ? f.start() : projection
      await active.reconcile()
      if (before === null) await expect(f.text()).rejects.toMatchObject({ code: 'ENOENT' })
      else expect(await f.text()).toBe(before)
      expect(f.completions).toBe(0)
      expect(f.state.labels).toEqual(operation === 'delete' ? [] : ['decision-needed'])
    },
  )

  it('keeps projected tasks and annotations on unlink while board sync is paused', async () => {
    const f = await fixture()
    const projection = f.start()
    await projection.reconcile()
    const before = await f.text()
    f.boardSync(false)
    f.disconnect()
    await projection.reconcile()
    expect(await f.text()).toBe(before)
    expect(f.completions).toBe(0)
    expect(f.state.labels).toEqual(['reply-needed', 'action-needed', 'fyi'])
  })

  it('retires only its owned private projections on unlink even without a snapshot', async () => {
    const f = await fixture()
    const projection = f.start()
    await projection.reconcile()
    const unrelated = join(f.root, 'task.personal.local.md')
    await writeFile(unrelated, 'Keep me')
    f.disconnect()
    await projection.reconcile()
    await expect(f.text()).rejects.toMatchObject({ code: 'ENOENT' })
    expect(await readFile(unrelated, 'utf8')).toBe('Keep me')
  })

  it('fences stopped and unlinked work waiting for the file lock', async () => {
    for (const action of ['stop', 'unlink'] as const) {
      const f = await fixture()
      const release = deferred()
      const entered = deferred()
      const lock = withFileLock(join(f.root, f.path), async () => {
        entered.resolve()
        await release.promise
      })
      await entered.promise
      const entries = deferred()
      f.onEntries(entries.resolve)
      const projection = f.start()
      const pending = projection.reconcile()
      await entries.promise
      const stopped = action === 'stop' ? projection.stop() : Promise.resolve(f.disconnect())
      release.resolve()
      await Promise.all([lock, pending, stopped])
      await projection.reconcile()
      await expect(f.text()).rejects.toMatchObject({ code: 'ENOENT' })
    }
  })
})
