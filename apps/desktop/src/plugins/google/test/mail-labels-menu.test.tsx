import { useState } from 'react'
import { createStore } from 'jotai'
import { act, cleanup, render, screen, waitFor } from '@/test/render'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { MailLabelsMenu } from '../renderer/mail-labels-menu'
import { mailLabelsChanged, useMailLabels } from '../renderer/use-mail-labels'
import { ThreadMenu, type ThreadActions } from '../renderer/thread-menu'
import { MAIL_LABELS, type MailLabelPreferences, type MailLabelState } from '../shared/mail-labels'

const cap = vi.hoisted(() => ({
  mailLabels: vi.fn(),
  changeMailLabel: vi.fn(),
  mailLabelPreferences: vi.fn(),
}))
vi.mock('../renderer/google-cap', () => ({ googleCap: cap }))
vi.mock('sonner', () => ({ toast: { error: vi.fn(), dismiss: vi.fn() } }))

let states: Record<string, MailLabelState>
let preferences: MailLabelPreferences
const actions: ThreadActions = {
  setRead: vi.fn(),
  toggleStar: vi.fn(),
  archive: vi.fn(),
  trash: vi.fn(),
  linkToTask: vi.fn(),
  canLinkToTask: true,
  openExternal: vi.fn(),
}

beforeEach(() => {
  vi.clearAllMocks()
  states = { thread: { labels: [], revision: 3 } }
  preferences = { enabled: [...MAIL_LABELS], automatic: false, approvedProvider: null, revision: 0 }
  cap.mailLabelPreferences.mockImplementation(async () => preferences)
  cap.mailLabels.mockImplementation(async (_remote, { ids }: { ids: string[] }) =>
    Object.fromEntries(ids.map((id) => [id, states[id] ?? { labels: [], revision: 0 }])),
  )
  cap.changeMailLabel.mockImplementation(async (_remote, input) => {
    const before = states[input.threadId]!
    if (input.expectedRevision !== before.revision) throw new Error('Revision conflict')
    const labels = new Set(before.labels)
    if (input.present) labels.add(input.label)
    else labels.delete(input.label)
    const next = { labels: [...labels], revision: before.revision + 1 }
    states[input.threadId] = next
    return next
  })
})
afterEach(cleanup)

function Controls({
  context = false,
  remote = 'vault',
  account = 'account',
}: {
  context?: boolean
  remote?: string
  account?: string
}) {
  const control = useMailLabels({ remote, accountSub: account, ids: ['thread'] })
  return (
    <>
      <output aria-label="Assigned labels">
        {control.get('thread')?.labels.join(',') ?? 'loading'}
      </output>
      {context ? (
        <ThreadMenu
          thread={{
            id: 'thread',
            subject: 'Message',
            webUrl: 'https://mail.google.com/thread',
            unread: true,
            starred: true,
            unsubscribeUrl: null,
          }}
          actions={actions}
          onOpen={() => {}}
          labels={control}
        >
          <Button>Message row</Button>
        </ThreadMenu>
      ) : (
        <MailLabelsMenu control={control} threadId="thread" />
      )}
    </>
  )
}

async function openLabels(user: ReturnType<typeof userEvent.setup>) {
  await waitFor(() =>
    expect(screen.getByLabelText('Assigned labels')).not.toHaveTextContent('loading'),
  )
  await user.click(screen.getByRole('button', { name: 'Personal labels' }))
}

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

test('manual menu supports multiple labels and removal of an assigned disabled label only', async () => {
  states.thread = { labels: ['fyi'], revision: 3 }
  preferences.enabled = ['reply-needed', 'action-needed']
  const user = userEvent.setup()
  render(<Controls />)
  await openLabels(user)
  expect(screen.getByRole('menuitemcheckbox', { name: 'FYI' })).toBeChecked()
  expect(screen.getByRole('menuitemcheckbox', { name: 'Notification' })).toHaveAttribute(
    'aria-disabled',
    'true',
  )
  await user.click(screen.getByRole('menuitemcheckbox', { name: 'Reply needed' }))
  await user.click(screen.getByRole('menuitemcheckbox', { name: 'Action needed' }))
  await user.click(screen.getByRole('menuitemcheckbox', { name: 'FYI' }))
  await waitFor(() => expect(states.thread?.labels).toEqual(['reply-needed', 'action-needed']))
  expect(screen.getByRole('menuitemcheckbox', { name: 'FYI' })).toHaveAttribute(
    'aria-disabled',
    'true',
  )
})

test('rapid changes wait for the preceding revision and preserve the final manual choice', async () => {
  const user = userEvent.setup()
  const first = deferred<MailLabelState>()
  const write = cap.changeMailLabel.getMockImplementation()!
  cap.changeMailLabel.mockImplementationOnce(() => first.promise)
  render(<Controls />)
  await openLabels(user)
  await user.click(screen.getByRole('menuitemcheckbox', { name: 'Reply needed' }))
  await user.click(screen.getByRole('menuitemcheckbox', { name: 'Reply needed' }))
  await user.click(screen.getByRole('menuitemcheckbox', { name: 'Action needed' }))
  expect(cap.changeMailLabel).toHaveBeenCalledTimes(1)
  await act(async () => {
    states.thread = { labels: ['reply-needed'], revision: 4 }
    first.resolve(states.thread)
  })
  cap.changeMailLabel.mockImplementation(write)
  await waitFor(() => expect(states.thread?.labels).toEqual(['action-needed']))
  expect(screen.getByRole('menuitemcheckbox', { name: 'Reply needed' })).not.toBeChecked()
})

