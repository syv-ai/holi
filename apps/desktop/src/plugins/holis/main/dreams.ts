import { createHash, randomUUID } from 'node:crypto'
import { open, unlink, lstat } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { memoryDate, redactSecrets, type AgentProviderId } from '@holi/shared'
import { exactPath } from '@holi/shared/path-safety-node'
import { jsonFileStore } from '../../../main/plugin-api'
import type { Holis } from './holis'
import {
  dreamInput,
  previewDream,
  applyDream,
  parseDreamPreview,
  type DreamPreview,
} from './dream-memory'
import { dreamAgent } from './dream-agent'
import type { PluginCtx } from '../../../main/plugin-api'

type DreamEntry = {
  owner: string
  enabled: boolean
  lastDay?: string
  lastJob?: string
  piReports?: Record<string, string>
  proposal?: DreamPreview
}
type DreamFile = Record<string, DreamEntry>

const parse = (raw: unknown): DreamFile => {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return {}
  return Object.fromEntries(
    Object.entries(raw).flatMap(([key, value]) => {
      if (typeof value !== 'object' || value === null || Array.isArray(value)) return []
      const entry = value as Record<string, unknown>
      if (typeof entry['owner'] !== 'string' || typeof entry['enabled'] !== 'boolean') return []
      const reports = entry['piReports']
      const piReports =
        reports && typeof reports === 'object'
          ? Object.fromEntries(
              Object.entries(reports)
                .filter(([, v]) => typeof v === 'string')
                .slice(0, 8),
            )
          : undefined
      const proposal = parseDreamPreview(entry['proposal'])
      return [
        [
          key,
          {
            owner: entry['owner'],
            piReports,
            enabled: entry['enabled'],
            ...(typeof entry['lastDay'] === 'string' ? { lastDay: entry['lastDay'] } : {}),
            ...(typeof entry['lastJob'] === 'string' ? { lastJob: entry['lastJob'] } : {}),
            ...(proposal ? { proposal } : {}),
          } satisfies DreamEntry,
        ],
      ]
    }),
  )
}

const keyOf = (remote: string, path: string): string => `${remote}\0${path}`
const ownerPath = '.holi/.dream-owner'
const diskOwner = async (root: string): Promise<string | null> => {
  const path = await exactPath(root, ownerPath)
  if (path === null) return null
  const kind = await lstat(path).then(
    (info) => info.isFile() && !info.isSymbolicLink(),
    (error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return null
      throw error
    },
  )
  if (kind === null) return null
  if (!kind) return '\0occupied'
  const handle = await open(path, 'r').catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return null
    throw error
  })
  if (handle === null) return null
  try {
    const buffer = Buffer.alloc(129)
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0)
    if (bytesRead > 128) return '\0occupied'
    const owner = buffer.subarray(0, bytesRead).toString('utf8').trim()
    return owner.length > 0 && owner.length <= 64 ? owner : '\0occupied'
  } finally {
    await handle.close()
  }
}

async function createOwner(root: string, owner: string): Promise<boolean> {
  const parent = await exactPath(root, '.holi')
  if (parent === null) throw new Error('The Holi folder is not a real folder.')
  const path = join(parent, '.dream-owner')
  try {
    const file = await open(path, 'wx', 0o600)
    try {
      await file.writeFile(`${owner}\n`, 'utf8')
      await file.sync()
    } finally {
      await file.close()
    }
    return true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') return false
    throw error
  }
}

async function removeOwner(root: string, expected: string): Promise<boolean> {
  const exact = await exactPath(root, ownerPath)
  if (exact === null) return false
  if ((await diskOwner(root)) !== expected) return false
  await unlink(exact)
  return true
}

export type DreamState = {
  enabled: boolean
  proposal: (DreamPreview & { id: string }) | null
  blocked: boolean
}

