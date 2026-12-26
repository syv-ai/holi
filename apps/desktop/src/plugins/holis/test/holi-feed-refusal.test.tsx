import { render, screen } from '@/test/render'
import userEvent from '@testing-library/user-event'
import { Provider, createStore } from 'jotai'
import { expect, test, vi } from 'vitest'
import { activeRemoteAtom } from '@/plugin-api'
import { HoliFeed } from '../renderer/holi-feed'
import type { HoliSummary } from '../renderer/state'

vi.mock('@/plugin-api', async (original) => {
  const { atom } = await import('jotai')
  return {
    ...(await original<typeof import('@/plugin-api')>()),
    agentRunFilesAtom: atom({ job: [{ path: 'a.md', status: 'M', added: 1, removed: 0 }] }),
    agentRunsReviewedAtom: atom({}),
    loadAgentRunsAtom: atom(null, async () => {}),
    revertAgentRunAtom: atom(null, () => Promise.reject(new Error('The file is locked.'))),
    useHasCapability: () => false,
  }
})

const holi: HoliSummary = {
  id: 'proposal',
  path: '.holi/holis/proposal/holi.yaml',
  dir: '.holi/holis/proposal',
  local: false,
  folder: true,
  name: 'Proposal',
  status: 'approved',
  provider: 'claude',
  runs: [{ jobId: 'job', at: '2026-10-20T08:00:00.000Z', path: 'a.md' }],
}

test('a revert that is refused says why and can be tried again', async () => {
  const store = createStore()
  store.set(activeRemoteAtom, 'o/vault')
  render(
    <Provider store={store}>
      <HoliFeed holi={holi} />
    </Provider>,
  )
  await userEvent.click(screen.getByRole('button', { name: 'Revert' }))
  expect(await screen.findByText('The file is locked.')).toBeVisible()
  expect(screen.getByRole('button', { name: 'Revert' })).toBeEnabled()
})
