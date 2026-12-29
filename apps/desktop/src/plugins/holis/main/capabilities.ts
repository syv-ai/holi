import {
  holiMascotOf,
  isAgentId,
  type AgentProviderId,
  type HoliDraft,
  type HoliMascot,
  type MemoryHit,
  type VaultRun,
} from '@holi/shared'
import {
  cap,
  CapabilityError,
  flagParam,
  noParams,
  optionalStringParam,
  paramsObject,
  stringParam,
  type CapabilityContext,
} from '../../../main/plugin-api'
import type { HoliContext, HoliEdits, HoliRun, HoliRunArgs, Holis, HoliSummary } from './holis'
import {
  forget,
  readFiles,
  recall,
  remember,
  revise,
  saveFile,
  search,
  type HoliFiles,
  type MemoryWrite,
} from './memory'

export const HOLI_NAMESPACES = ['holis'] as const

export interface HoliCapabilitiesDeps {
  holis: Holis
  dreams?: {
    state(remote: string, holi: string): Promise<import('./dreams').DreamState>
    enable(remote: string, holi: string): Promise<import('./dreams').DreamState>
    disable(remote: string, holi: string): Promise<import('./dreams').DreamState>
    apply(remote: string, holi: string, id: string): Promise<import('./dreams').DreamState>
    drop(remote: string, holi: string, id: string): Promise<import('./dreams').DreamState>
  }
  vaultRun(provider: AgentProviderId): Promise<VaultRun | null>
  changed(remote: string): void
  now?: () => Date
}

const vaultOf = (ctx: CapabilityContext) => ({ remote: ctx.remote, root: ctx.root })

const line = (s: HoliSummary): string =>
  [
    s.status,
    s.id,
    s.name,
    s.error ?? ((s.accepts ?? []).length === 0 ? 'any document' : (s.accepts ?? []).join(', ')),
  ].join('\t')

const strings = (raw: unknown, key: string): string[] | undefined => {
  if (raw === undefined) return undefined
  if (!Array.isArray(raw) || raw.some((r) => typeof r !== 'string')) {
    throw new CapabilityError('BAD_REQUEST', `${key} must be a list of text`)
  }
  return raw as string[]
}

const mascotParam = (v: unknown): HoliMascot | undefined => {
  if (v === undefined || v === null || v === '') return undefined
  const mascot = holiMascotOf(v)
  if (mascot === undefined) throw new CapabilityError('BAD_REQUEST', 'unknown mascot')
  return mascot
}

function draftParam(raw: unknown): Partial<HoliDraft> {
  const p = raw === undefined ? {} : paramsObject(raw)
  const out: Partial<HoliDraft> = {}
  const mascot = mascotParam(p['mascot'])
  if (mascot !== undefined) out.mascot = mascot
  for (const key of ['name', 'color', 'description', 'model', 'soul'] as const) {
    const v = optionalStringParam(p, key)
    if (v !== undefined) out[key] = v
  }
  const accepts = strings(p['accepts'], 'accepts')
  const allow = strings(p['allow'], 'allow')
  if (accepts !== undefined) out.accepts = accepts
  if (allow !== undefined) out.allow = allow
  return out
}

function editsParam(raw: unknown): { holi: string; edits: HoliEdits; revision?: string } {
  const p = paramsObject(raw)
  const revision = optionalStringParam(p, 'revision')
  if (revision === undefined)
    throw new CapabilityError('BAD_REQUEST', 'Read the Holi again before saving it.')
  const e = paramsObject(p['edits'])
  const edits: HoliEdits = {}
  if ('name' in e) edits.name = optionalStringParam(e, 'name') ?? ''
  if ('mascot' in e) {
    const mascot = mascotParam(e['mascot'])
    if (mascot !== undefined) edits.mascot = mascot
  }
  if ('color' in e) {
    const color = optionalStringParam(e, 'color')
    if (color !== undefined) edits.color = color
  }
  if ('description' in e) edits.description = optionalStringParam(e, 'description') ?? ''
  if ('model' in e) edits.model = optionalStringParam(e, 'model') ?? null
  if ('accepts' in e) edits.accepts = strings(e['accepts'], 'accepts') ?? []
  if ('allow' in e) edits.allow = strings(e['allow'], 'allow') ?? []
  return { holi: stringParam(p, 'holi'), edits, revision }
}

const callingJob = (raw: Record<string, unknown>): string | null =>
  optionalStringParam(raw, 'job') ?? null