export function createDreams(input: {
  ctx: PluginCtx
  holis: Holis
  file: string
  now?: () => Date
}) {
  const store = jsonFileStore<DreamFile>(resolve(input.file), parse, { mode: 0o600 })
  const signal = input.ctx.activationSignal
  const prefix = input.ctx.remote + '\0'
  const localEntries = async () =>
    Object.entries(await store.read()).filter(([key]) => key.startsWith(prefix))
  const controllers = new Map<string, AbortController>()
  let idleWork: Promise<void> | null = null
  const proposalId = (preview: DreamPreview): string =>
    createHash('sha256').update(JSON.stringify(preview)).digest('hex')
  let stopped = false
  const active = () => !stopped && !signal.aborted
  const readEntry = async (key: string) => (await store.read())[key]
  const update = (key: string, change: (entry: DreamEntry | undefined) => DreamEntry | undefined) =>
    store.update(
      (all) => {
        const next = { ...all }
        const entry = change(all[key])
        if (entry === undefined) delete next[key]
        else next[key] = entry
        return next
      },
      active,
      active,
    )

  const state = async (remote: string, holi: string): Promise<DreamState> => {
    const summary = await input.holis
      .list({ remote, root: input.ctx.root })
      .then((all) => all.find((h) => h.path === holi))
    if (!summary) throw new Error('This Holi is no longer here.')
    const entry = await readEntry(keyOf(remote, holi))
    const owner = await diskOwner(input.ctx.root)
    const owned = owner !== null && entry?.owner === owner && entry.enabled
    const blocked =
      owner !== null &&
      !(await localEntries()).some(([, other]) => other.owner === owner && other.enabled)
    return {
      enabled: owned,
      proposal:
        owned && entry?.proposal ? { ...entry.proposal, id: proposalId(entry.proposal) } : null,
      blocked,
    }
  }

  const enable = async (remote: string, holi: string): Promise<DreamState> => {
    if (!active()) throw new Error('Holi is stopping.')
    const summary = await input.holis
      .list({ remote, root: input.ctx.root })
      .then((all) => all.find((h) => h.path === holi))
    if (!summary) throw new Error('This Holi is no longer here.')
    const key = keyOf(remote, holi)
    if (
      !summary.folder ||
      summary.status !== 'approved' ||
      !['pi', 'claude'].includes(summary.provider ?? '')
    )
      throw new Error('Approve a folder Holi using Claude Code or Pi first.')
    const prior = await readEntry(key)
    const existing = await diskOwner(input.ctx.root)
    if (
      existing !== null &&
      !(await localEntries()).some(([, entry]) => entry.enabled && entry.owner === existing)
    )
      throw new Error('Another machine owns this vault’s daily memory review.')
    if (prior?.enabled && prior.owner === existing) return state(remote, holi)
    const latest = summary.jobs?.[0] ?? summary.runs[0]?.jobId
    const owner = existing ?? randomUUID()
    if (existing === null && !(await createOwner(input.ctx.root, owner)))
      throw new Error(
        'Another machine claimed this vault. Review its settings before trying again.',
      )
    try {
      await update(key, () => ({
        owner,
        enabled: true,
        ...(prior?.lastDay ? { lastDay: prior.lastDay } : {}),
        ...(latest ? { lastJob: latest } : {}),
      }))
    } catch (error) {
      if (existing === null) await removeOwner(input.ctx.root, owner).catch(() => false)
      throw error
    }
    return state(remote, holi)
  }

  const disable = async (remote: string, holi: string): Promise<DreamState> => {
    controllers.get(keyOf(remote, holi))?.abort()
    const summary = await input.holis
      .list({ remote, root: input.ctx.root })
      .then((all) => all.find((h) => h.path === holi))
    if (!summary) throw new Error('This Holi is no longer here.')
    const key = keyOf(remote, holi)
    const entry = await readEntry(key)
    if (!entry) return { enabled: false, proposal: null, blocked: false }
    await update(
      key,
      (old) => old && { ...old, enabled: false, proposal: undefined, piReports: undefined },
    )
    if (!(await localEntries()).some(([, other]) => other.owner === entry.owner && other.enabled))
      await removeOwner(input.ctx.root, entry.owner)
    return { enabled: false, proposal: null, blocked: false }
  }

  const drop = async (remote: string, holi: string, id: string): Promise<DreamState> => {
    const key = keyOf(remote, holi)
    const entry = await readEntry(key)
    if (!entry?.proposal || proposalId(entry.proposal) !== id)
      throw new Error('This proposal is no longer available.')
    await update(key, (old) => old && { ...old, proposal: undefined })
    return state(remote, holi)
  }

  const apply = async (remote: string, holi: string, id: string): Promise<DreamState> => {
    if (!active()) throw new Error('Holi is stopping.')
    const summary = await input.holis
      .list({ remote, root: input.ctx.root })
      .then((all) => all.find((h) => h.path === holi))
    if (!summary) throw new Error('This Holi is no longer here.')
    const key = keyOf(remote, holi)
    const entry = await readEntry(key)
    if (
      summary.status !== 'approved' ||
      !summary.folder ||
      !['pi', 'claude'].includes(summary.provider ?? '') ||
      !entry?.proposal ||
      proposalId(entry.proposal) !== id ||
      !entry.enabled ||
      (await diskOwner(input.ctx.root)) !== entry.owner
    )
      throw new Error('This proposal is no longer available on this machine.')
    const current = await dreamInput(input.ctx.root, summary.dir)
    if (current.memory !== entry.proposal.before)
      throw new Error('Memory changed. Review a new proposal first.')
    await applyDream(input.ctx.root, summary.dir, entry.proposal)
    await update(key, (old) => old && { ...old, proposal: undefined })
    return state(remote, holi)
  }

  const reconcile = async (): Promise<void> => {
    if (!active()) return
    if (!(await localEntries()).length) return
    const paths = new Set(
      (await input.holis.list({ remote: input.ctx.remote, root: input.ctx.root })).map(
        (holi) => holi.path,
      ),
    )
    for (const [key, controller] of controllers) {
      const path = key.slice(key.indexOf('\0') + 1)
      if (!paths.has(path)) controller.abort()
    }
    const entries = await localEntries()
    const owners = new Set<string>()
    for (const [key, entry] of entries) {
      const path = key.slice(key.indexOf('\0') + 1)
      if (!paths.has(path)) {
        owners.add(entry.owner)
        await update(key, () => undefined)
      }
    }
    const remaining = await store.read()
    for (const owner of owners) {
      if (!Object.values(remaining).some((entry) => entry.enabled && entry.owner === owner))
        await removeOwner(input.ctx.root, owner)
    }
  }

  const capturePi = async (path: string, job: string): Promise<void> => {
    const key = keyOf(input.ctx.remote, path)
    const entry = await readEntry(key)
    if (
      !active() ||
      !entry?.enabled ||
      entry.piReports?.[job] ||
      (await diskOwner(input.ctx.root)) !== entry.owner
    )
      return
    const result = (await input.ctx.call('agent.reply', { session: job, firstTurn: true })) as {
      output: string | null
    }
    if (!result.output) return
    const report = redactSecrets(result.output).slice(0, 4096)
    await update(key, (old) =>
      old?.enabled && old.owner === entry.owner
        ? {
            ...old,
            piReports: {
              [job]: report,
              ...Object.fromEntries(Object.entries(old.piReports ?? {}).slice(0, 7)),
            },
          }
        : old,
    )
  }

  const idle = async (): Promise<void> => {
    if (idleWork) return idleWork
    idleWork = runIdle()
    try {
      await idleWork
    } finally {
      idleWork = null
    }
  }

  const runIdle = async (): Promise<void> => {
    if (!active()) return
    if (!(await localEntries()).some(([, entry]) => entry.enabled)) return
    const day = memoryDate(input.now?.() ?? new Date())
    for (const summary of await input.holis.list({
      remote: input.ctx.remote,
      root: input.ctx.root,
    })) {
      if (
        !active() ||
        summary.status !== 'approved' ||
        !summary.folder ||
        !summary.provider ||
        !['pi', 'claude'].includes(summary.provider)
      )
        continue
      const key = keyOf(input.ctx.remote, summary.path)
      const entry = await readEntry(key)
      if (!entry?.enabled || entry.lastDay === day || entry.proposal) continue
      if ((await diskOwner(input.ctx.root)) !== entry.owner) continue
      const jobs = [...new Set([...(summary.jobs ?? []), ...summary.runs.map((r) => r.jobId)])]
      const boundary = entry.lastJob ? jobs.indexOf(entry.lastJob) : -1
      if (!jobs.length || boundary === 0) continue
      const controller = new AbortController()
      controllers.set(key, controller)
      await (async () => {
        const cancel = () => controller.abort()
        signal.addEventListener('abort', cancel, { once: true })
        try {
          const statuses = await Promise.all(
            jobs.map(async (id) => {
              try {
                return (await input.ctx.call('agent.runStatus', {
                  id,
                })) as import('../../../main/plugin-api').AgentRunStatus
              } catch {
                return { kind: 'unknown' as const }
              }
            }),
          )
          if (
            !active() ||
            statuses.some(
              (status) =>
                status.kind === 'unknown' ||
                (status.kind === 'live' && status.session.state !== 'idle'),
            )
          )
            return
          const reports: string[] = []
          for (const [i, id] of jobs.slice(0, boundary < 0 ? jobs.length : boundary).entries()) {
            const status = statuses[i]!
            if (
              status.kind === 'unknown' ||
              (status.kind === 'live' && status.session.state !== 'idle') ||
              (status.kind === 'gone'
                ? status.outcome === 'failed'
                : status.session.provider !== summary.provider ||
                  status.session.outcome === 'failed' ||
                  status.session.outcome === 'aborted')
            )
              continue
            const run = summary.runs.find((r) => r.jobId === id)
            if (run?.failure || run?.stopped) continue
            if (run?.provider !== undefined && run.provider !== summary.provider) continue
            if (run?.report) reports.push(run.report.text)
            else if (summary.provider === 'pi' && entry.piReports?.[id])
              reports.push(entry.piReports[id]!)
            else {
              const result = await input.ctx
                .call('agent.reply', { session: id, firstTurn: true })
                .then((value) => value as { output: string | null; outcome?: string })
                .catch(() => null)
              if (
                result?.output &&
                (result.outcome === 'completed' ||
                  (!result.outcome &&
                    status.kind === 'live' &&
                    status.session.outcome === 'completed'))
              )
                reports.push(result.output)
            }
            if (reports.length === 8) break
          }
          if (!reports.length || !active() || controller.signal.aborted) return
          const current = await readEntry(key)
          if (
            !current?.enabled ||
            current.owner !== entry.owner ||
            current.lastDay === day ||
            current.proposal
          )
            return
          const source = await dreamInput(input.ctx.root, summary.dir)
          const fresh = (
            await input.holis.list({ remote: input.ctx.remote, root: input.ctx.root })
          ).find((h) => h.path === summary.path)
          if (
            fresh?.status !== 'approved' ||
            fresh.fingerprint !== summary.fingerprint ||
            fresh.provider !== summary.provider ||
            fresh.jobs?.[0] !== summary.jobs?.[0] ||
            (await diskOwner(input.ctx.root)) !== entry.owner
          )
            return
          const admitted = await update(key, (old) =>
            old && old.enabled && old.owner === entry.owner && old.lastDay !== day && !old.proposal
              ? { ...old, lastDay: day, lastJob: jobs[0] }
              : old,
          )
          if (
            admitted[key]?.owner !== entry.owner ||
            admitted[key]?.lastDay !== day ||
            admitted[key]?.lastJob !== jobs[0]
          )
            return
          const reply = await dreamAgent(input.ctx, {
            name: summary.name,
            provider: summary.provider as AgentProviderId,
            ...(summary.model === undefined ||
            (summary.provider === 'pi' && !summary.model.includes('/'))
              ? {}
              : { model: summary.model }),
            memory: source.memory,
            archive: source.archive,
            reports,
            signal: controller.signal,
          })
          if (
            !active() ||
            controller.signal.aborted ||
            (await diskOwner(input.ctx.root)) !== entry.owner
          )
            return
          const preview = previewDream(source.memory, reply, day)
          if (preview === null) {
            return
          }
          await update(key, (old) =>
            old && old.enabled && old.owner === entry.owner ? { ...old, proposal: preview } : old,
          )
          input.ctx.emit(input.ctx.remote, 'holis', null)
        } catch (error) {
          if (active() && !controller.signal.aborted)
            input.ctx.log('warn', `Daily memory review did not finish: ${String(error)}`)
        } finally {
          signal.removeEventListener('abort', cancel)
          if (controllers.get(key) === controller) controllers.delete(key)
        }
      })()
    }
  }

  const stop = async (): Promise<void> => {
    stopped = true
    for (const controller of controllers.values()) controller.abort()
    await idleWork
  }

  return { state, enable, disable, apply, drop, idle, reconcile, capturePi, stop }
}
