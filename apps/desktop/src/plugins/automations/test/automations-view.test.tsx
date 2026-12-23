import { render, screen, within } from '@/test/render'
import userEvent from '@testing-library/user-event'
import { Provider, createStore } from 'jotai'
import { expect, onTestFinished, test, vi } from 'vitest'
import { activeRemoteAtom } from '@/plugin-api'
import { AutomationsView } from '../renderer/automations-view'
import type { ScheduleList } from '../renderer/schedules-cap'
import { automationEvents, automationsVault } from '../renderer/state'

const answers = vi.hoisted(() => ({ list: null as unknown }))
vi.mock('@/lib/trpc', () => ({
  trpc: {
    cap: {
      run: {
        mutate: async ({ name }: { name: string }) =>
          name === 'schedules.list' ? answers.list : [],
      },
    },
  },
}))

const REMOTE = 'syv/vault'
const FAULTY: ScheduleList = { fault: 'linked', message: 'The folder is a link.' }
const FIXED: ScheduleList = {
  schedules: [
    {
      path: '.holi/schedules/inbox.local.md',
      slug: 'inbox',
      local: true,
      name: 'Sort the inbox',
      status: 'off',
      runs: [],
    },
  ],
}

function open(id: string) {
  const store = createStore()
  store.set(activeRemoteAtom, REMOTE)
  onTestFinished(automationsVault(REMOTE, store))
  render(
    <Provider store={store}>
      <AutomationsView id={id} />
    </Provider>,
  )
  return { store, list: screen.getByRole('complementary') }
}

test('a faulty schedules folder shows its reason and no row, and Retry reads the list again', async () => {
  const user = userEvent.setup()
  answers.list = FAULTY
  const { list } = open('list')

  const notice = await within(list).findByRole('alert')
  expect(notice).toHaveTextContent(FAULTY.message)
  expect(within(list).getAllByRole('button')).toHaveLength(2)
  for (const door of screen.getAllByRole('button', { name: 'New automation' }))
    expect(door).toBeDisabled()

  answers.list = FIXED
  await user.click(within(notice).getByRole('button', { name: 'Retry' }))

  expect(await within(list).findByRole('button', { name: /Sort the inbox/ })).toBeEnabled()
  expect(within(list).queryByRole('alert')).toBeNull()
})

test('a new automation being written survives a fault of the schedules folder', async () => {
  const user = userEvent.setup()
  answers.list = FIXED
  const { store, list } = open('new')
  await within(list).findByRole('button', { name: /Sort the inbox/ })
  await user.type(screen.getByRole('textbox', { name: 'Automation name' }), 'Digest')

  answers.list = FAULTY
  automationEvents['schedules']!({ remote: REMOTE, payload: null }, store)

  await within(list).findByRole('alert')
  expect(screen.getByRole('textbox', { name: 'Automation name' })).toHaveValue('Digest')
})
