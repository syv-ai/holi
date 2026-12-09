/**
 * Bringing up a Dash task's dev preview (docs/features/radar.md, Workflows):
 * the services it needs, each started in Dash only when Dash does not run
 * it, and only when its port is free; then, before anything opens, each
 * confirmed running and answering. When in doubt nothing is started and
 * nothing opens: a port somebody else holds, a service that stopped, one
 * that never answered, each is a refusal in words, with what Radar could
 * find out (who holds the port, the service's last lines). Radar never
 * stops a process: the person does.
 *
 * No `electron` import: this runs under plain Node in the tests.
 */
import { relative, isAbsolute, sep } from 'node:path'
import type { Evidence } from '../shared/workflow'
import type { PortHolder, PortProbe } from './ports'
import { FlowRefusal } from './flow-refusal'
import type { FlowWorld } from './workflows'

type Service = NonNullable<Evidence['services']>[number]

/** How long started services have to come up, and how often they are
 *  looked at meanwhile. */
const UP_WITHIN_MS = 20_000
const LOOK_EVERY_MS = 500

/** How many of a service's last lines a refusal shows. */
const OUTPUT_LINES = 15

/** Reads in a row that find a started service not running before it
 *  counts as stopped: Dash may not say so the moment it starts one. */
const STOPPED_AFTER = 2

export interface PreviewDeps {
  flows: Pick<FlowWorld, 'services' | 'startService' | 'serviceOutput' | 'taskPath'>
  ports: PortProbe
  now(): number
  sleep(ms: number): Promise<void>
}

/** What starting the preview's services needs: Dash, and this machine's
 *  ports. */
type StartDeps = Pick<PreviewDeps, 'ports'> & {
  flows: Pick<PreviewDeps['flows'], 'startService' | 'taskPath'>
}

/** A port the preview needs that somebody else holds. */
interface Taken {
  service: Service
  port: number
  holder: PortHolder | null
  /** Dash runs the service, but another process has its port. */
  dashRuns: boolean
}

/** A folder for the person: a long one by its last three parts. */
function folderOf(path: string): string {
  const parts = path.split('/').filter((p) => p !== '')
  return parts.length <= 3 ? path : `…/${parts.slice(-3).join('/')}`
}

const inside = (path: string, root: string): boolean => {
  const rel = relative(root, path)
  return rel === '' || (!rel.startsWith(`..${sep}`) && rel !== '..' && !isAbsolute(rel))
}

const heldBy = (h: PortHolder): string =>
  `Held by ${h.command ?? 'a process'}${h.cwd === undefined ? '' : ` in ${folderOf(h.cwd)}`} (pid ${h.pid}).`

const named = (t: Taken): string => `${t.port} (${t.service.label})`

/** The refusal for ports somebody else holds: the first line says which,
 *  the rest who holds each and what to do. */
function takenText(taken: readonly Taken[]): string {
  const all = taken.map(named)
  const which =
    all.length === 1
      ? `Port ${all[0]} is`
      : `Ports ${all.slice(0, -1).join(', ')} and ${all.at(-1)} are`
  const holders = taken.flatMap((t) =>
    t.holder === null ? [] : [`${taken.length === 1 ? '' : `${t.port}: `}${heldBy(t.holder)}`],
  )
  const restart = taken.filter((t) => t.dashRuns).map((t) => t.service.label)
  return [
    `${which} already in use by something Dash did not start.`,
    ...holders,
    restart.length === 0
      ? 'Stop it, then open the preview again.'
      : `Stop it, restart ${restart.join(' and ')} in Dash, then open the preview again.`,
  ].join('\n')
}

/** The ports among `needed` somebody else holds: one Dash does not run
 *  whose port answers or has a listener, or one Dash runs whose listener
 *  works in another folder than the task's worktree (Dash's start found
 *  the port taken). */
async function takenPorts(
  deps: StartDeps,
  task: string,
  needed: readonly Service[],
): Promise<Taken[]> {
  let path: Promise<string | undefined> | null = null
  const worktree = () => (path ??= deps.flows.taskPath(task).catch(() => undefined))
  const taken: Taken[] = []
  for (const service of needed) {
    const port = service.port
    if (port === undefined) continue
    const holder = await deps.ports.holder(port).catch(() => null)
    if (!service.running) {
      if (service.live || holder !== null || (await deps.ports.answers(port))) {
        taken.push({ service, port, holder, dashRuns: false })
      }
      continue
    }
    if (holder?.cwd === undefined) continue
    const root = await worktree()
    if (root !== undefined && !inside(holder.cwd, root)) {
      taken.push({ service, port, holder, dashRuns: true })
    }
  }
  return taken
}