function runParam(raw: unknown): { holi: string; args: HoliRunArgs } {
  const p = paramsObject(raw)
  const provider = stringParam(p, 'provider')
  if (!isAgentId(provider)) throw new CapabilityError('BAD_REQUEST', 'unknown provider')
  const model = optionalStringParam(p, 'model')
  return {
    holi: stringParam(p, 'holi'),
    args: {
      approval: stringParam(p, 'approval'),
      provider,
      name: stringParam(p, 'name'),
      prompt: stringParam(p, 'prompt'),
      allow: strings(p['allow'], 'allow') ?? [],
      ...(model === undefined ? {} : { model }),
    },
  }
}

const hitLine = (h: MemoryHit): string => `${h.file}\t${h.line}`

const REDACTED_NEXT =
  'What looked like a credential in your fact was replaced before the line was saved. If it was none, say it another way with revise.'

const OVER_BUDGET =
  'MEMORY.md is over its budget, so a run loads only the newest lines that fit. This command archived nothing. When lines without a date hold it there, a person shortens it.'

const memoryWriteLines = ({ said, redacted, more, rephrase, overBudget }: MemoryWrite): string =>
  [
    said,
    ...(overBudget ? [OVER_BUDGET] : []),
    ...redacted.map((r) => ['redacted', r.given ? 'given' : 'older', r.file, r.line].join('\t')),
    ...(more > 0 ? [`redacted\tmore\t${more}`] : []),
    ...(rephrase === null
      ? []
      : [
          rephrase.topic === null
            ? REDACTED_NEXT
            : `${REDACTED_NEXT} Add --topic "${rephrase.topic}".`,
        ]),
  ].join('\n')

