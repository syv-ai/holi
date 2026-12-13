import { createHash } from 'node:crypto'
import { readFile, lstat } from 'node:fs/promises'
import {
  isPrivateTask,
  parseTaskFile,
  serializeTaskFile,
  vaultRelPath,
  type Task,
  type VaultSnapshot,
} from '@holi/shared'
import {
  absPathFor,
  readVaultSettings,
  readVaultStatuses,
  removeDocFile,
  withFileLock,
  writeAtomic,
  type PluginCtx,
} from '../../../main/plugin-api'
import type { MailLabelState } from '../shared/mail-labels'
import type { GoogleAccountsManager } from './accounts'

const ACTIONABLE = ['reply-needed', 'action-needed', 'decision-needed'] as const
const OWNER = 'holi-google-mail-label'
const MARKER = 'holiMailLabelOwner'

export type MailLabelTaskLabels = {
  read(connectionId: string, threadId: string): Promise<MailLabelState>
  complete(
    connectionId: string,
    threadId: string,
    expectedRevision: number,
  ): Promise<MailLabelState>
  entries(connectionId: string): Promise<Array<{ threadId: string } & MailLabelState>>
  subscribe(listener: () => void): () => void
}

export interface MailLabelTaskContext {
  remote: string
  root: string
  onSnapshot(listener: (snapshot: VaultSnapshot) => void): () => void
}

export function mailLabelTaskPath(connectionId: string, threadId: string): string {
  const key = createHash('sha256').update(`${connectionId}\0${threadId}`).digest('hex')
  return vaultRelPath(`task.mail-${key}.local.md`)
}

function owned(task: Task, connectionId: string, threadId: string): boolean {
  return (
    task.extra?.[MARKER] === OWNER &&
    task.extra?.holiMailConnection === connectionId &&
    task.extra?.holiMailThread === threadId
  )
}

function mergeTask(
  text: string,
  path: string,
  connectionId: string,
  threadId: string,
  state: MailLabelState,
): string {
  const current = parseTaskFile(text, path)
  if (!owned(current, connectionId, threadId)) throw new Error('Mail task ownership mismatch')
  const tags = current.tags.filter((tag) => !ACTIONABLE.includes(tag as never))
  tags.push(...state.labels.filter((label) => ACTIONABLE.includes(label as never)))
  return serializeTaskFile({
    ...current,
    tags: [...new Set(tags)],
    extra: {
      ...current.extra,
      [MARKER]: OWNER,
      holiMailConnection: connectionId,
      holiMailThread: threadId,
    },
  })
}

function newTask(
  path: string,
  connectionId: string,
  threadId: string,
  state: MailLabelState,
  status: string,
) {
  const title = state.subject?.trim() || 'Mail follow-up'
  const link = state.webUrl ? `[Open email](${state.webUrl})` : ''
  return serializeTaskFile({
    path,
    title,
    status,
    tags: state.labels.filter((label) => ACTIONABLE.includes(label as never)),
    assignees: [],
    description: `${link}\n\n<!-- ${OWNER} -->`.trim(),
    extra: { [MARKER]: OWNER, holiMailConnection: connectionId, holiMailThread: threadId },
  })
}

