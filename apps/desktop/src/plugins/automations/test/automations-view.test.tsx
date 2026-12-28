import { act, render, screen, within } from '@/test/render'
import userEvent from '@testing-library/user-event'
import { Provider, createStore } from 'jotai'
import { expect, onTestFinished, test, vi } from 'vitest'
import { activeRemoteAtom, appModeAtom, openTabDescriptorsAtom } from '@/plugin-api'
import { automationsRenderer } from '../renderer/index'
import { AutomationsView } from '../renderer/automations-view'
import { automationMenuEntriesAtom } from '../renderer/command-menu'
import type { ScheduleList } from '../main/scheduler'
import { automationEvents, automationsVault, loadAutomationsAtom } from '../renderer/state'

const answers = vi.hoisted(() => ({
  list: null as unknown,
  reads: [] as unknown[],
  calls: [] as { name: string; paramsJson: string }[],
  save: null as Error | null,
}))
vi.mock('@/lib/trpc', () => ({
  trpc: {
    cap: {
      run: {
        mutate: async (call: { name: string; paramsJson: string }) => {
          if (call.name === 'schedules.list') return answers.reads.shift() ?? answers.list
          answers.calls.push(call)
          if (call.name === 'schedules.save' && answers.save !== null) throw answers.save
          return []
        },
      },
    },
  },
}))