/** A service's last lines, or null when Dash cannot give them (it gives
 *  none for a service it does not run). */
async function lastLines(deps: PreviewDeps, task: string, label: string): Promise<string | null> {
  try {
    const out = (await deps.flows.serviceOutput(task, label, OUTPUT_LINES)).trimEnd()
    if (out === '') return null
    return out.split('\n').slice(-OUTPUT_LINES).join('\n')
  } catch {
    return null
  }
}

/** The refusal for a service that did not come up: its first line says
 *  which, the rest why and its last lines when Dash has them. */
async function downText(
  deps: PreviewDeps,
  task: string,
  service: Service,
  why: 'stopped' | 'silent',
  started: boolean,
): Promise<string> {
  const lines = await lastLines(deps, task, service.label)
  const port = service.port === undefined ? '' : ` on port ${service.port}`
  const title = started
    ? `${service.label} did not start.`
    : why === 'stopped'
      ? `${service.label} stopped.`
      : `${service.label} does not answer${port}.`
  const tail = lines === null ? '' : ' Its last lines:'
  const reason =
    why === 'stopped'
      ? lines === null
        ? `Dash ${started ? 'started' : 'ran'} it, but it stopped: its tab in Dash says why.`
        : `Dash ${started ? 'started' : 'ran'} it, but it stopped.${tail}`
      : `Nothing answered${port} within ${UP_WITHIN_MS / 1000} seconds.${tail}`
  return [title, reason, ...(lines === null ? [] : [lines])].join('\n')
}

/**
 * Start `needed` (in order: the backends, then the frontend) for Dash task
 * `task`, each only when Dash does not run it. Every port is checked
 * before anything starts, so nothing is half-started. Says which it
 * started; throws a `FlowRefusal` whose first line says what is wrong.
 */
export async function startNeeded(
  deps: StartDeps,
  task: string,
  needed: readonly Service[],
): Promise<Set<string>> {
  const taken = await takenPorts(deps, task, needed)
  if (taken.length > 0) throw new FlowRefusal(takenText(taken))
  const started = new Set<string>()
  for (const service of needed) {
    if (service.running) continue
    await deps.flows.startService(task, service.label)
    started.add(service.label)
  }
  return started
}

/**
 * Bring up `needed` for Dash task `task`, from `services` as Dash listed
 * them a moment ago (`startNeeded`), then wait until Dash runs every one
 * and its port answers, a bounded while. Throws a `FlowRefusal` whose
 * first line says what is wrong.
 */
export async function bringUp(
  deps: PreviewDeps,
  task: string,
  services: readonly Service[],
  needed: readonly Service[],
): Promise<void> {
  const started = await startNeeded(deps, task, needed)
  const deadline = deps.now() + UP_WITHIN_MS
  const misses = new Map<string, number>()
  let list = started.size === 0 ? services : await deps.flows.services(task)
  for (let look = 0; ; look++) {
    let waiting: Service | undefined
    for (const want of needed) {
      const now = list.find((s) => s.label === want.label)
      if (now === undefined || !now.running) {
        const missed = (misses.get(want.label) ?? 0) + 1
        misses.set(want.label, missed)
        if (!started.has(want.label) || missed >= STOPPED_AFTER) {
          throw new FlowRefusal(
            await downText(deps, task, want, 'stopped', started.has(want.label)),
          )
        }
        waiting ??= want
        continue
      }
      misses.delete(want.label)
      const up = now.port === undefined || now.live || (await deps.ports.answers(now.port))
      if (!up) waiting ??= now
    }
    if (waiting === undefined) return
    if (deps.now() >= deadline || look * LOOK_EVERY_MS >= UP_WITHIN_MS) {
      throw new FlowRefusal(
        await downText(deps, task, waiting, 'silent', started.has(waiting.label)),
      )
    }
    await deps.sleep(LOOK_EVERY_MS)
    list = await deps.flows.services(task)
  }
}