test('row submenu changes labels without losing star and task actions', async () => {
  const user = userEvent.setup()
  render(<Controls context />)
  await waitFor(() =>
    expect(screen.getByLabelText('Assigned labels')).not.toHaveTextContent('loading'),
  )
  await user.pointer({
    target: screen.getByRole('button', { name: 'Message row' }),
    keys: '[MouseRight]',
  })
  expect(screen.getByRole('menuitem', { name: 'Unstar' })).toBeInTheDocument()
  expect(screen.getByRole('menuitem', { name: 'Link to task' })).toBeInTheDocument()
  screen.getByRole('menuitem', { name: 'Personal labels' }).focus()
  await user.keyboard('{ArrowRight}')
  await user.click(await screen.findByRole('menuitemcheckbox', { name: 'Decision needed' }))
  await waitFor(() => expect(states.thread?.labels).toEqual(['decision-needed']))
})

test('late label reads cannot enter a different account or vault', async () => {
  const old = deferred<Record<string, MailLabelState>>()
  cap.mailLabels.mockImplementationOnce(() => old.promise)
  const view = render(<Controls />)
  await waitFor(() => expect(cap.mailLabels).toHaveBeenCalledTimes(1))
  view.rerender(<Controls remote="another-vault" account="another-account" />)
  await waitFor(() =>
    expect(screen.getByLabelText('Assigned labels')).not.toHaveTextContent('loading'),
  )
  await act(async () => old.resolve({ thread: { labels: ['fyi'], revision: 50 } }))
  expect(screen.getByLabelText('Assigned labels')).not.toHaveTextContent('fyi')
})

test('failed writes roll back and Retry reconciles before reapplying the manual choice', async () => {
  cap.changeMailLabel.mockRejectedValueOnce(new Error('Revision conflict'))
  const user = userEvent.setup()
  render(<Controls />)
  await openLabels(user)
  await user.click(screen.getByRole('menuitemcheckbox', { name: 'Reply needed' }))
  await waitFor(() => expect(toast.error).toHaveBeenCalled())
  expect(screen.getByRole('menuitemcheckbox', { name: 'Reply needed' })).not.toBeChecked()
  states.thread = { labels: ['fyi'], revision: 7 }
  const options = vi.mocked(toast.error).mock.calls.at(-1)?.[1]
  await act(async () => {
    const action = options?.action
    if (
      action &&
      typeof action === 'object' &&
      'onClick' in action &&
      typeof action.onClick === 'function'
    )
      action.onClick({} as never)
  })
  await waitFor(() => expect(states.thread?.labels).toEqual(['fyi', 'reply-needed']))
})

function ManyThreads() {
  const [ids] = useState(() => Array.from({ length: 205 }, (_, i) => `thread-${i}`))
  const control = useMailLabels({ remote: 'vault', accountSub: 'account', ids })
  return <output aria-label="Last labels">{control.get('thread-204') ? 'ready' : 'loading'}</output>
}

test('a list loads annotations in bounded batches instead of a request per row', async () => {
  render(<ManyThreads />)
  await waitFor(() => expect(screen.getByLabelText('Last labels')).toHaveTextContent('ready'))
  const batches: string[][] = cap.mailLabels.mock.calls.map((call) => call[1].ids)
  expect(batches.length).toBeLessThan(205)
  expect(batches.every((batch) => batch.length <= 200)).toBe(true)
  expect(new Set(batches.flat()).size).toBe(205)
})

test('main label events refresh only the matching vault and account', async () => {
  render(<Controls />)
  await waitFor(() =>
    expect(screen.getByLabelText('Assigned labels')).not.toHaveTextContent('loading'),
  )
  const store = createStore()
  await act(async () => {
    mailLabelsChanged(
      { remote: 'another-vault', payload: { expectedAccountSub: 'account' } },
      store,
    )
    mailLabelsChanged(
      { remote: 'vault', payload: { expectedAccountSub: 'another-account' } },
      store,
    )
  })
  expect(cap.mailLabels).toHaveBeenCalledTimes(1)
  states.thread = { labels: ['notification'], revision: 4 }
  await act(async () => {
    mailLabelsChanged({ remote: 'vault', payload: { expectedAccountSub: 'account' } }, store)
  })
  await waitFor(() =>
    expect(screen.getByLabelText('Assigned labels')).toHaveTextContent('notification'),
  )
})

test('switching account retires queued changes and ignores the old write response', async () => {
  const pending = deferred<MailLabelState>()
  cap.changeMailLabel.mockImplementationOnce(() => pending.promise)
  const user = userEvent.setup()
  const view = render(<Controls />)
  await openLabels(user)
  await user.click(screen.getByRole('menuitemcheckbox', { name: 'Reply needed' }))
  await user.click(screen.getByRole('menuitemcheckbox', { name: 'Action needed' }))
  view.rerender(<Controls account="another-account" />)
  await waitFor(() =>
    expect(screen.getByLabelText('Assigned labels')).not.toHaveTextContent('loading'),
  )
  await act(async () => pending.resolve({ labels: ['reply-needed'], revision: 4 }))
  expect(cap.changeMailLabel).toHaveBeenCalledTimes(1)
  expect(screen.getByLabelText('Assigned labels')).not.toHaveTextContent('reply-needed')
  expect(screen.getByLabelText('Assigned labels')).not.toHaveTextContent('action-needed')
})
