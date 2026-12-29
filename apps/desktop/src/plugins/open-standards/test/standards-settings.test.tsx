import { afterEach, expect, test, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@/test/render'
import { activeRemoteAtom } from '@/plugin-api'
import { createStore, Provider } from 'jotai'

const calls = vi.hoisted(() => ({
  list: vi.fn(),
  connect: vi.fn(),
  reconnect: vi.fn(),
  preview: vi.fn(),
  unlink: vi.fn(),
  remove: vi.fn(),
}))

vi.mock('@/plugin-api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/plugin-api')>()
  return {
    ...actual,
    capClient: () => calls,
  }
})

import { StandardsSettings } from '../renderer/standards-settings'

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

test('only discovers explicitly selected services and derives safe endpoints from HTTPS', async () => {
  calls.list.mockResolvedValue({ connections: [], failures: {} })
  calls.connect.mockResolvedValue({ connections: [], failures: {} })
  const store = createStore()
  store.set(activeRemoteAtom, 'ada/vault')
  render(
    <Provider store={store}>
      <StandardsSettings />
    </Provider>,
  )

  fireEvent.change(screen.getByLabelText('Username'), { target: { value: 'ada' } })
  fireEvent.click(screen.getByLabelText('Calendar (CalDAV)'))
  fireEvent.change(screen.getByLabelText('Server URL (optional)'), {
    target: { value: 'https://mail.example.test/' },
  })
  await waitFor(() =>
    expect(
      screen.getByRole('button', { name: 'Discover and connect' }).hasAttribute('disabled'),
    ).toBe(false),
  )
  fireEvent.click(screen.getByRole('button', { name: 'Discover and connect' }))

  await waitFor(() =>
    expect(calls.connect).toHaveBeenCalledWith('ada/vault', {
      server: undefined,
      username: 'ada',
      endpoints: {
        calendar: 'https://mail.example.test/.well-known/caldav',
      },
    }),
  )
})

test('connects configured endpoints and displays partial service results', async () => {
  calls.list.mockResolvedValue({ connections: [], failures: {} })
  calls.connect.mockResolvedValue({
    connections: [
      {
        account: 'mail:ada',
        kind: 'mail',
        label: 'Ada Mail',
        username: 'ada@example.test',
        origin: 'https://mail.example',
        connected: true,
      },
    ],
    failures: { calendar: 'missing' },
  })
  const store = createStore()
  store.set(activeRemoteAtom, 'ada/vault')
  render(
    <Provider store={store}>
      <StandardsSettings />
    </Provider>,
  )

  fireEvent.change(screen.getByLabelText('Username'), { target: { value: 'ada' } })
  fireEvent.click(screen.getByLabelText('Mail (JMAP)'))
  fireEvent.change(screen.getByLabelText('Mail endpoint override (optional)'), {
    target: { value: 'https://mail.example/jmap' },
  })
  await waitFor(() =>
    expect(
      screen.getByRole('button', { name: 'Discover and connect' }).hasAttribute('disabled'),
    ).toBe(false),
  )
  fireEvent.click(screen.getByRole('button', { name: 'Discover and connect' }))

  await waitFor(() =>
    expect(calls.connect).toHaveBeenCalledWith('ada/vault', {
      server: undefined,
      username: 'ada',
      endpoints: { mail: 'https://mail.example/jmap' },
    }),
  )
  expect(await screen.findByText(/Ada Mail · ada@example.test/)).toBeTruthy()
  expect(screen.getByRole('status').textContent).toContain('calendar: service not found')
})

test('unlink confirmation names only the current vault while removal can affect all vaults', async () => {
  const connection = {
    account: 'mail:ada',
    kind: 'mail' as const,
    label: 'Ada',
    username: 'ada@example.test',
    origin: 'https://mail.example',
    connected: true,
  }
  calls.list.mockResolvedValue({
    connections: [connection, { ...connection, account: 'mail:other' }],
    failures: {},
  })
  calls.preview.mockResolvedValue({
    ...connection,
    bindings: [
      { remote: 'ada/notes', kind: 'mail', bindingId: 'binding-a' },
      { remote: 'ada/work', kind: 'mail', bindingId: 'binding-b' },
    ],
  })
  const store = createStore()
  store.set(activeRemoteAtom, 'ada/notes')
  render(
    <Provider store={store}>
      <StandardsSettings />
    </Provider>,
  )

  fireEvent.click(
    await screen.findByRole('button', {
      name: 'Unlink Ada · mail:ada (ada@example.test) from this vault',
    }),
  )
  expect((await screen.findByText(/Affected vaults: ada\/notes\./)).textContent).toContain(
    'mail:ada',
  )
  expect(screen.queryByText(/Affected vaults: ada\/notes, ada\/work/)).toBeNull()
})

test('previews account impact, cancels safely, then removes with the observed bindings', async () => {
  const connection = {
    account: 'mail:ada',
    kind: 'mail' as const,
    label: 'Ada',
    username: 'ada@example.test',
    origin: 'https://mail.example',
    connected: true,
  }
  calls.list.mockResolvedValue({ connections: [connection], failures: {} })
  calls.preview.mockResolvedValue({
    ...connection,
    bindings: [
      { remote: 'ada/notes', kind: 'mail', bindingId: 'binding-a' },
      { remote: 'ada/work', kind: 'mail', bindingId: 'binding-b' },
    ],
  })
  calls.remove.mockResolvedValue({ connections: [], failures: {} })
  const store = createStore()
  store.set(activeRemoteAtom, 'ada/notes')
  render(
    <Provider store={store}>
      <StandardsSettings />
    </Provider>,
  )

  fireEvent.click(
    await screen.findByRole('button', { name: 'Remove Ada (ada@example.test) account' }),
  )
  expect(await screen.findByText(/Affected vaults: ada\/notes, ada\/work/)).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
  expect(calls.remove).not.toHaveBeenCalled()

  fireEvent.click(screen.getByRole('button', { name: 'Remove Ada (ada@example.test) account' }))
  await screen.findByText(/Affected vaults: ada\/notes, ada\/work/)
  fireEvent.click(screen.getByRole('button', { name: 'Remove account' }))
  await waitFor(() =>
    expect(calls.remove).toHaveBeenCalledWith('ada/notes', {
      account: 'mail:ada',
      expectedBindingIds: ['binding-a', 'binding-b'],
    }),
  )
})
