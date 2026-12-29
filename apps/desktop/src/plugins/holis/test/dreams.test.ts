import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { PluginCtx } from '../../../main/plugin-api'
import { createDreams } from '../main/dreams'
import { previewDream } from '../main/dream-memory'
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
    local: true,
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
      'Another machine owns this Holi’s daily memory review.',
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
    const { dreams, dir } = await setup(root, 'proposal.json')
    const holi = '.holi/holis/ada/holi.yaml'
    await dreams.enable('owner/vault', holi)
    const memory = '- 2026-01-02 · old choice\n'
    const proposal = previewDream(
      memory,
      JSON.stringify({ archive: [0], add: ['use dark mode'] }),
      '2026-01-03',
    )
    if (!proposal) throw new Error('Expected a valid memory proposal.')
    await mkdir(join(root, dir, 'memory'), { recursive: true })
    await writeFile(join(root, dir, 'MEMORY.md'), memory)
    const settings = join(root, 'proposal.json')
    const saved = JSON.parse(await readFile(settings, 'utf8')) as Record<string, { owner: string }>
    const key = 'owner/vault\0' + holi
    saved[key] = { ...saved[key], enabled: true, proposal } as never
    await writeFile(settings, JSON.stringify(saved))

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
    summary.runs.push({
      jobId: 'job-1',
      at: '2026-01-03T11:00:00Z',
      path: summary.path,
      report: { text: 'Finished the task.', at: '2026-01-03T11:00:00Z', needsYou: false },
    })
    await dreams.enable('owner/vault', summary.path)

    await dreams.idle()
    for (let attempt = 0; attempt < 100; attempt += 1) {
      if (paidCalls > 0) break
      await new Promise((resolveWait) => setTimeout(resolveWait, 5))
    }
    await dreams.idle()
    for (let attempt = 0; attempt < 100 && paidCalls === 0; attempt += 1)
      await new Promise((resolveWait) => setTimeout(resolveWait, 5))

    expect(paidCalls).toBe(1)
    await dreams.stop()
  })
})
