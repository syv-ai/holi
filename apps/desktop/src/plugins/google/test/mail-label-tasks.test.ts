import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { parseTaskFile } from '@holi/shared'
import type { MailLabelState } from '../shared/mail-labels'
import { createMailLabelTaskProjection, mailLabelTaskPath } from '../main/mail-label-tasks'

const roots: string[] = []

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

describe('mail label task projection', () => {
  it('uses a stable, private board task path without exposing a thread id', () => {
    const path = mailLabelTaskPath('account-secret', 'thread-secret')
    expect(path).toMatch(/^task\.mail-[a-f0-9]{64}\.local\.md$/)
    expect(path).not.toContain('thread-secret')
    expect(mailLabelTaskPath('account-secret', 'thread-secret')).toBe(path)
  })

  it('projects one actionable thread into a task and removes it when labels clear', async () => {
    const root = await mkdtemp(join(tmpdir(), 'mail-label-task-'))
    roots.push(root)
    const file = mailLabelTaskPath('account', 'thread')
    let changed = () => {}
    let snapshotChanged = (_snapshot: never) => {}
    let state: MailLabelState = {
      labels: ['reply-needed', 'action-needed'],
      revision: 1,
      subject: 'Review plan',
      webUrl: 'https://mail.google.com/thread',
    }
    const ctx = {
      root,
      remote: 'owner/repo',
      onSnapshot(listener: typeof snapshotChanged) {
        snapshotChanged = listener
        return () => {}
      },
    }
    const labels = {
      async entries() {
        return [{ threadId: 'thread', ...state }]
      },
      async read() {
        return state
      },
      async complete() {
        state = { labels: [], revision: 2 }
        return state
      },
      subscribe(listener: typeof changed) {
        changed = listener
        return () => {}
      },
    }
    const accounts = {
      list() {
        return [{ sub: 'account' }]
      },
      onChange(_listener: typeof changed) {
        return () => {}
      },
    }
    const projection = createMailLabelTaskProjection({
      ctx,
      accounts,
      labels,
      enabled: async () => true,
    } as never)
    snapshotChanged({ claimed: { tasks: { items: [], broken: [] } } } as never)
    await projection.reconcile()
    const text = await readFile(join(root, file), 'utf8')
    const task = parseTaskFile(text, file)
    expect(task.title).toBe('Review plan')
    expect(task.tags).toEqual(['reply-needed', 'action-needed'])
    expect(text).toContain('https://mail.google.com/thread')
    snapshotChanged({ claimed: { tasks: { items: [{ path: file }], broken: [] } } } as never)
    state = { labels: [], revision: 3 }
    changed()
    await projection.reconcile()
    await expect(readFile(join(root, file), 'utf8')).rejects.toMatchObject({ code: 'ENOENT' })
    await projection.stop()
  })
})
