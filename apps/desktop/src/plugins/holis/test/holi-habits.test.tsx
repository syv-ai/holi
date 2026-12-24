import { render, screen, within } from '@/test/render'
import userEvent from '@testing-library/user-event'
import { Provider, createStore } from 'jotai'
import { expect, test, vi } from 'vitest'
import type { HabitList } from '@holi/shared'
import { activeRemoteAtom } from '@/plugin-api'
import { HoliView } from '../renderer/holi-view'
import { holisAtom } from '../renderer/state'

const answers = vi.hoisted(() => ({ list: null as unknown }))
vi.mock('@/lib/trpc', () => ({
  trpc: {
    cap: {
      names: { query: async () => ['schedules.list'] },
      run: {
        mutate: async ({ name }: { name: string }) =>
          name === 'schedules.list' ? answers.list : [],
      },
    },
  },
}))

const FAULTY: HabitList = { fault: 'linked', message: 'The folder is a link.' }
const FIXED: HabitList = {
  schedules: [
    {
      path: '.holi/schedules/inbox.local.md',
      name: 'Sort the inbox',
      status: 'off',
      holi: 'proposal',
    },
  ],
}

test("a Holi's habits show the fault of the schedules folder until a Retry reads them", async () => {
  const user = userEvent.setup()
  answers.list = FAULTY
  const store = createStore()
  store.set(activeRemoteAtom, 'syv/vault')
  store.set(holisAtom, [
    {
      id: 'proposal',
      path: '.holi/holis/proposal/holi.yaml',
      dir: '.holi/holis/proposal',
      local: false,
      folder: true,
      name: 'Proposal',
      status: 'approved',
      provider: 'claude',
      accepts: [],
      allow: [],
      soul: 'Do it.',
      unknownKeys: [],
      fingerprint: 'f',
      runs: [],
    },
  ])
  render(
    <Provider store={store}>
      <HoliView id="proposal" />
    </Provider>,
  )
  await user.click(screen.getByRole('tab', { name: 'Habits' }))

  const notice = await screen.findByRole('alert')
  expect(notice).toHaveTextContent(FAULTY.message)

  answers.list = FIXED
  await user.click(within(notice).getByRole('button'))
  expect(await screen.findByRole('button', { name: /Sort the inbox/ })).toBeEnabled()
  expect(screen.queryByRole('alert')).toBeNull()
})