export const holiCapabilities = (deps: HoliCapabilitiesDeps) => {
  const now = deps.now ?? (() => new Date())
  const dreams = () => {
    if (deps.dreams === undefined) {
      throw new CapabilityError('UNAVAILABLE', 'daily memory review is unavailable')
    }
    return deps.dreams
  }
  const runOn = (provider: AgentProviderId | undefined): Promise<Pick<HoliSummary, 'agentRun'>> =>
    provider === undefined
      ? Promise.resolve({})
      : deps.vaultRun(provider).then(
          (agentRun) => ({ agentRun }),
          () => ({}),
        )
  const shown = async (summary: HoliSummary): Promise<HoliSummary> => ({
    ...summary,
    ...(await runOn(summary.provider)),
  })
  return {
    'holis.list': cap({
      doors: ['ui', 'cli'],
      cli: { args: [], summary: "the vault's Holis, and whether each is approved here" },
      params: noParams,
      run: async (ctx): Promise<HoliSummary[]> => {
        const all = await deps.holis.list(vaultOf(ctx))
        const first = all[0]
        if (first === undefined) return all
        const run = await runOn(first.provider)
        return all.map((summary) => ({ ...summary, ...run }))
      },
      text: (all: HoliSummary[]) =>
        all.length === 0 ? 'No Holis in .holi/holis/.' : all.map(line).join('\n'),
    }),

    'holis.approve': cap({
      doors: ['ui'],
      params: (raw) => {
        const p = paramsObject(raw)
        return { holi: stringParam(p, 'holi'), fingerprint: stringParam(p, 'fingerprint') }
      },
      run: async (ctx, { holi, fingerprint }): Promise<HoliSummary> =>
        shown(await deps.holis.approve(vaultOf(ctx), holi, fingerprint)),
    }),

    'holis.send': cap({
      doors: ['ui'],
      params: (raw) => {
        const p = paramsObject(raw)
        return { holi: stringParam(p, 'holi'), path: stringParam(p, 'path') }
      },
      run: (ctx, { holi, path }): Promise<{ sessionId: string }> =>
        deps.holis.send(vaultOf(ctx), holi, path),
    }),

    'holis.report': cap({
      doors: ['cli'],
      cli: {
        args: ['holi', 'text'],
        summary: "say what came of this Holi's run; --needs-you when the person must act",
        flags: ['needs-you'],
        stdin: 'text',
        job: 'job',
      },
      params: (raw) => {
        const p = paramsObject(raw)
        return {
          holi: stringParam(p, 'holi'),
          job: callingJob(p),
          text: stringParam(p, 'text'),
          needsYou: flagParam(p, 'needs-you'),
        }
      },
      run: (ctx, { holi, job, text, needsYou }): Promise<HoliRun> =>
        deps.holis.report(vaultOf(ctx), holi, job, text, needsYou, ctx.caller?.reportToken),
      text: () => 'reported',
    }),

    'holis.create': cap({
      doors: ['ui'],
      writes: true,
      params: draftParam,
      run: async (ctx, draft): Promise<HoliSummary> =>
        shown(await deps.holis.create(vaultOf(ctx), draft)),
    }),

    'holis.update': cap({
      doors: ['ui'],
      writes: true,
      params: editsParam,
      run: async (ctx, { holi, edits, revision }): Promise<HoliSummary> =>
        shown(await deps.holis.update(vaultOf(ctx), holi, edits, revision!)),
    }),

    'holis.remove': cap({
      doors: ['ui'],
      writes: true,
      params: (raw) => {
        const p = paramsObject(raw)
        return { holi: stringParam(p, 'holi'), link: flagParam(p, 'link') }
      },
      run: async (ctx, { holi, link }): Promise<{ ok: true }> => {
        await deps.holis.remove(vaultOf(ctx), holi, link)
        return { ok: true }
      },
    }),

    'holis.context': cap({
      doors: ['ui'],
      params: (raw) => ({ holi: stringParam(paramsObject(raw), 'holi') }),
      run: (ctx, { holi }): Promise<HoliContext> => deps.holis.context(vaultOf(ctx), holi),
    }),

    'holis.run': cap({
      doors: ['ui'],
      params: runParam,
      run: (ctx, { holi, args }) => deps.holis.run(vaultOf(ctx), holi, args),
    }),

    'holis.files': cap({
      doors: ['ui'],
      params: (raw) => ({ holi: stringParam(paramsObject(raw), 'holi') }),
      run: (ctx, { holi }): Promise<HoliFiles> =>
        deps.holis.reading(vaultOf(ctx), holi, (dir) => readFiles(ctx.root, dir)),
    }),

    'holis.dreamState': cap({
      doors: ['ui'],
      params: (raw) => ({ holi: stringParam(paramsObject(raw), 'holi') }),
      run: (ctx, { holi }) => dreams().state(ctx.remote, holi),
    }),

    'holis.dreamEnable': cap({
      doors: ['ui'],
      writes: true,
      params: (raw) => ({ holi: stringParam(paramsObject(raw), 'holi') }),
      run: (ctx, { holi }) => dreams().enable(ctx.remote, holi),
    }),

    'holis.dreamDisable': cap({
      doors: ['ui'],
      writes: true,
      params: (raw) => ({ holi: stringParam(paramsObject(raw), 'holi') }),
      run: (ctx, { holi }) => dreams().disable(ctx.remote, holi),
    }),

    'holis.dreamApply': cap({
      doors: ['ui'],
      writes: true,
      params: (raw) => {
        const p = paramsObject(raw)
        return { holi: stringParam(p, 'holi'), id: stringParam(p, 'id') }
      },
      run: (ctx, { holi, id }) => dreams().apply(ctx.remote, holi, id),
    }),

    'holis.dreamDrop': cap({
      doors: ['ui'],
      writes: true,
      params: (raw) => {
        const p = paramsObject(raw)
        return { holi: stringParam(p, 'holi'), id: stringParam(p, 'id') }
      },
      run: (ctx, { holi, id }) => dreams().drop(ctx.remote, holi, id),
    }),

    'holis.save': cap({
      doors: ['ui'],
      writes: true,
      params: (raw) => {
        const p = paramsObject(raw)
        const file = stringParam(p, 'file')
        if (file !== 'soul' && file !== 'memory') {
          throw new CapabilityError('BAD_REQUEST', 'file is soul or memory')
        }
        return {
          holi: stringParam(p, 'holi'),
          file: file as 'soul' | 'memory',
          text: typeof p['text'] === 'string' ? p['text'] : stringParam(p, 'text'),
          expected: stringParam(p, 'expected'),
        }
      },
      run: async (ctx, { holi, file, text, expected }) => {
        return deps.holis.writing(vaultOf(ctx), holi, { by: 'person' }, async (dir) => {
          const res = await saveFile(ctx.root, dir, file, text, expected)
          if (res.ok) deps.changed(ctx.remote)
          return res
        })
      },
    }),

    'holis.remember': cap({
      doors: ['cli'],
      writes: true,
      cli: {
        args: ['holi', 'fact'],
        summary: 'remember a fact for next time; --until <date>, --topic <name>',
        job: 'job',
      },
      params: (raw) => {
        const p = paramsObject(raw)
        const until = optionalStringParam(p, 'until')
        const topic = optionalStringParam(p, 'topic')
        return {
          holi: stringParam(p, 'holi'),
          job: callingJob(p),
          fact: stringParam(p, 'fact'),
          ...(until === undefined ? {} : { until }),
          ...(topic === undefined ? {} : { topic }),
        }
      },
      run: async (ctx, { holi, job, ...args }): Promise<MemoryWrite> => {
        return deps.holis.writing(vaultOf(ctx), holi, { by: 'run', job }, async (dir) => {
          const out = await remember(ctx.root, dir, { ...args, job }, now())
          deps.changed(ctx.remote)
          return out
        })
      },
      text: memoryWriteLines,
    }),

    'holis.revise': cap({
      doors: ['cli'],
      writes: true,
      cli: {
        args: ['holi', 'find', 'fact'],
        summary: 'replace a remembered fact; keep its --until date unless changed or cleared',
        values: ['until', 'topic'],
        flags: ['clear-until'],
        job: 'job',
      },
      params: (raw) => {
        const p = paramsObject(raw)
        const topic = optionalStringParam(p, 'topic')
        const until = optionalStringParam(p, 'until')
        const clearUntil = flagParam(p, 'clear-until')
        if (clearUntil && until !== undefined) {
          throw new CapabilityError('BAD_REQUEST', 'choose --until or --clear-until')
        }
        return {
          holi: stringParam(p, 'holi'),
          job: callingJob(p),
          find: stringParam(p, 'find'),
          fact: stringParam(p, 'fact'),
          ...(until === undefined ? {} : { until }),
          ...(clearUntil ? { clearUntil } : {}),
          ...(topic === undefined ? {} : { topic }),
        }
      },
      run: async (ctx, { holi, job, ...args }): Promise<MemoryWrite> => {
        return deps.holis.writing(vaultOf(ctx), holi, { by: 'run', job }, async (dir) => {
          const out = await revise(ctx.root, dir, { ...args, job }, now())
          deps.changed(ctx.remote)
          return out
        })
      },
      text: memoryWriteLines,
    }),

    'holis.forget': cap({
      doors: ['cli'],
      writes: true,
      cli: {
        args: ['holi', 'find'],
        summary: 'forget the remembered line containing <find>',
        job: 'job',
      },
      params: (raw) => {
        const p = paramsObject(raw)
        const topic = optionalStringParam(p, 'topic')
        return {
          holi: stringParam(p, 'holi'),
          job: callingJob(p),
          find: stringParam(p, 'find'),
          ...(topic === undefined ? {} : { topic }),
        }
      },
      run: async (ctx, { holi, job, ...args }): Promise<MemoryWrite> => {
        return deps.holis.writing(vaultOf(ctx), holi, { by: 'run', job }, async (dir) => {
          const out = await forget(ctx.root, dir, { ...args, job })
          deps.changed(ctx.remote)
          return out
        })
      },
      text: memoryWriteLines,
    }),

    'holis.recall': cap({
      doors: ['cli'],
      cli: { args: ['holi', 'topic?'], summary: "read the Holi's memory, or one topic note" },
      params: (raw) => {
        const p = paramsObject(raw)
        const topic = optionalStringParam(p, 'topic')
        return { holi: stringParam(p, 'holi'), ...(topic === undefined ? {} : { topic }) }
      },
      run: (ctx, { holi, topic }): Promise<string> =>
        deps.holis.reading(vaultOf(ctx), holi, (dir) => recall(ctx.root, dir, topic)),
      text: (s: string) => s,
    }),

    'holis.search': cap({
      doors: ['cli'],
      cli: { args: ['holi', 'query'], summary: "search the Holi's memory; --since 7d or a date" },
      params: (raw) => {
        const p = paramsObject(raw)
        const since = optionalStringParam(p, 'since')
        return {
          holi: stringParam(p, 'holi'),
          query: stringParam(p, 'query'),
          ...(since === undefined ? {} : { since }),
        }
      },
      run: (ctx, { holi, ...args }): Promise<MemoryHit[]> =>
        deps.holis.reading(vaultOf(ctx), holi, (dir) => search(ctx.root, dir, args, now())),
      text: (hits: MemoryHit[]) =>
        hits.length === 0 ? 'nothing found' : hits.map(hitLine).join('\n'),
    }),
  }
}
