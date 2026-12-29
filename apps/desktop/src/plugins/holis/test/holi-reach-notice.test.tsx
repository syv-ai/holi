import { render, screen } from '@/test/render'
import { Provider, createStore } from 'jotai'
import { expect, test, vi } from 'vitest'
import { activeRemoteAtom } from '@/plugin-api'
import { ApproveHoliDialog } from '../renderer/approve-holi-dialog'
import { Memory } from '../renderer/holi-settings-memory'
import { pendingApprovalAtom, type HoliSummary } from '../renderer/state'

vi.mock('../renderer/holis-cap', () => ({
  holiCap: {
    dreamState: async () => ({ enabled: false, blocked: false, proposal: null }),
    files: async () => ({ soul: '', soulHash: 's', memory: '', memoryHash: 'm', topics: [] }),
  },
}))

const holi = (reach: Pick<HoliSummary, 'agentRun'>): HoliSummary => ({
  id: 'proposal',
  path: '.holi/holis/proposal/holi.yaml',
  dir: '.holi/holis/proposal',
  local: false,
  folder: true,
  name: 'Proposal',
  status: 'new',
  provider: 'codex',
  accepts: [],
  allow: [],
  soul: 'Do it.',
  unknownKeys: [],
  fingerprint: 'f',
  runs: [],
  ...reach,
})

const CASES = [
  [{ agentRun: { holiCommands: false, beyondRules: 'refused', reports: 'last-message' } }, 1],
  [{ agentRun: { holiCommands: true, beyondRules: 'asks', reports: 'command' } }, 0],
  [{ agentRun: null }, 0],
  [{}, 0],
] as const

test.each(CASES)(
  'the approval dialog notes a Holi whose runs cannot reach Holi: %o',
  (reach, n) => {
    const store = createStore()
    store.set(activeRemoteAtom, 'o/vault')
    store.set(pendingApprovalAtom, { holi: holi(reach) })
    render(
      <Provider store={store}>
        <ApproveHoliDialog />
      </Provider>,
    )
    expect(screen.getByRole('dialog')).toBeTruthy()
    expect(screen.queryAllByRole('note')).toHaveLength(n)
  },
)

test.each(CASES)(
  'the memory page notes a Holi whose runs cannot add to it: %o',
  async (reach, n) => {
    const store = createStore()
    store.set(activeRemoteAtom, 'o/vault')
    render(
      <Provider store={store}>
        <Memory holi={holi(reach)} onError={() => {}} />
      </Provider>,
    )
    expect(await screen.findByLabelText('Remember something')).toBeTruthy()
    expect(screen.queryAllByRole('note')).toHaveLength(n)
  },
)
