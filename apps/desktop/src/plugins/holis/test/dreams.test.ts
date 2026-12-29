import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { PluginCtx } from '../../../main/plugin-api'
import { createDreams } from '../main/dreams'

import type { HoliSummary, Holis } from '../main/holis'

const roots: string[] = []

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

async function setup(
  root: string,
  fileName: string,
  call?: (capability: string, args: unknown) => Promise<unknown>,
) {
  const dir = '.holi/holis/ada'
  await mkdir(join(root, dir), { recursive: true })
  const summary = {
    path: `${dir}/holi.yaml`,
    dir,
    id: 'ada',
    name: 'Ada',
    status: 'approved',
    local: false,
    folder: true,
    provider: 'claude',
    runs: [],
    jobs: [],
  } as HoliSummary
  const holis = { list: async () => [summary] } as unknown as Holis
  const ctx = {
    root,
    remote: 'owner/vault',
    activationSignal: new AbortController().signal,
    emit: () => undefined,
    log: () => undefined,
    call: call ?? (async () => ({ kind: 'unknown' })),
  } as unknown as PluginCtx
  return {
    root,
    dir,
    summary,
    dreams: createDreams({
      ctx,
      holis,
      file: join(root, 'user-data', fileName),
      now: () => new Date('2026-01-03T12:00:00Z'),
    }),
  }
}

describe('daily memory review ownership', () => {
  it('does not let another machine take over a synced designation', async () => {
    const root = await mkdtemp(join(tmpdir(), 'holi-dreams-'))
    roots.push(root)
    const first = await setup(root, 'first.json')
    const second = await setup(root, 'second.json')
    const enabled = await first.dreams.enable('owner/vault', '.holi/holis/ada/holi.yaml')
    expect(enabled.enabled).toBe(true)
    const marker = await readFile(join(first.root, '.holi', '.dream-owner'), 'utf8')
    expect(marker.trim()).not.toBe('')
    await expect(second.dreams.enable('owner/vault', '.holi/holis/ada/holi.yaml')).rejects.toThrow(
      'Another machine owns this vault’s daily memory review.',
    )
    expect((await second.dreams.state('owner/vault', '.holi/holis/ada/holi.yaml')).blocked).toBe(
      true,
    )
  })
})

describe('daily memory review proposals', () => {
  it('applies the reviewed addition and archive once, then refuses a stale id', async () => {
    const root = await mkdtemp(join(tmpdir(), 'holi-dreams-'))
    roots.push(root)
    const { dreams, dir, summary } = await setup(root, 'proposal.json', async (cap, params) => {
      if (cap === 'agent.runStatus')
        return {
          kind: 'live',
          session: {
            id: (params as { id: string }).id,
            provider: 'claude',
            state: 'idle',
            outcome: 'completed',
          },
        }
      if (cap === 'agent.reply')
        return {
          output:
            (params as { session: string }).session === 'dream'
              ? JSON.stringify({ archive: [0], add: ['use dark mode'] })
              : 'Prefer dark mode',
          outcome: 'completed',
        }
      if (cap === 'agent.job') return { ok: true, sessionId: 'dream' }
      if (cap === 'agent.stop') return { ok: true }
      throw new Error('Unexpected capability')
    })
    const holi = '.holi/holis/ada/holi.yaml'
    await dreams.enable('owner/vault', holi)
    const memory = '- 2026-01-02 · old choice\n'
    await writeFile(join(root, dir, 'MEMORY.md'), memory)
    summary.jobs = ['automation-job']
    await dreams.idle()
    expect(await readFile(join(root, dir, 'MEMORY.md'), 'utf8')).toBe(memory)
    const state = await dreams.state('owner/vault', holi)
    expect(state.proposal?.id).toBeTruthy()
    const id = state.proposal!.id
    await dreams.apply('owner/vault', holi, id)

    expect(await readFile(join(root, dir, 'MEMORY.md'), 'utf8')).toBe(
      '- 2026-01-03 · use dark mode\n',
    )
    expect(await readFile(join(root, dir, 'memory', 'archive.md'), 'utf8')).toContain(
      '- 2026-01-02 · old choice',
    )
    await expect(dreams.apply('owner/vault', holi, id)).rejects.toThrow(
      'This proposal is no longer available on this machine.',
    )
  })
})

