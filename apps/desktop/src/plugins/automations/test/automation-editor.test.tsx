import { act, render, screen, within } from '@/test/render'
import userEvent from '@testing-library/user-event'
import { Provider, createStore } from 'jotai'
import { toast } from 'sonner'
import { beforeEach, expect, test, vi } from 'vitest'
import { activeRemoteAtom } from '@/plugin-api'
import { Toaster } from '@/components/ui/sonner'
import { AutomationEditor } from '../renderer/automation-editor'
import {
  automationsFaultAtom,
  lastReadAutomationsAtom,
  openAutomationAtom,
  selectAutomationAtom,
} from '../renderer/state'
import { draftOf } from '../renderer/automation-draft'
import type { RunRecord, ScheduleSummary } from '../renderer/schedules-cap'

const run = vi.hoisted(() => vi.fn())
const status = vi.hoisted(() => vi.fn())
vi.mock('@/lib/trpc', () => ({
  trpc: { cap: { run: { mutate: (input: unknown) => run(input) } } },
}))

const SUMMARY: ScheduleSummary = {
  path: '.holi/schedules/inbox.local.md',
  slug: 'inbox',
  local: true,
  name: 'Sort the inbox',
  status: 'off',
  crons: ['0 9 * * 1-5'],
  on: [{ source: 'file', glob: 'inbox/**', changed: false }],
  allow: [],
  prompt: 'Sort what came in.',
  fingerprint: 'abc',
  revision: 'revision-a',
  runs: [
    {
      at: '2026-10-24T09:00:00Z',
      trigger: 'event',
      outcome: 'started',
      cause: 'file "inbox/a.md" added',
    },
  ],
}

const accountA = { sub: 'account-a', email: 'ada@example.com', missingScopes: [] }
const accountB = { sub: 'account-b', email: 'grace@example.com', missingScopes: [] }

beforeEach(() => {
  toast.dismiss()
  run.mockReset()
  status.mockReset().mockResolvedValue({
    account: null,
    currentSub: null,
    defaultSub: accountA.sub,
    missingScopes: [],
    needsReconnect: false,
    accounts: [accountA, accountB],
  })
  run.mockImplementation(
    async ({ name, paramsJson, remote }: { name: string; paramsJson?: string; remote: string }) => {
      if (name === 'holis.list') return []
      if (name === 'agent.vaultRun')
        return { holiCommands: true, beyondRules: 'asks', reports: 'command' }
      if (name === 'google.status') return status(remote)
      if (name === 'schedules.save')
        return {
          ...SUMMARY,
          ...JSON.parse(paramsJson!).draft,
          status: 'changed',
          fingerprint: 'saved-fingerprint',
        }
      return { ok: true, fingerprint: 'saved-fingerprint' }
    },
  )
})

function setup(summary = SUMMARY, active = false) {
  const store = createStore()
  store.set(activeRemoteAtom, 'syv/vault')
  const view = render(
    <Provider store={store}>
      <AutomationEditor summary={summary} initial={{ ...draftOf(summary), active }} />
      <Toaster />
    </Provider>,
  )
  return { store, ...view }
}

test('a one-off needs no additional trigger to save edited instructions', async () => {
  const user = userEvent.setup()
  const { crons: _, on: _on, ...base } = SUMMARY
  setup({ ...base, at: '2031-07-14T15:00' })
  expect(screen.getByText(/2031-07-14 15:00/)).toBeVisible()
  await user.type(screen.getByDisplayValue(SUMMARY.prompt!), ' More.')
  await user.click(screen.getByRole('button', { name: 'Save' }))
  expect(savedDraft()).toMatchObject({ crons: [], prompt: 'Sort what came in. More.' })
})

function savedDraft() {
  return JSON.parse(run.mock.calls.find(([call]) => call.name === 'schedules.save')![0].paramsJson)
    .draft
}

async function chooseAccount(user: ReturnType<typeof userEvent.setup>, email: string) {
  await user.click(await screen.findByRole('combobox', { name: 'Watched Google account' }))
  await user.click(await screen.findByRole('option', { name: email }))
}

