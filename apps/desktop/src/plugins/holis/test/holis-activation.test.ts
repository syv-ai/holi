import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import type { PluginCtx } from '../../../main/plugin-api'
import { holisMain } from '../main'
import { parseHolisFile } from '../main/holis'
import { holisStore } from '../main/store'

const REMOTE = 'syv-ai/notes'
const HOLI = '.holi/holis/scout/holi.yaml'
let dir: string | undefined

afterEach(async () => {
  if (dir !== undefined) await rm(dir, { recursive: true, force: true })
})

it('settles a run that ended while Holis was off, from the first session list alone', async () => {
  dir = await mkdtemp(join(tmpdir(), 'holi-holis-activation-'))
  const root = join(dir, 'vault')
  const userData = join(dir, 'data')
  await mkdir(join(root, '.holi/holis/scout'), { recursive: true })
  await mkdir(userData)
  await writeFile(join(root, HOLI), 'name: Scout\n')
  const at = '2026-10-20T08:00:00.000Z'
  await holisStore(userData, () => {}).update(() => ({
    [REMOTE]: {
      [HOLI]: { runs: [{ jobId: 'j1', at, path: 'note.md', lastMessage: 'awaited' }] },
    },
  }))
  const answers: Record<string, unknown> = {
    'agent.sessions': [{ id: 'j1', state: 'idle', outcome: 'completed' }],
    'agent.reply': { output: 'Draft in tilbud/note.md.' },
  }
  let settle!: () => void
  const settled = new Promise<void>((resolve) => (settle = resolve))
  const ctx: Partial<PluginCtx> = {
    remote: REMOTE,
    root,
    userData,
    activationSignal: new AbortController().signal,
    log: () => {},
    emit: () => settle(),
    hear: (from: string) => {
      if (from !== 'agent') throw new Error(`unsupported plugin channel: ${from}`)
      return () => {}
    },
    events: { on: () => () => {}, emit: () => {} },
    onSnapshot: () => () => {},
    register: vi.fn(),
    call: async (name: string) => answers[name],
  }
  const stop = await holisMain.activate!(ctx as PluginCtx)
  await settled
  expect(ctx.register).toHaveBeenCalled()
  const file = parseHolisFile(JSON.parse(await readFile(join(userData, 'holis.json'), 'utf8')))
  expect(file[REMOTE]![HOLI]!.runs).toMatchObject([
    { jobId: 'j1', report: { text: 'Draft in tilbud/note.md.' } },
  ])
  await stop?.()
})
