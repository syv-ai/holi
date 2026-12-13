import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import {
  isPrivateTask,
  parseTaskFile,
  resolvePlugins,
  serializeTaskFile,
  vaultRelPath,
  type Task,
  type VaultSnapshot,
} from '@holi/shared'
import { exactPath } from '@holi/shared/path-safety-node'
import {
  installedInfos,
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
    assertCurrent?: () => void | Promise<void>,
  ): Promise<MailLabelState>
  entries(connectionId: string): Promise<Array<{ threadId: string } & MailLabelState>>
  subscribe(listener: () => void): () => void
}

export interface MailLabelTaskContext {
  remote: string
  root: string
  activationSignal?: AbortSignal
  onSnapshot(listener: (snapshot: VaultSnapshot) => void): () => void
}

export function mailLabelTaskPath(connectionId: string, threadId: string): string {
  const key = createHash('sha256').update(`${connectionId}\0${threadId}`).digest('hex')
  return vaultRelPath(`task.mail-${key}.local.md`)
}

function actionable(state: MailLabelState) {
  return state.labels.filter((label) => ACTIONABLE.includes(label as never))
}

function identity(task: Task, remote: string) {
  const connectionId = task.extra?.holiMailConnection
  const threadId = task.extra?.holiMailThread
  if (
    task.extra?.[MARKER] !== OWNER ||
    typeof connectionId !== 'string' ||
    typeof threadId !== 'string' ||
    (task.extra.holiMailVault !== undefined && task.extra.holiMailVault !== remote)
  )
    return null
  return { connectionId, threadId }
}

