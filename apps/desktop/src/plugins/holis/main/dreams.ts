import { randomUUID } from 'node:crypto'
import { readFile, open, unlink, lstat } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { memoryDate, type AgentProviderId } from '@holi/shared'
import { exactPath } from '@holi/shared/path-safety-node'
import { jsonFileStore } from '../../../main/plugin-api'
import type { HoliRun, HoliSummary, Holis } from './holis'
import { dreamInput, previewDream, applyDream, type DreamPreview } from './dream-memory'
import { dreamAgent } from './dream-agent'
import type { PluginCtx } from '../../../main/plugin-api'

type DreamEntry = {
  owner: string
  enabled: boolean
  lastDay?: string
  lastJob?: string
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
      return [
        [
          key,
          {
            owner: entry['owner'],
            enabled: entry['enabled'],
            ...(typeof entry['lastDay'] === 'string' ? { lastDay: entry['lastDay'] } : {}),
            ...(typeof entry['lastJob'] === 'string' ? { lastJob: entry['lastJob'] } : {}),
            ...(isPreview(entry['proposal']) ? { proposal: entry['proposal'] } : {}),
          } satisfies DreamEntry,
        ],
      ]
    }),
  )
}

const isPreview = (raw: unknown): raw is DreamPreview =>
  typeof raw === 'object' &&
  raw !== null &&
  !Array.isArray(raw) &&
  typeof (raw as DreamPreview).before === 'string' &&
  typeof (raw as DreamPreview).after === 'string' &&
  Array.isArray((raw as DreamPreview).archived) &&
  (raw as DreamPreview).archived.every((line) => typeof line === 'string') &&
  typeof (raw as DreamPreview).reply === 'string' &&
  typeof (raw as DreamPreview).date === 'string'

const keyOf = (remote: string, path: string): string => `${remote}\0${path}`
const ownerPath = (dir: string): string => `${dir}/.dream-owner`
const diskOwner = async (root: string, dir: string): Promise<string | null> => {
  const parent = await exactPath(root, dir)
  if (parent === null) return null
  const path = join(parent, '.dream-owner')
  const kind = await lstat(path).then(
    (info) => info.isFile() && !info.isSymbolicLink(),
    (error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return null
      throw error
    },
  )
  if (kind === null) return null
  if (!kind) return '\\0occupied'
  const exact = await exactPath(root, ownerPath(dir))
  if (exact === null) return '\\0occupied'
  return readFile(exact, 'utf8').then(
    (text) => text.trim(),
    (error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return null
      throw error
    },
  )
}