test("a file's events show beside its times, and an added one saves with them", async () => {
  const user = userEvent.setup()
  setup()
  const triggers = screen.getByRole('region', { name: 'Triggers' })
  const file = triggers.querySelector<HTMLElement>("[data-event-trigger='file']")!
  expect(within(file).getByRole('textbox', { name: 'Folder or files' })).toHaveValue('inbox/**')

  await user.click(within(triggers).getByRole('button', { name: 'Add trigger' }))
  await user.click(await screen.findByRole('menuitem', { name: 'Before a calendar event' }))
  expect(triggers.querySelector("[data-event-trigger='calendar']")).not.toBeNull()

  await user.click(screen.getByRole('button', { name: 'Save' }))
  await vi.waitFor(() =>
    expect(run).toHaveBeenCalledWith(expect.objectContaining({ name: 'schedules.save' })),
  )
  const call = run.mock.calls.find(([c]) => c.name === 'schedules.save')![0]
  expect(JSON.parse(call.paramsJson)).toMatchObject({ revision: 'revision-a' })
  expect(JSON.parse(call.paramsJson).draft).toMatchObject({
    crons: ['0 9 * * 1-5'],
    on: [
      { source: 'file', glob: 'inbox/**', changed: false },
      { source: 'calendar', before: 30 },
    ],
  })
})

test('a glob outside the vault is refused before saving', async () => {
  const user = userEvent.setup()
  setup()
  const field = screen.getByRole('textbox', { name: 'Folder or files' })
  await user.clear(field)
  await user.type(field, '../out')
  expect(screen.getByText(/a glob inside the vault/)).toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled()
})

test('choosing a nondefault mail account survives query edits and Save', async () => {
  const user = userEvent.setup()
  const { unmount } = setup({ ...SUMMARY, on: [{ source: 'mail', query: 'from:' }] })
  await chooseAccount(user, 'grace@example.com')
  const query = screen.getByRole('textbox', { name: 'Gmail search' })
  await user.clear(query)
  await user.type(query, 'from:ada@example.com')
  await user.click(screen.getByRole('button', { name: 'Save' }))
  await vi.waitFor(() =>
    expect(run).toHaveBeenCalledWith(expect.objectContaining({ name: 'schedules.save' })),
  )
  expect(savedDraft().on).toEqual([
    { source: 'mail', account: 'account-b', query: 'from:ada@example.com' },
  ])
  const saved = { ...SUMMARY, ...savedDraft() }
  unmount()
  setup(saved)
  expect(await screen.findByRole('combobox', { name: 'Watched Google account' })).toHaveTextContent(
    'grace@example.com',
  )
  expect(screen.getByRole('textbox', { name: 'Gmail search' })).toHaveValue('from:ada@example.com')
})

test('choosing a nondefault calendar account survives lead edits and Save', async () => {
  const user = userEvent.setup()
  setup({ ...SUMMARY, on: [{ source: 'calendar', account: undefined, before: 30 }] })
  await chooseAccount(user, 'grace@example.com')
  await user.click(screen.getByRole('combobox', { name: 'How long before' }))
  await user.click(await screen.findByRole('option', { name: '1 h before' }))
  await user.click(screen.getByRole('button', { name: 'Save' }))
  await vi.waitFor(() =>
    expect(run).toHaveBeenCalledWith(expect.objectContaining({ name: 'schedules.save' })),
  )
  expect(savedDraft().on).toEqual([{ source: 'calendar', account: 'account-b', before: 60 }])
})

test('a saved account is shown on reopening the editor', async () => {
  const summary = {
    ...SUMMARY,
    on: [{ source: 'mail' as const, account: 'account-b', query: 'is:unread' }],
  }
  setup(summary)
  expect(await screen.findByRole('combobox', { name: 'Watched Google account' })).toHaveTextContent(
    'grace@example.com',
  )
  expect(screen.getByRole('textbox', { name: 'Gmail search' })).toHaveValue('is:unread')
})