describe('daily memory review reports', () => {
  it.each(['claude', 'pi'])(
    'reviews a completed %s report only once after new work',
    async (provider) => {
      const root = await mkdtemp(join(tmpdir(), 'holi-dreams-'))
      roots.push(root)
      const launches: { prompt: string; model?: string }[] = []
      let retired = false
      const { dreams, summary } = await setup(root, 'daily.json', async (cap, args) => {
        const { id, session } = args as { id?: string; session?: string }
        if (cap === 'agent.runStatus') {
          if (id === 'dream')
            return { kind: 'live', session: { id, state: 'idle', provider, outcome: 'completed' } }
          if (retired) return { kind: 'gone' }
          return { kind: 'live', session: { id, state: 'idle', provider } }
        }
        if (cap === 'agent.reply') {
          if (session === 'dream')
            return { output: JSON.stringify({ archive: [], add: ['Send on Friday'] }) }
          if (retired || provider === 'claude') throw new Error('No live Pi run')
          return { output: 'The deadline is Friday.' }
        }
        if (cap === 'agent.launch' || cap === 'agent.job') {
          launches.push(args as { prompt: string; model?: string })
          return { ok: true, sessionId: 'dream' }
        }
        if (cap === 'agent.stop') return { ok: true }
        throw new Error('Unexpected capability')
      })
      summary.provider = provider
      summary.model = 'sonnet'
      summary.jobs = ['previous']
      await dreams.enable('owner/vault', summary.path)
      await dreams.idle()
      expect(launches).toHaveLength(0)
      summary.jobs.unshift('latest')
      if (provider === 'pi') {
        await dreams.capturePi(summary.path, 'latest')
        retired = true
      } else {
        const at = '2026-01-03T11:00:00Z'
        summary.runs.push({
          jobId: 'latest',
          provider,
          at,
          path: 'report.md',
          report: { text: 'The deadline is Friday.', at, needsYou: false },
        })
      }
      await dreams.idle()
      expect(launches).toHaveLength(1)
      expect(launches[0]?.prompt).toContain('The deadline is Friday.')
      expect(launches[0]?.model).toBe(provider === 'pi' ? undefined : 'sonnet')
      const state = await dreams.state('owner/vault', summary.path)
      expect(state.proposal?.after).toContain('Send on Friday')
      await dreams.drop('owner/vault', summary.path, state.proposal!.id)
      await expect(readFile(join(root, summary.dir, 'MEMORY.md'), 'utf8')).rejects.toMatchObject({
        code: 'ENOENT',
      })
      await dreams.stop()
      const next = await setup(root, 'daily.json')
      expect((await next.dreams.state('owner/vault', summary.path)).enabled).toBe(true)
      await next.dreams.disable('owner/vault', summary.path)
      await expect(readFile(join(root, '.holi', '.dream-owner'))).rejects.toMatchObject({
        code: 'ENOENT',
      })
    },
  )
  it('keeps available reports when another completed session cannot be read', async () => {
    const root = await mkdtemp(join(tmpdir(), 'holi-dreams-'))
    roots.push(root)
    let paidInput = ''
    const { dreams, summary } = await setup(root, 'reports.json', async (capability, params) => {
      if (capability === 'agent.runStatus')
        return {
          kind: 'gone',
          outcome: 'completed',
        }
      if (capability === 'agent.reply') {
        if ((params as { session: string }).session === 'job-1')
          throw new Error('Session is no longer available.')
        return { output: 'The available run finished.', outcome: 'completed' }
      }
      if (capability === 'agent.job') {
        paidInput = String((params as { prompt: string }).prompt)
        return { ok: true, sessionId: 'dream' }
      }
      if (capability === 'agent.stop') return { ok: true }
      throw new Error('Unexpected capability')
    })
    await dreams.enable('owner/vault', summary.path)
    summary.jobs = ['job-2', 'job-1']
    summary.runs.push(
      {
        jobId: 'job-2',
        at: '2026-01-03T11:00:00Z',
        path: summary.path,
        provider: 'claude',
      },
      {
        jobId: 'job-1',
        at: '2026-01-03T10:00:00Z',
        path: summary.path,
        provider: 'claude',
      },
    )
    await writeFile(join(root, summary.dir, 'MEMORY.md'), '')
    await dreams.idle()
    expect(paidInput).toContain('The available run finished.')
    await dreams.stop()
  })
})

describe('daily memory review admission', () => {
  it('does not make a second paid review for the same vault day after failure', async () => {
    const root = await mkdtemp(join(tmpdir(), 'holi-dreams-'))
    roots.push(root)
    let paidCalls = 0
    const { dreams, summary } = await setup(root, 'admission.json', async (capability) => {
      if (capability === 'agent.runStatus') return { kind: 'gone' }
      if (capability === 'agent.reply') return { output: 'finished', outcome: 'completed' }
      if (capability === 'agent.job') {
        paidCalls += 1
        throw new Error('Review request failed.')
      }
      return { ok: true }
    })
    await dreams.enable('owner/vault', summary.path)
    summary.runs.push({
      jobId: 'job-1',
      at: '2026-01-03T11:00:00Z',
      path: summary.path,
      report: { text: 'Finished the task.', at: '2026-01-03T11:00:00Z', needsYou: false },
    })
    await dreams.idle()
    summary.jobs = ['next-job', 'job-1']
    await dreams.idle()
    expect(paidCalls).toBe(1)
    await dreams.stop()
  })
})