async function createOwner(root: string, dir: string, owner: string): Promise<boolean> {
  const parent = await exactPath(root, dir)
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

async function removeOwner(root: string, dir: string, expected: string): Promise<boolean> {
  const exact = await exactPath(root, ownerPath(dir))
  if (exact === null) return false
  const text = await readFile(exact, 'utf8').catch(() => '')
  if (text.trim() !== expected) return false
  await unlink(exact)
  return true
}

export type DreamState = {
  enabled: boolean
  proposal: DreamPreview | null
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
  const running = new Set<string>()
  const controllers = new Map<string, AbortController>()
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
    const owner = await diskOwner(input.ctx.root, summary.dir)
    if (!entry) return { enabled: false, proposal: null, blocked: owner !== null }
    const owned = owner !== null && owner === entry.owner
    return {
      enabled: entry.enabled && owned,
      proposal: owned ? (entry.proposal ?? null) : null,
      blocked: owner !== null && !owned,
    }
  }

  const enable = async (remote: string, holi: string): Promise<DreamState> => {
    if (!active()) throw new Error('Holi is stopping.')
    const summary = await input.holis
      .list({ remote, root: input.ctx.root })
      .then((all) => all.find((h) => h.path === holi))
    if (!summary) throw new Error('This Holi is no longer here.')
    const key = keyOf(remote, holi)
    const prior = await readEntry(key)
    const existing = await diskOwner(input.ctx.root, summary.dir)
    if (prior && prior.owner === existing) {
      await update(key, (old) => old && { ...old, enabled: true })
      return state(remote, holi)
    }
    if (existing !== null) throw new Error('Another machine owns this Holi’s daily memory review.')
    const latest = summary.runs.find((run) => run.report && run.failure === undefined)
    const owner = randomUUID()
    if (!(await createOwner(input.ctx.root, summary.dir, owner)))
      throw new Error('Another machine claimed this Holi. Review its settings before trying again.')
    try {
      await update(key, () => ({
        owner,
        enabled: true,
        ...(latest ? { lastJob: latest.jobId } : {}),
      }))
    } catch (error) {
      await removeOwner(input.ctx.root, summary.dir, owner).catch(() => false)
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
    await update(key, (old) => old && { ...old, enabled: false })
    if (entry.proposal) await update(key, (old) => old && { ...old, proposal: undefined })
    await removeOwner(input.ctx.root, summary.dir, entry.owner)
    return { enabled: false, proposal: null, blocked: false }
  }

  const drop = async (remote: string, holi: string): Promise<DreamState> => {
    const key = keyOf(remote, holi)
    await update(key, (old) => old && { ...old, proposal: undefined })
    return state(remote, holi)
  }

  const apply = async (remote: string, holi: string): Promise<DreamState> => {
    if (!active()) throw new Error('Holi is stopping.')
    const summary = await input.holis
      .list({ remote, root: input.ctx.root })
      .then((all) => all.find((h) => h.path === holi))
    if (!summary) throw new Error('This Holi is no longer here.')
    const key = keyOf(remote, holi)
    const entry = await readEntry(key)
    if (
      !entry?.proposal ||
      !entry.enabled ||
      (await diskOwner(input.ctx.root, summary.dir)) !== entry.owner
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
    const paths = new Set(
      (await input.holis.list({ remote: input.ctx.remote, root: input.ctx.root })).map(
        (holi) => holi.path,
      ),
    )
    for (const [key, controller] of controllers) {
      const path = key.slice(key.indexOf('\0') + 1)
      if (!paths.has(path)) controller.abort()
    }
  }

  const idle = async (): Promise<void> => {
    if (!active()) return
    const day = memoryDate(input.now?.() ?? new Date())
    for (const summary of await input.holis.list({
      remote: input.ctx.remote,
      root: input.ctx.root,
    })) {
      if (
        !active() ||
        summary.status !== 'approved' ||
        !summary.provider ||
        !['pi', 'claude'].includes(summary.provider)
      )
        continue
      const key = keyOf(input.ctx.remote, summary.path)
      if (running.has(key)) continue
      const entry = await readEntry(key)
      if (!entry?.enabled || entry.lastDay === day || entry.proposal) continue
      if ((await diskOwner(input.ctx.root, summary.dir)) !== entry.owner) continue
      const run = summary.runs.find(
        (r: HoliRun) => r.jobId !== entry.lastJob && r.report && r.failure === undefined,
      )
      if (!run?.report) continue
      running.add(key)
      const controller = new AbortController()
      controllers.set(key, controller)
      void (async () => {
        const cancel = () => controller.abort()
        signal.addEventListener('abort', cancel, { once: true })
        try {
          const status = (await input.ctx.call('agent.runStatus', {
            id: run.jobId,
          })) as import('../../../main/plugin-api').AgentRunStatus
          if (
            !active() ||
            (status.kind !== 'gone' &&
              !(
                status.kind === 'live' &&
                status.session.state === 'idle' &&
                status.session.outcome === 'completed'
              ))
          )
            return
          if (status.kind === 'gone') return
          const result = (await input.ctx.call('agent.reply', {
            session: run.jobId,
            firstTurn: true,
          })) as { output: string | null; outcome?: 'completed' | 'failed'; error?: string }
          if ((result.outcome ?? status.session.outcome) !== 'completed') return
          const current = await readEntry(key)
          if (
            !current?.enabled ||
            current.owner !== entry.owner ||
            current.lastDay === day ||
            current.proposal
          )
            return
          const source = await dreamInput(input.ctx.root, summary.dir)
          const reports = summary.runs
            .filter((r: HoliRun) => r.report && r.failure === undefined)
            .slice(0, 8)
            .map((r: HoliRun) =>
              r.jobId === run.jobId ? (result.output ?? r.report!.text) : r.report!.text,
            )
          const reply = await dreamAgent(input.ctx, {
            name: summary.name,
            provider: summary.provider as AgentProviderId,
            ...(summary.model === undefined ? {} : { model: summary.model }),
            memory: source.memory,
            archive: source.archive,
            reports,
            signal: controller.signal,
          })
          if (
            !active() ||
            controller.signal.aborted ||
            (await diskOwner(input.ctx.root, summary.dir)) !== entry.owner
          )
            return
          const preview = previewDream(source.memory, reply, day)
          if (preview === null) {
            await update(key, (old) =>
              old && old.owner === entry.owner ? { ...old, lastDay: day, lastJob: run.jobId } : old,
            )
            return
          }
          await update(key, (old) =>
            old && old.enabled && old.owner === entry.owner
              ? { ...old, lastDay: day, lastJob: run.jobId, proposal: preview }
              : old,
          )
          input.ctx.emit(input.ctx.remote, 'holis', null)
        } catch (error) {
          if (active() && !controller.signal.aborted)
            input.ctx.log('warn', `Daily memory review did not finish: ${String(error)}`)
        } finally {
          signal.removeEventListener('abort', cancel)
          if (controllers.get(key) === controller) controllers.delete(key)
          running.delete(key)
        }
      })()
    }
  }

  const stop = async (): Promise<void> => {
    stopped = true
    for (const controller of controllers.values()) controller.abort()
    while (running.size) await new Promise((resolveWait) => setTimeout(resolveWait, 10))
  }

  return { state, enable, disable, apply, drop, idle, reconcile, stop }
}