test('an account edit to an active automation approves its saved fingerprint', async () => {
  const user = userEvent.setup()
  setup(
    { ...SUMMARY, status: 'on', on: [{ source: 'mail', account: 'account-a', query: 'from:' }] },
    true,
  )
  await chooseAccount(user, 'grace@example.com')
  await user.click(screen.getByRole('button', { name: 'Save' }))
  await vi.waitFor(() =>
    expect(run).toHaveBeenCalledWith(expect.objectContaining({ name: 'schedules.enable' })),
  )
  const enable = run.mock.calls.find(([call]) => call.name === 'schedules.enable')![0]
  expect(JSON.parse(enable.paramsJson)).toEqual({
    schedule: SUMMARY.path,
    fingerprint: 'saved-fingerprint',
  })
  expect(savedDraft().allow).toEqual([])
})

test('unavailable saved accounts stay editable and foreign accounts are not offered', async () => {
  const user = userEvent.setup()
  status.mockResolvedValue({
    account: null,
    currentSub: null,
    defaultSub: accountA.sub,
    missingScopes: [],
    needsReconnect: false,
    accounts: [accountA],
  })
  setup({ ...SUMMARY, on: [{ source: 'mail', account: 'legacy-account', query: 'from:' }] })
  const picker = await screen.findByRole('combobox', { name: 'Watched Google account' })
  expect(picker).toHaveTextContent('legacy-account')
  await user.click(picker)
  expect(screen.getByRole('option', { name: /legacy-account/ })).toBeInTheDocument()
  expect(screen.queryByRole('option', { name: 'foreign@example.com' })).not.toBeInTheDocument()
  await user.keyboard('{Escape}')
  await user.type(screen.getByRole('textbox', { name: 'Gmail search' }), 'updated')
  await user.click(screen.getByRole('button', { name: 'Save' }))
  await vi.waitFor(() =>
    expect(run).toHaveBeenCalledWith(expect.objectContaining({ name: 'schedules.save' })),
  )
  expect(savedDraft().on[0].account).toBe('legacy-account')
})

test('account list errors can be retried', async () => {
  const user = userEvent.setup()
  status.mockRejectedValueOnce(new Error('offline')).mockResolvedValue({
    account: null,
    currentSub: null,
    defaultSub: accountA.sub,
    missingScopes: [],
    needsReconnect: false,
    accounts: [accountA, accountB],
  })
  setup({ ...SUMMARY, on: [{ source: 'mail', query: 'from:' }] })
  await user.click(await screen.findByRole('button', { name: 'Retry' }))
  expect(
    await screen.findByRole('combobox', { name: 'Watched Google account' }),
  ).toBeInTheDocument()
})

test('stale account responses do not replace the active vault list or update an unmounted editor', async () => {
  const pending: ((value: unknown) => void)[] = []
  status.mockImplementation(() => new Promise((resolve) => pending.push(resolve)))
  const { store, unmount } = setup({
    ...SUMMARY,
    on: [{ source: 'mail', account: 'account-b', query: 'from:' }],
  })
  await vi.waitFor(() => expect(pending).toHaveLength(1))
  await act(async () => {
    store.set(activeRemoteAtom, 'other/vault')
  })
  await vi.waitFor(() => expect(pending).toHaveLength(2))
  await act(async () => {
    store.set(activeRemoteAtom, 'syv/vault')
  })
  await vi.waitFor(() => expect(pending).toHaveLength(3))
  await act(async () => {
    pending[0]!({ accounts: [{ sub: 'stale', email: 'stale@example.com', missingScopes: [] }] })
    pending[1]!({ accounts: [{ sub: 'other', email: 'other@example.com', missingScopes: [] }] })
    pending[2]!({ accounts: [accountB] })
  })
  expect(await screen.findByRole('combobox', { name: 'Watched Google account' })).toHaveTextContent(
    'grace@example.com',
  )
  unmount()
  await act(async () => {
    pending[0]!({ accounts: [{ sub: 'late', email: 'late@example.com', missingScopes: [] }] })
  })
})

test('a saved schedule stays selected if credential storage refuses activation', async () => {
  const user = userEvent.setup()
  const store = createStore()
  store.set(activeRemoteAtom, 'syv/vault')
  run.mockImplementation(async ({ name }) => {
    if (name === 'schedules.enable') throw new Error('Storage unavailable')
    if (name === 'schedules.save') return SUMMARY
    return []
  })
  const notice = vi.spyOn(toast, 'error')
  render(
    <Provider store={store}>
      <AutomationEditor summary={undefined} initial={{ ...draftOf(SUMMARY), active: true }} />
    </Provider>,
  )
  await user.click(screen.getByRole('button', { name: 'Create' }))
  await vi.waitFor(() =>
    expect(notice).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ description: 'Storage unavailable' }),
    ),
  )
  expect(store.get(openAutomationAtom)).toBe(SUMMARY.path)
  notice.mockRestore()
})