function newTask(
  path: string,
  remote: string,
  connectionId: string,
  threadId: string,
  state: MailLabelState,
  status: string,
) {
  const title = state.subject?.trim().replace(/\s+/g, ' ') || 'Mail follow-up'
  const link = state.webUrl ? `[Open email](${state.webUrl})` : ''
  return serializeTaskFile({
    path,
    status,
    tags: actionable(state),
    assignees: [],
    description: `# ${title}\n\n${link}`.trim(),
    extra: {
      [MARKER]: OWNER,
      holiMailVault: remote,
      holiMailConnection: connectionId,
      holiMailThread: threadId,
    },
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
  let epoch = 0
  let snapshot: VaultSnapshot | null = null
  let queued = Promise.resolve()
  const tracked = new Map<string, { connectionId: string; threadId: string }>()
  const knownConnections = new Set(accounts.list(ctx.remote).map(({ sub }) => sub))
  const connections = () => new Set(accounts.list(ctx.remote).map(({ sub }) => sub))
  const cancelled = new Error('Mail task projection superseded')
  const live = (generation: number) =>
    !stopped && !ctx.activationSignal?.aborted && epoch === generation

  const run = async () => {
    const generation = epoch
    if (!live(generation) || !(await input.enabled())) return
    const active = connections()
    for (const id of active) knownConnections.add(id)
    const records = new Map(tracked)
    for (const connectionId of active) {
      for (const { threadId } of await labels.entries(connectionId)) {
        records.set(mailLabelTaskPath(connectionId, threadId), { connectionId, threadId })
      }
    }
    const blocked = new Set<string>()
    for (const file of snapshot?.claimed.tasks?.items ?? []) {
      const safe = await exactPath(ctx.root, file.path)
      if (!safe) continue
      await withFileLock(safe, async () => {
        if ((await exactPath(ctx.root, file.path)) !== safe) return
        const task = await readTask(safe, file.path)
        const owner = task && identity(task, ctx.remote)
        if (!owner) return
        const path = mailLabelTaskPath(owner.connectionId, owner.threadId)
        if (!isPrivateTask(file.path)) blocked.add(path)
        else if (
          file.path === path &&
          (task.extra?.holiMailVault === ctx.remote || knownConnections.has(owner.connectionId))
        )
          records.set(path, owner)
      })
    }
    for (const [path, owner] of records) tracked.set(path, owner)
    const statuses = await readVaultStatuses(ctx.root)
    for (const [path, { connectionId, threadId }] of records) {
      if (!live(generation)) return
      if (blocked.has(path)) continue
      const safePath = vaultRelPath(path)
      const absolute = await exactPath(ctx.root, path)
      if (!absolute) continue
      await withFileLock(absolute, async () => {
        const assertCurrent = async () => {
          if (
            !live(generation) ||
            !(await input.enabled()) ||
            !live(generation) ||
            (await exactPath(ctx.root, path)) !== absolute ||
            !live(generation)
          )
            throw cancelled
        }
        await assertCurrent()
        const existing = await readText(absolute)
        const task = existing === null ? null : parseOrNull(existing, path)
        const owner = task && identity(task, ctx.remote)
        if (
          existing !== null &&
          (!owner || owner.connectionId !== connectionId || owner.threadId !== threadId)
        )
          return
        if (!connections().has(connectionId)) {
          if (task) {
            await assertCurrent()
            if (connections().has(connectionId)) return
            await removeDocFile(ctx.root, safePath)
          }
          return
        }
        let state = await labels.read(connectionId, threadId)
        await assertCurrent()
        if (!connections().has(connectionId)) return
        if (task && statuses.find((item) => item.id === task.status)?.category === 'completed') {
          if (actionable(state).length)
            state = await labels.complete(connectionId, threadId, state.revision, async () => {
              await assertCurrent()
              if (!connections().has(connectionId)) throw cancelled
            })
          await assertCurrent()
          if (!connections().has(connectionId) || actionable(state).length) return
        }
        if (!actionable(state).length) {
          if (task) {
            await assertCurrent()
            if (!connections().has(connectionId)) return
            const latest = await labels.read(connectionId, threadId)
            if (
              !live(generation) ||
              !connections().has(connectionId) ||
              latest.revision !== state.revision ||
              actionable(latest).length
            )
              return
            await removeDocFile(ctx.root, safePath)
          }
          return
        }
        if (task === null) {
          const sharedPath = path.replace(/\.local\.md$/, '.md')
          const shared = await exactPath(ctx.root, sharedPath)
          if (!shared || (await readText(shared)) !== null) return
        }
        const next = task
          ? serializeTaskFile({
              ...task,
              tags: [
                ...new Set([
                  ...task.tags.filter((tag) => !ACTIONABLE.includes(tag as never)),
                  ...actionable(state),
                ]),
              ],
            })
          : newTask(
              path,
              ctx.remote,
              connectionId,
              threadId,
              state,
              statuses.find((item) => item.category === 'unstarted')?.id ?? 'todo',
            )
        if (next === existing) return
        await writeAtomic(ctx.root, safePath, next, async () => {
          await assertCurrent()
          const latest = await labels.read(connectionId, threadId)
          if (
            !live(generation) ||
            !connections().has(connectionId) ||
            latest.revision !== state.revision
          )
            throw cancelled
        })
      })
    }
  }

  const reconcile = () => {
    const work = queued.then(run)
    queued = work.catch((error) => {
      if (error !== cancelled && !stopped)
        console.error('[google] mail label task projection failed', error)
    })
    return work.catch((error) => {
      if (error !== cancelled) throw error
    })
  }
  const schedule = () => {
    void reconcile().catch(() => {})
  }
  const unsubscribeSnapshot = ctx.onSnapshot((value) => {
    snapshot = value
    schedule()
  })
  const unsubscribeLabels = labels.subscribe(schedule)
  const unsubscribeAccounts = accounts.onChange(() => {
    epoch++
    schedule()
  })
  const timer = setInterval(schedule, 30_000)
  schedule()
  return {
    reconcile,
    stop: async () => {
      if (stopped) {
        await queued
        return
      }
      stopped = true
      clearInterval(timer)
      unsubscribeSnapshot()
      unsubscribeLabels()
      unsubscribeAccounts()
      await queued
    },
  }
}

async function readText(absolute: string): Promise<string | null> {
  return readFile(absolute, 'utf8').catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return null
    throw error
  })
}

function parseOrNull(text: string, path: string): Task | null {
  try {
    return parseTaskFile(text, path)
  } catch {
    return null
  }
}

async function readTask(absolute: string, path: string): Promise<Task | null> {
  const text = await readText(absolute)
  return text === null ? null : parseOrNull(text, path)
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
      return resolvePlugins(settings.plugins, installedInfos()).running.has('tasks')
    },
  })
}