const REMOTE = 'syv/vault'
const OTHER = 'syv/other'
const FAULTY: ScheduleList = { fault: 'linked', message: 'The folder is a link.' }
const FIXED: Extract<ScheduleList, { schedules: unknown }> = {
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

test('the sidebar names a waiting automation until the next successful check', async () => {
  const Notice = automationsRenderer.sidebarSection!
  const store = createStore()
  store.set(activeRemoteAtom, REMOTE)
  answers.list = { schedules: [{ ...FIXED.schedules[0]!, status: 'on', runStatusUnknown: true }] }
  onTestFinished(automationsVault(REMOTE, store))
  render(
    <Provider store={store}>
      <Notice />
    </Provider>,
  )
  expect(await screen.findByRole('status')).toHaveTextContent(/Sort the inbox.*previous run/)
  answers.list = FIXED
  await act(async () => automationEvents['schedules']!({ remote: REMOTE, payload: null }, store))
  expect(screen.queryByRole('status')).toBeNull()
})

function pending() {
  let resolve!: (list: ScheduleList) => void
  let reject!: (error: Error) => void
  const answer = new Promise<ScheduleList>((yes, no) => {
    resolve = yes
    reject = no
  })
  return { answer, resolve, reject }
}

function open(id: string) {
  const store = createStore()
  store.set(activeRemoteAtom, REMOTE)
  const leave = automationsVault(REMOTE, store)
  onTestFinished(leave)
  render(
    <Provider store={store}>
      <AutomationsView id={id} />
    </Provider>,
  )
  return { store, leave, list: screen.getByRole('complementary') }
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

test('unsaved edits of an automation survive a fault of the schedules folder', async () => {
  const user = userEvent.setup()
  answers.list = FIXED
  const { store } = open('.holi/schedules/inbox.local.md')
  await user.type(await screen.findByRole('textbox', { name: 'Instructions' }), 'Only invoices.')

  for (const answer of [FAULTY, FIXED]) {
    answers.list = answer
    await act(async () => {
      automationEvents['schedules']!({ remote: REMOTE, payload: null }, store)
    })
    expect(screen.queryAllByRole('alert')).toHaveLength(answer === FAULTY ? 1 : 0)
    expect(screen.getByRole('textbox', { name: 'Instructions' })).toHaveValue('Only invoices.')
  }
})

const UNREAD: ScheduleList = {
  schedules: [
    {
      path: '.holi/schedules/inbox.local.md',
      slug: 'inbox',
      local: true,
      name: 'inbox',
      status: 'invalid',
      error: 'the frontmatter is not YAML',
      unread: { path: '.holi/schedules/inbox.local.md', fix: 'text' },
      runs: [],
    },
  ],
}

test('a schedule file that cannot be read shows its reason and path in place of an editor', async () => {
  const user = userEvent.setup()
  answers.list = UNREAD
  const { store } = open('.holi/schedules/inbox.local.md')

  const notice = await screen.findByRole('alert')
  expect(notice).toHaveTextContent('.holi/schedules/inbox.local.md')
  expect(notice).toHaveTextContent('the frontmatter is not YAML')
  expect(screen.queryByRole('textbox', { name: 'Instructions' })).toBeNull()
  expect(screen.queryByRole('button', { name: 'Save' })).toBeNull()

  await user.click(within(notice).getByRole('button', { name: 'Open file' }))
  expect(store.get(appModeAtom)).toBe('documents')
  expect(store.get(openTabDescriptorsAtom(REMOTE))).toEqual([
    expect.objectContaining({ path: '.holi/schedules/inbox.local.md' }),
  ])

  answers.list = FIXED
  await act(async () => {
    automationEvents['schedules']!({ remote: REMOTE, payload: null }, store)
  })
  expect(screen.getByRole('textbox', { name: 'Automation name' })).toHaveValue('Sort the inbox')
})

test('a schedule file that cannot be read is deleted once that is confirmed', async () => {
  const user = userEvent.setup()
  answers.list = UNREAD
  answers.calls = []
  open('.holi/schedules/inbox.local.md')
  const removals = () =>
    answers.calls
      .filter((call) => call.name === 'schedules.remove')
      .map((call) => JSON.parse(call.paramsJson) as unknown)

  await user.click(await screen.findByRole('button', { name: 'Delete…' }))
  expect(removals()).toEqual([])
  await user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Delete' }))
  expect(removals()).toEqual([{ schedule: '.holi/schedules/inbox.local.md' }])
})

test('a rule being typed stays when its file stops being readable', async () => {
  const user = userEvent.setup()
  answers.list = FIXED
  const { store } = open('.holi/schedules/inbox.local.md')
  await user.click(await screen.findByRole('button', { name: 'No extra rules' }))
  await user.type(screen.getByRole('textbox', { name: 'Allowed without asking' }), 'Read')

  for (const answer of [FIXED, UNREAD]) {
    answers.list = answer
    await act(async () => {
      automationEvents['schedules']!({ remote: REMOTE, payload: null }, store)
    })
    expect(screen.getByRole('textbox', { name: 'Allowed without asking' })).toHaveValue('Read')
  }
})

test('unsaved edits stay on screen when their file stops being readable', async () => {
  const user = userEvent.setup()
  answers.list = FIXED
  const { store } = open('.holi/schedules/inbox.local.md')
  await user.type(await screen.findByRole('textbox', { name: 'Instructions' }), 'Only invoices.')

  answers.list = UNREAD
  await act(async () => {
    automationEvents['schedules']!({ remote: REMOTE, payload: null }, store)
  })
  expect(screen.getByRole('textbox', { name: 'Instructions' })).toHaveValue('Only invoices.')

  await user.click(screen.getByRole('button', { name: 'Reset' }))
  expect(screen.queryByRole('textbox', { name: 'Instructions' })).toBeNull()
  expect(screen.getByRole('button', { name: 'Open file' })).toBeEnabled()
})

test('Reset takes the refusal of a save away with the edits it was about', async () => {
  const user = userEvent.setup()
  answers.list = {
    schedules: [
      {
        ...('schedules' in FIXED ? FIXED.schedules[0]! : {}),
        prompt: 'Sort it.',
        crons: ['0 9 * * *'],
      },
    ],
  }
  answers.save = new Error('refused by main')
  onTestFinished(() => {
    answers.save = null
  })
  open('.holi/schedules/inbox.local.md')
  await user.type(await screen.findByRole('textbox', { name: 'Instructions' }), ' Now.')
  await user.click(screen.getByRole('button', { name: 'Save' }))
  expect(await screen.findByRole('alert')).toHaveTextContent('refused by main')

  await user.click(screen.getByRole('button', { name: 'Reset' }))
  expect(screen.queryAllByRole('alert')).toEqual([])
})

test('a scheduler fault replaces stale rows and can be retried', async () => {
  const user = userEvent.setup()
  answers.list = FIXED
  const { store, list } = open('list')
  await within(list).findByRole('button', { name: /Sort the inbox/ })

  answers.list = FAULTY
  await act(async () => {
    automationEvents['schedules']!({ remote: REMOTE, payload: null }, store)
  })

  const notice = await within(list).findByRole('alert')
  expect(within(list).queryByRole('button', { name: /Sort the inbox/ })).toBeNull()
  answers.list = FIXED
  await user.click(within(notice).getByRole('button', { name: 'Retry' }))
  expect(await within(list).findByRole('button', { name: /Sort the inbox/ })).toBeEnabled()
})

test('Retry keeps the notice and the focus while it reads', async () => {
  const user = userEvent.setup()
  answers.list = FAULTY
  const { list } = open('list')
  const retry = await within(list).findByRole('button', { name: 'Retry' })

  const read = pending()
  answers.list = read.answer
  await user.click(retry)
  expect(within(list).getByRole('alert')).toBeInTheDocument()
  expect(retry).toHaveAttribute('aria-busy', 'true')
  expect(retry).toHaveFocus()

  await act(async () => read.resolve(FAULTY))
  expect(retry).not.toHaveAttribute('aria-busy')
  expect(retry).toHaveFocus()
})

test('an older read that answers last does not replace a newer one', async () => {
  answers.list = FIXED
  const { store, list } = open('list')
  await within(list).findByRole('button', { name: /Sort the inbox/ })

  const older = pending()
  for (const answer of [older.answer, FIXED]) {
    answers.list = answer
    await act(async () => {
      automationEvents['schedules']!({ remote: REMOTE, payload: null }, store)
    })
  }
  await act(async () => older.resolve(FAULTY))

  expect(within(list).queryByRole('alert')).toBeNull()
  expect(within(list).getByRole('button', { name: /Sort the inbox/ })).toBeInTheDocument()
})

test.each(['answers', 'fails'])(
  'a Retry that %s after a vault switch leaves the new vault alone',
  async (end) => {
    const user = userEvent.setup()
    answers.list = FAULTY
    const { store, leave, list } = open('list')
    const retry = await within(list).findByRole('button', { name: 'Retry' })
    const left = pending()
    answers.list = left.answer
    await user.click(retry)

    const entered = pending()
    answers.list = entered.answer
    await act(async () => {
      leave()
      store.set(activeRemoteAtom, OTHER)
      onTestFinished(automationsVault(OTHER, store))
    })
    await act(async () => {
      if (end === 'answers') left.resolve(FAULTY)
      else left.reject(new Error('gone'))
    })
    expect(within(list).queryByRole('alert')).toBeNull()
    expect(within(list).getByRole('status')).toBeInTheDocument()

    await act(async () => entered.resolve(FIXED))
    expect(within(list).getByRole('button', { name: /Sort the inbox/ })).toBeInTheDocument()
  },
)

test('retired reads cannot replace or fail the same remote after re-entry', async () => {
  const first = pending()
  const retiredLoad = pending()
  const other = pending()
  const current = pending()
  answers.reads = [first.answer, retiredLoad.answer, other.answer, current.answer]
  const { store, leave, list } = open('list')
  const oldLoad = store.set(loadAutomationsAtom)

  leave()
  store.set(activeRemoteAtom, OTHER)
  const leaveOther = automationsVault(OTHER, store)
  await act(async () => {
    leaveOther()
    store.set(activeRemoteAtom, REMOTE)
  })
  const leaveCurrent = automationsVault(REMOTE, store)
  onTestFinished(leaveCurrent)

  await act(async () => first.resolve(FAULTY))
  expect(within(list).queryByRole('alert')).toBeNull()
  expect(within(list).getByRole('status')).toBeInTheDocument()

  await act(async () => retiredLoad.reject(new Error('retired vault failed')))
  await oldLoad
  expect(within(list).getByRole('status')).toBeInTheDocument()

  await act(async () => {
    other.resolve(FIXED)
    current.resolve(FIXED)
  })
  expect(within(list).queryByRole('alert')).toBeNull()
  expect(within(list).getByRole('button', { name: /Sort the inbox/ })).toBeInTheDocument()
})

test('the command menu offers a new automation only while the view does', async () => {
  const user = userEvent.setup()
  answers.list = FAULTY
  const { store, list } = open('list')
  const offered = () => store.get(automationMenuEntriesAtom).some((entry) => entry.id === 'new')
  const notice = await within(list).findByRole('alert')
  expect(offered()).toBe(false)

  answers.list = FIXED
  await user.click(within(notice).getByRole('button', { name: 'Retry' }))
  await within(list).findByRole('button', { name: /Sort the inbox/ })
  expect(offered()).toBe(true)
})