test('creating an active schedule approves its saved fingerprint', async () => {
  const user = userEvent.setup()
  const store = createStore()
  store.set(activeRemoteAtom, 'syv/vault')
  render(
    <Provider store={store}>
      <AutomationEditor summary={undefined} initial={{ ...draftOf(SUMMARY), active: true }} />
    </Provider>,
  )
  await user.click(screen.getByRole('button', { name: 'Create' }))
  await vi.waitFor(() =>
    expect(run).toHaveBeenCalledWith(expect.objectContaining({ name: 'schedules.enable' })),
  )
})

test('an active schedule exposes provider limits before it can be enabled', async () => {
  const user = userEvent.setup()
  const store = createStore()
  store.set(activeRemoteAtom, 'syv/vault')
  run.mockImplementation(async ({ name, paramsJson }: { name: string; paramsJson?: string }) => {
    if (name === 'holis.list') return []
    if (name === 'agent.vaultRun')
      return { holiCommands: false, beyondRules: 'unchecked', reports: 'last-message' }
    if (name === 'schedules.save')
      return {
        ...SUMMARY,
        ...JSON.parse(paramsJson!).draft,
        status: 'changed',
        fingerprint: 'saved-fingerprint',
      }
    return { ok: true }
  })
  const draft = { ...draftOf(SUMMARY), active: true }
  render(
    <Provider store={store}>
      <AutomationEditor summary={undefined} initial={draft} />
    </Provider>,
  )
  expect(await screen.findByRole('note')).toHaveTextContent(
    'does not ask and does not enforce configured rules',
  )
  const create = screen.getByRole('button', { name: 'Create' })
  expect(create).toBeEnabled()
  await user.click(create)
  await vi.waitFor(() =>
    expect(run).toHaveBeenCalledWith(expect.objectContaining({ name: 'schedules.enable' })),
  )
})

test('an existing schedule cannot be enabled before its execution limits resolve', async () => {
  const user = userEvent.setup()
  const store = createStore()
  store.set(activeRemoteAtom, 'syv/vault')
  let resolve!: (value: unknown) => void
  const capability = new Promise((answer) => (resolve = answer))
  run.mockImplementation(async ({ name }: { name: string }) => {
    if (name === 'holis.list') return []
    if (name === 'agent.vaultRun') return capability
    return { ok: true }
  })
  render(
    <Provider store={store}>
      <AutomationEditor
        summary={{ ...SUMMARY, status: 'off' }}
        initial={{ ...draftOf(SUMMARY), active: false }}
      />
    </Provider>,
  )
  const active = screen.getByRole('switch', { name: 'Active on this machine' })
  expect(active).toBeDisabled()
  await user.click(active)
  expect(run).not.toHaveBeenCalledWith(expect.objectContaining({ name: 'schedules.enable' }))
  await act(async () =>
    resolve({ holiCommands: false, beyondRules: 'refused', reports: 'command' }),
  )
  await screen.findByText(/does not ask; writes are limited by the configured rules/)
  await user.click(active)
  await vi.waitFor(() =>
    expect(run).toHaveBeenCalledWith(expect.objectContaining({ name: 'schedules.enable' })),
  )
})

test('typing a second permission keeps the line break and spaces in the rule', async () => {
  const user = userEvent.setup()
  setup()
  await user.click(screen.getByRole('button', { name: 'No extra rules' }))
  const field = screen.getByRole('textbox', { name: 'Allowed without asking' })
  await user.type(field, 'Edit(inbox/**){Enter}Bash(holi google read:*)')
  expect(field).toHaveValue('Edit(inbox/**)\nBash(holi google read:*)')
})