export function createMailLabelTaskProjection(input: {
  ctx: MailLabelTaskContext
  accounts: GoogleAccountsManager
  labels: MailLabelTaskLabels
  enabled(): Promise<boolean>
}) {
  const { ctx, accounts, labels } = input
  let stopped = false
  let snapshot: VaultSnapshot | null = null
  let queued = Promise.resolve()
  const schedule = () => {
    queued = queued
      .then(() => reconcile())
      .catch((error) => {
        if (!stopped) console.error('[google] mail label task projection failed', error)
      })
  }
  const currentConnections = () => new Set(accounts.list(ctx.remote).map(({ sub }) => sub))

  const reconcile = async () => {
    if (stopped || !snapshot || !(await input.enabled())) return
    const connections = currentConnections()
    const expected = new Map<
      string,
      { connectionId: string; threadId: string; state: MailLabelState }
    >()
    for (const connectionId of connections) {
      for (const state of await labels.entries(connectionId)) {
        if (state.labels.some((label) => ACTIONABLE.includes(label as never)))
          expected.set(mailLabelTaskPath(connectionId, state.threadId), {
            connectionId,
            threadId: state.threadId,
            state,
          })
      }
    }
    for (const [path, record] of expected) {
      if (stopped || !currentConnections().has(record.connectionId)) return
      const safePath = vaultRelPath(path)
      await withFileLock(absPathFor(ctx.root, safePath), async () => {
        if (stopped || !currentConnections().has(record.connectionId)) return
        const absolute = absPathFor(ctx.root, safePath)
        const existing = await readFile(absolute, 'utf8').catch((error: NodeJS.ErrnoException) => {
          if (error.code === 'ENOENT') return null
          throw error
        })
        if (existing === null) {
          const statuses = await readVaultStatuses(ctx.root)
          const status = statuses.find((item) => item.category === 'unstarted')?.id ?? 'todo'
          await writeAtomic(
            ctx.root,
            safePath,
            newTask(path, record.connectionId, record.threadId, record.state, status),
          )
          return
        }
        const task = parseTaskFile(existing, path)
        if (!owned(task, record.connectionId, record.threadId)) return
        const statuses = await readVaultStatuses(ctx.root)
        if (statuses.find((item) => item.id === task.status)?.category === 'completed') {
          const latest = await labels.read(record.connectionId, record.threadId)
          await labels.complete(record.connectionId, record.threadId, latest.revision)
          await removeDocFile(ctx.root, safePath)
          return
        }
        const next = mergeTask(existing, path, record.connectionId, record.threadId, record.state)
        if (next !== existing) await writeAtomic(ctx.root, safePath, next)
      })
    }
    const desiredPaths = new Set(expected.keys())
    for (const file of snapshot.claimed.tasks?.items ?? []) {
      if (desiredPaths.has(file.path) || !isPrivateTask(file.path)) continue
      const absolute = absPathFor(ctx.root, vaultRelPath(file.path))
      const stat = await lstat(absolute).catch(() => null)
      if (!stat?.isFile() || stat.isSymbolicLink()) continue
      await withFileLock(absolute, async () => {
        const text = await readFile(absolute, 'utf8').catch(() => null)
        if (!text) return
        let task: Task
        try {
          task = parseTaskFile(text, file.path)
        } catch {
          return
        }
        if (task.extra?.[MARKER] !== OWNER) return
        const connectionId = String(task.extra.holiMailConnection ?? '')
        const threadId = String(task.extra.holiMailThread ?? '')
        if (currentConnections().has(connectionId)) {
          const state = await labels.read(connectionId, threadId)
          if (state.labels.some((label) => ACTIONABLE.includes(label as never))) return
        }
        await removeDocFile(ctx.root, vaultRelPath(file.path))
      })
    }
  }

  const unsubscribeSnapshot = ctx.onSnapshot((value) => {
    snapshot = value
    schedule()
  })
  const unsubscribeLabels = labels.subscribe(schedule)
  const unsubscribeAccounts = accounts.onChange(schedule)
  const timer = setInterval(schedule, 30_000)
  void reconcile()
  return {
    reconcile,
    stop: async () => {
      if (stopped) return
      stopped = true
      clearInterval(timer)
      unsubscribeSnapshot()
      unsubscribeLabels()
      unsubscribeAccounts()
      await queued
    },
  }
}

export function startMailLabelTasks(input: {
  ctx: PluginCtx
  accounts: GoogleAccountsManager
  labels: MailLabelTaskLabels
}) {
  return createMailLabelTaskProjection({
    ...input,
    enabled: async () => {
      const settings = await readVaultSettings(input.ctx.root)
      return settings.plugins.vault.tasks !== false && !settings.plugins.localOff.includes('tasks')
    },
  })
}
