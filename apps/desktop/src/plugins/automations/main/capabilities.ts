import {
  oneLine,
  parseTriggers,
  quoteExactIdentifier,
  quoteIdentifier,
  triggerYaml,
  type ScheduleDraft,
  type Trigger,
} from '@holi/shared'
import {
  cap,
  CapabilityError,
  noParams,
  optionalStringParam,
  paramsObject,
  stringParam,
  type CapabilityContext,
} from '../../../main/plugin-api'
import type { RunRecord, ScheduleList, Scheduler, ScheduleSummary } from './scheduler'

export const SCHEDULE_NAMESPACES = ['schedules'] as const

export interface ScheduleCapabilitiesDeps {
  scheduler: Pick<
    Scheduler,
    'list' | 'enable' | 'disable' | 'run' | 'save' | 'remove' | 'runsStopping' | 'runsStopped'
  >
}

const texts = (raw: unknown, key: string): string[] => {
  if (raw === undefined || raw === null) return []
  if (!Array.isArray(raw) || raw.some((r) => typeof r !== 'string')) {
    throw new CapabilityError('BAD_REQUEST', `${key} must be a list of text`)
  }
  return raw as string[]
}

function draftParam(raw: unknown): ScheduleDraft {
  const p = paramsObject(raw)
  const holi = optionalStringParam(p, 'holi')
  const model = optionalStringParam(p, 'model')
  const catchUp = p['catchUpMinutes']
  if (catchUp !== undefined && catchUp !== null && (typeof catchUp !== 'number' || catchUp < 0)) {
    throw new CapabilityError('BAD_REQUEST', 'catchUpMinutes must be a number of minutes')
  }
  let on: Trigger[] | undefined
  if (Array.isArray(p['on'])) {
    if (p['on'].length === 0) on = []
    else {
      const parsed = parseTriggers(
        p['on'].map((item: unknown) =>
          item !== null && typeof item === 'object' ? triggerYaml(item as Trigger) : item,
        ),
      )
      if (!parsed.ok) throw new CapabilityError('BAD_REQUEST', parsed.error)
      on = parsed.triggers
    }
  } else if (p['on'] !== undefined) {
    throw new CapabilityError('BAD_REQUEST', 'on must be a list of triggers')
  }
  return {
    ...(on === undefined ? {} : { on }),
    name: stringParam(p, 'name'),
    crons: texts(p['crons'], 'crons'),
    prompt: stringParam(p, 'prompt'),
    allow: texts(p['allow'], 'allow'),
    ...(holi === undefined ? {} : { holi }),
    ...(model === undefined ? {} : { model }),
    ...(typeof catchUp === 'number' ? { catchUpMinutes: catchUp } : {}),
  }
}

const refParams = (raw: unknown): { schedule: string } => ({
  schedule: stringParam(paramsObject(raw), 'schedule'),
})

const vaultOf = (ctx: CapabilityContext) => ({ remote: ctx.remote, root: ctx.root })

function short(iso: string | undefined): string {
  if (iso === undefined) return '-'
  const d = new Date(iso)
  const pad = (n: number): string => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

const line = (s: ScheduleSummary): string =>
  [
    s.status,
    quoteExactIdentifier(s.slug),
    quoteIdentifier(s.name),
    JSON.stringify(oneLine(s.error ?? s.when ?? '')),
    `next ${short(s.nextRun)}`,
    `last ${short(s.lastRun)}`,
  ].join('\t')

export const scheduleCapabilities = (deps: ScheduleCapabilitiesDeps) => ({
  'schedules.list': cap({
    doors: ['ui', 'cli'],
    cli: { args: [], summary: "the vault's scheduled agents, and whether each runs here" },
    params: noParams,
    run: (ctx): Promise<ScheduleList> => deps.scheduler.list(vaultOf(ctx)),
    text: (all) =>
      'fault' in all
        ? `No automation runs: ${all.message}`
        : all.schedules.length === 0
          ? 'No schedules: a schedule is a .holi/schedules/<name>.local.md file.'
          : all.schedules.map(line).join('\n'),
  }),

  'schedules.enable': cap({
    doors: ['ui'],
    params: (raw) => {
      const p = paramsObject(raw)
      return { schedule: stringParam(p, 'schedule'), fingerprint: stringParam(p, 'fingerprint') }
    },
    run: (ctx, { schedule, fingerprint }): Promise<ScheduleSummary> =>
      deps.scheduler.enable(vaultOf(ctx), schedule, fingerprint),
  }),

  'schedules.save': cap({
    doors: ['ui'],
    writes: true,
    params: (raw) => {
      const p = paramsObject(raw)
      const path = optionalStringParam(p, 'path')
      const revision = optionalStringParam(p, 'revision')
      if (path !== undefined && revision === undefined)
        throw new CapabilityError('BAD_REQUEST', 'Read the automation again before saving it.')
      return {
        draft: draftParam(p['draft']),
        ...(path === undefined ? {} : { path }),
        ...(revision === undefined ? {} : { revision }),
      }
    },
    run: (ctx, { draft, path, revision }): Promise<ScheduleSummary> =>
      deps.scheduler.save(vaultOf(ctx), draft, path, revision),
  }),

  'schedules.remove': cap({
    doors: ['ui'],
    writes: true,
    params: refParams,
    run: async (ctx, { schedule }): Promise<{ ok: true }> => {
      await deps.scheduler.remove(vaultOf(ctx), schedule)
      return { ok: true }
    },
  }),

  'schedules.runsStopping': cap({
    doors: ['ui'],
    params: (raw) => ({ jobs: texts(paramsObject(raw)['jobs'], 'jobs') }),
    run: async (_ctx, { jobs }): Promise<{ ok: true }> => {
      await deps.scheduler.runsStopping(jobs)
      return { ok: true }
    },
  }),

  'schedules.runsStopped': cap({
    doors: ['ui'],
    params: (raw) => {
      const p = paramsObject(raw)
      return {
        jobs: texts(p['jobs'], 'jobs'),
        stopped: texts(p['stopped'], 'stopped'),
        holi: stringParam(p, 'holi'),
      }
    },
    run: async (ctx, args): Promise<{ ok: true }> => {
      await deps.scheduler.runsStopped(vaultOf(ctx), args)
      return { ok: true }
    },
  }),

  'schedules.disable': cap({
    doors: ['ui', 'cli'],
    cli: { args: ['schedule'], summary: 'turn a schedule off on this machine' },
    params: refParams,
    run: (ctx, { schedule }): Promise<ScheduleSummary> =>
      deps.scheduler.disable(vaultOf(ctx), schedule),
    text: (s) => `${line(s)}\n`,
  }),

  'schedules.run': cap({
    doors: ['ui', 'cli'],
    cli: { args: ['schedule'], summary: 'start a run of a schedule that is on, now' },
    params: refParams,
    run: async (ctx, { schedule }): Promise<RunRecord> => {
      const record = await deps.scheduler.run(vaultOf(ctx), schedule, ctx.door)
      if (record.outcome === 'failed') {
        throw new CapabilityError('UNAVAILABLE', record.message ?? 'The run did not start.')
      }
      return record
    },
    text: (r) =>
      r.outcome === 'started' ? `started session ${r.jobId}` : `skipped: ${r.message ?? ''}`,
  }),
})