test('a refreshed revision cannot be written back even if disk reverts', async () => {
  const user = userEvent.setup()
  const { rerender, store } = setup()
  await user.click(screen.getByRole('combobox', { name: 'Model' }))
  await user.click(await screen.findByRole('option', { name: 'Sonnet' }))
  const newer = { ...SUMMARY, revision: 'newer', prompt: 'Other prompt' }
  rerender(
    <Provider store={store}>
      <AutomationEditor summary={newer} initial={draftOf(newer)} />
    </Provider>,
  )
  expect(screen.getByRole('combobox', { name: 'Model' })).toHaveTextContent('Sonnet')
  await user.type(screen.getByRole('textbox', { name: 'Instructions' }), ' with edits')
  rerender(
    <Provider store={store}>
      <AutomationEditor summary={SUMMARY} initial={draftOf(SUMMARY)} />
    </Provider>,
  )
  await user.click(screen.getByRole('button', { name: 'Save' }))
  expect(screen.getByRole('alert')).toHaveTextContent(/changed/)
  expect(run).not.toHaveBeenCalledWith(expect.objectContaining({ name: 'schedules.save' }))
  await user.click(screen.getByRole('button', { name: 'Reset' }))
  expect(screen.getByRole('textbox', { name: 'Instructions' })).toHaveValue(SUMMARY.prompt)
})

test('a refresh updates untouched fields while preserving edits and optional clears', async () => {
  const user = userEvent.setup()
  const { rerender, store } = setup({ ...SUMMARY, holi: 'writer' })
  await user.clear(screen.getByRole('textbox', { name: 'Automation name' }))
  await user.type(screen.getByRole('textbox', { name: 'Automation name' }), 'My inbox')
  await user.click(screen.getByRole('button', { name: 'Carried out by writer' }))
  await user.click(
    await screen.findByRole('option', { name: /Uses this machine’s configured agent/ }),
  )
  const updated = {
    ...SUMMARY,
    holi: 'other',
    prompt: 'Updated prompt',
    allow: ['Edit(inbox/**)'],
  }
  rerender(
    <Provider store={store}>
      <AutomationEditor summary={updated} initial={draftOf(updated)} />
    </Provider>,
  )
  expect(screen.getByRole('textbox', { name: 'Automation name' })).toHaveValue('My inbox')
  expect(screen.getByRole('textbox', { name: 'Instructions' })).toHaveValue('Updated prompt')
  await user.click(screen.getByRole('button', { name: /1 allowed/ }))
  expect(screen.getByRole('textbox', { name: 'Allowed without asking' })).toHaveValue(
    'Edit(inbox/**)',
  )
  await user.click(screen.getByRole('button', { name: 'Save' }))
  await vi.waitFor(() =>
    expect(run).toHaveBeenCalledWith(expect.objectContaining({ name: 'schedules.save' })),
  )
  expect(savedDraft()).toMatchObject({
    name: 'My inbox',
    prompt: 'Updated prompt',
    allow: ['Edit(inbox/**)'],
  })
  expect(savedDraft()).not.toHaveProperty('holi')
  const call = run.mock.calls.find(([c]) => c.name === 'schedules.save')![0]
  expect(JSON.parse(call.paramsJson).revision).toBe(SUMMARY.revision)
})

test('a refresh that disables a schedule does not infer renewed approval from stale Active', async () => {
  const user = userEvent.setup()
  const { rerender, store } = setup({ ...SUMMARY, status: 'on' }, true)
  await user.type(screen.getByRole('textbox', { name: 'Instructions' }), ' More.')
  const refreshed = { ...SUMMARY, status: 'changed' as const }
  rerender(
    <Provider store={store}>
      <AutomationEditor summary={refreshed} initial={draftOf(refreshed)} />
    </Provider>,
  )
  expect(screen.getByRole('switch', { name: 'Active on this machine' })).not.toBeChecked()
  await user.click(screen.getByRole('button', { name: 'Save' }))
  await vi.waitFor(() =>
    expect(run).toHaveBeenCalledWith(expect.objectContaining({ name: 'schedules.save' })),
  )
  expect(run).not.toHaveBeenCalledWith(expect.objectContaining({ name: 'schedules.enable' }))
})

