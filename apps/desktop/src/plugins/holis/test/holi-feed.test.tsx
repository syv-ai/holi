import { render, screen } from '@/test/render'
import { Provider, createStore } from 'jotai'
import { expect, test, vi } from 'vitest'
import { activeRemoteAtom, agentRunFilesAtom } from '@/plugin-api'
import { HoliFeed } from '../renderer/holi-feed'
import { holiAsksAtom, holiSeenAtom, holiSeenKey, holisAtom } from '../renderer/state'
import type { HoliRun, HoliSummary } from '../renderer/state'

vi.mock('@/plugin-api', async (original) => {
  const { atom } = await import('jotai')
  return {
    ...(await original<typeof import('@/plugin-api')>()),
    agentRunFilesAtom: atom({ failed: [], quiet: [] }),
    loadAgentRunsAtom: atom(null, async () => {}),
    useHasCapability: () => false,
  }
})

const at = '2026-10-20T08:00:00.000Z'
const run = (jobId: string, more: Partial<HoliRun> = {}): HoliRun => ({
  jobId,
  at,
  path: `kunder/${jobId}.md`,
  ...more,
})
const holi: HoliSummary = {
  id: 'proposal',
  path: '.holi/holis/proposal/holi.yaml',
  dir: '.holi/holis/proposal',
  local: false,
  folder: true,
  name: 'Proposal',
  status: 'approved',
  provider: 'codex',
  runs: [run('failed', { failure: { reason: 'Codex exited with code 1.', at } }), run('quiet')],
}

test('seen reports stay scoped to the active vault for the same Holi id', () => {
  const store = createStore()
  const asking = {
    ...holi,
    runs: [run('asking', { report: { text: 'Please review', at, needsYou: true } })],
  }
  store.set(holisAtom, [asking])
  store.set(holiSeenAtom, { [holiSeenKey('o/one', holi.id)]: at })
  store.set(activeRemoteAtom, 'o/one')
  expect(store.get(holiAsksAtom)).toHaveLength(0)
  store.set(activeRemoteAtom, 'o/two')
  expect(store.get(holiAsksAtom)).toHaveLength(1)
})

test('a run that failed shows why and is not folded with the quiet ones', () => {
  const store = createStore()
  store.set(activeRemoteAtom, 'o/vault')
  expect(store.get(agentRunFilesAtom)).toHaveProperty('failed')
  render(
    <Provider store={store}>
      <HoliFeed holi={holi} />
    </Provider>,
  )
  expect(screen.getAllByRole('article')).toHaveLength(1)
  expect(screen.getByRole('article')).toHaveTextContent('Codex exited with code 1.')
})
