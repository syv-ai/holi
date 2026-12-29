import { mkdtemp, mkdir, readFile, rm } from 'node:fs/promises'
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

async function setup(root: string, fileName: string) {
  const dir = '.holi/holis/ada'
  await mkdir(join(root, dir), { recursive: true })
  const summary = {
    path: `${dir}/holi.yaml`,
    dir,
    id: 'ada',
    name: 'Ada',
    status: 'approved',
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
    call: async () => ({ kind: 'unknown' }),
  } as unknown as PluginCtx
  return {
    root,
    dir,
    dreams: createDreams({ ctx, holis, file: join(root, 'user-data', fileName) }),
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
    const marker = await readFile(join(first.root, first.dir, '.dream-owner'), 'utf8')
    expect(marker.trim()).not.toBe('')
    await expect(second.dreams.enable('owner/vault', '.holi/holis/ada/holi.yaml')).rejects.toThrow(
      'Another machine owns this Holi’s daily memory review.',
    )
    expect((await second.dreams.state('owner/vault', '.holi/holis/ada/holi.yaml')).blocked).toBe(
      true,
    )
  })
})