test('a folder fault blocks the immediate Active mutation', async () => {
  const user = userEvent.setup()
  const { store } = setup()
  await act(async () => {
    store.set(automationsFaultAtom, 'The schedules folder cannot be read.')
  })
  const active = screen.getByRole('switch', { name: 'Active on this machine' })
  expect(active).toBeDisabled()
  await user.click(active)
  expect(run).not.toHaveBeenCalledWith(expect.objectContaining({ name: 'schedules.enable' }))
})

test('a rejected disable restores Active without losing edits', async () => {
  const user = userEvent.setup()
  setup({ ...SUMMARY, status: 'on' }, true)
  const instructions = screen.getByRole('textbox', { name: 'Instructions' })
  let reject!: (error: Error) => void
  const disabling = new Promise<unknown>((_resolve, no) => (reject = no))
  run.mockImplementationOnce(() => disabling)
  await user.click(screen.getByRole('switch', { name: 'Active on this machine' }))
  await vi.waitFor(() =>
    expect(run).toHaveBeenCalledWith(expect.objectContaining({ name: 'schedules.disable' })),
  )
  await user.type(instructions, ' Keep the receipts.')
  await act(async () => reject(new Error('The schedules folder cannot be read.')))
  expect(await screen.findByRole('alert')).toHaveTextContent('The schedules folder cannot be read.')
  expect(screen.getByRole('switch', { name: 'Active on this machine' })).toBeChecked()
  expect(instructions).toHaveValue('Sort what came in. Keep the receipts.')
})

const SKIPPED: RunRecord = {
  at: '2026-10-24T10:00:00Z',
  trigger: 'manual',
  outcome: 'skipped',
  message: 'The reason main gave.',
}

const toasts = () => document.querySelectorAll('[data-sonner-toast]')

test('a Run now that was skipped says why', async () => {
  const user = userEvent.setup()
  setup({ ...SUMMARY, status: 'on' }, true)
  run.mockResolvedValueOnce(SKIPPED)
  await user.click(screen.getByRole('button', { name: 'Run now' }))
  await vi.waitFor(() => expect(toasts()).toHaveLength(1))
  expect(toasts()[0]).toHaveTextContent(SKIPPED.message!)
})

test('a skipped run says nothing in the vault opened since', async () => {
  const user = userEvent.setup()
  const { store } = setup({ ...SUMMARY, status: 'on' }, true)
  let answer!: (record: RunRecord) => void
  run.mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)))
  await user.click(screen.getByRole('button', { name: 'Run now' }))
  await act(async () => {
    store.set(activeRemoteAtom, 'other/vault')
  })
  await act(async () => answer(SKIPPED))
  expect(toasts()).toHaveLength(0)
})

test('its file is on the page, with what does not show written out', () => {
  const { unmount } = setup()
  expect(screen.getByText(SUMMARY.path)).toBeInTheDocument()
  unmount()
  setup({ ...SUMMARY, status: 'invalid', path: '.holi/schedules/in\u200bbox.local.md' })
  expect(screen.getByText(/in\\u200bbox/)).toBeInTheDocument()
})

test('a run events started reads Event, with its cause', async () => {
  const user = userEvent.setup()
  setup()
  const history = screen.queryByRole('list', { name: 'Run history' })
  if (history === null) await user.click(screen.getByRole('tab', { name: /Run history|History/ }))
  const list = await screen.findByRole('list', { name: 'Run history' })
  expect(list).toHaveTextContent('Event · file "inbox/a.md" added')
})

test('legacy accountless mail stays editable without choosing the default', async () => {
  const user = userEvent.setup()
  setup({ ...SUMMARY, on: [{ source: 'mail', query: 'from:' }] })
  expect(await screen.findByRole('combobox', { name: 'Watched Google account' })).toHaveTextContent(
    'Choose account',
  )
  await user.type(screen.getByRole('textbox', { name: 'Gmail search' }), 'ada')
  await user.click(screen.getByRole('button', { name: 'Save' }))
  await vi.waitFor(() =>
    expect(run).toHaveBeenCalledWith(expect.objectContaining({ name: 'schedules.save' })),
  )
  expect(savedDraft().on).toEqual([{ source: 'mail', query: 'from:ada' }])
})

