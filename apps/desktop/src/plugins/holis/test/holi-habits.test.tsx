import { act, render, screen, within } from '@/test/render'
import userEvent from '@testing-library/user-event'
import { Provider, createStore } from 'jotai'
import { expect, test, vi } from 'vitest'
import type { HabitList } from '@holi/shared'
import { activeRemoteAtom } from '@/plugin-api'
import { HoliView } from '../renderer/holi-view'
import { holisAtom, holisLoadedAtom, holisVault, type HoliSummary } from '../renderer/state'

const answers = vi.hoisted(() => ({ list: null as unknown, reads: [] as unknown[] }))
vi.mock('@/lib/trpc', () => ({
  trpc: {
    cap: {
      names: { query: async () => ['schedules.list'] },
      run: {
        mutate: async ({ name }: { name: string }) =>
          name === 'holis.list' || name === 'schedules.list'
            ? (answers.reads.shift() ?? answers.list)
            : [],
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

test('retired vault reads cannot replace a restart cache or mark it failed', async () => {
  const deferred = () => {
    let resolve!: (value: unknown) => void
    let reject!: (error: Error) => void
    const answer = new Promise<unknown>((yes, no) => {
      resolve = yes
      reject = no
    })
    return { answer, resolve, reject }
  }
  const store = createStore()
  const first = deferred()
  const second = deferred()
  const current = deferred()
  answers.reads = [first.answer, second.answer, current.answer]
  store.set(activeRemoteAtom, 'syv/vault')
  const leaveFirst = holisVault('syv/vault', store)
  await act(async () => {
    leaveFirst()
    store.set(activeRemoteAtom, 'syv/other')
  })
  const leaveOther = holisVault('syv/other', store)
  await act(async () => {
    leaveOther()
    store.set(activeRemoteAtom, 'syv/vault')
  })
  const leaveCurrent = holisVault('syv/vault', store)

  await act(async () => current.resolve([]))
  await act(async () => {
    first.resolve([
      {
        id: 'stale',
        path: '.holi/holis/stale/holi.yaml',
        dir: '.holi/holis/stale',
        local: false,
        folder: true,
        name: 'Stale',
        status: 'approved',
        provider: 'claude',
        accepts: [],
        allow: [],
        soul: 'Stale response',
        unknownKeys: [],
        fingerprint: 'stale',
        runs: [],
      } satisfies HoliSummary,
    ])
    second.reject(new Error('retired vault failed'))
  })

  expect(store.get(holisAtom)).toEqual([])
  expect(store.get(holisLoadedAtom)).toBe('ready')
  leaveCurrent()
})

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