test('an empty account list retains the saved id and offers Connections', async () => {
  status.mockResolvedValue({
    account: null,
    currentSub: null,
    defaultSub: null,
    missingScopes: [],
    needsReconnect: false,
    accounts: [],
  })
  setup({ ...SUMMARY, on: [{ source: 'calendar', before: 30, account: 'removed-account' }] })
  expect(await screen.findByRole('combobox', { name: 'Watched Google account' })).toHaveTextContent(
    'removed-account',
  )
  expect(screen.getByRole('button', { name: 'Open Connections' })).toBeEnabled()
  expect(screen.getByText('No Google accounts connected.')).toBeInTheDocument()
})

test('watching an owned connection does not require missing outgoing scopes', async () => {
  const user = userEvent.setup()
  status.mockResolvedValue({
    account: accountA,
    currentSub: accountA.sub,
    defaultSub: accountA.sub,
    missingScopes: [],
    needsReconnect: false,
    accounts: [
      accountA,
      { ...accountB, missingScopes: ['https://www.googleapis.com/auth/gmail.send'] },
    ],
  })
  setup({
    ...SUMMARY,
    allow: ['Bash(holi google read:*)'],
    on: [{ source: 'mail', query: 'is:unread' }],
  })
  await chooseAccount(user, 'grace@example.com')
  await user.click(screen.getByRole('button', { name: 'Save' }))
  await vi.waitFor(() =>
    expect(run).toHaveBeenCalledWith(expect.objectContaining({ name: 'schedules.save' })),
  )
  expect(savedDraft().on[0].account).toBe('account-b')
  expect(savedDraft().allow).toEqual(['Bash(holi google read:*)'])
})

test('an approved automation that waits for the default agent shows on, and turns off', async () => {
  const { fingerprint: _none, ...rest } = SUMMARY
  const summary: ScheduleSummary = { ...rest, status: 'invalid', error: 'Unknown', waiting: true }
  setup(summary, draftOf(summary).active)
  const active = screen.getByRole('switch', { name: 'Active on this machine' })
  expect(active).toBeChecked()
  await userEvent.setup().click(active)
  await vi.waitFor(() =>
    expect(run).toHaveBeenCalledWith(expect.objectContaining({ name: 'schedules.disable' })),
  )
})

async function deleting() {
  const user = userEvent.setup()
  let settle!: { resolve: () => void; reject: (error: Error) => void }
  const answer = run.getMockImplementation()!
  run.mockImplementation((input: { name: string }) =>
    input.name === 'schedules.remove'
      ? new Promise((resolve, reject) => {
          settle = { resolve: () => resolve({ ok: true }), reject }
        })
      : answer(input),
  )
  const view = setup()
  act(() => {
    view.store.set(lastReadAutomationsAtom, [SUMMARY])
    view.store.set(selectAutomationAtom, SUMMARY.path)
  })
  await user.click(screen.getByRole('button', { name: 'More' }))
  await user.click(await screen.findByRole('menuitem', { name: /Delete/ }))
  await user.click(screen.getByRole('button', { name: /^Delet/ }))
  return { ...view, settle: () => settle }
}

test('a delete under way can be neither confirmed again nor cancelled', async () => {
  const { store, settle } = await deleting()
  expect(screen.getByRole('button', { name: /^Delet/ })).toBeDisabled()
  expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull()
  await act(async () => settle().resolve())
  expect(store.get(openAutomationAtom)).toBe('list')
})

test('a delete that ends leaves the automation opened meanwhile open', async () => {
  const { store, settle } = await deleting()
  act(() => store.set(selectAutomationAtom, 'other'))
  await act(async () => settle().resolve())
  expect(store.get(openAutomationAtom)).toBe('other')
})

test('a refused delete is told where the person is', async () => {
  const toastError = vi.spyOn(toast, 'error')
  const here = await deleting()
  await act(async () => here.settle().reject(new Error('It may still be going.')))
  expect(screen.getByText('It may still be going.')).toBeInTheDocument()
  expect(toastError).not.toHaveBeenCalled()
  here.unmount()
  const left = await deleting()
  left.unmount()
  await act(async () => left.settle().reject(new Error('It may still be going.')))
  expect(toastError).toHaveBeenCalledTimes(1)
  toastError.mockRestore()
})
