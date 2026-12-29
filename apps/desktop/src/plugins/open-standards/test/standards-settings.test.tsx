import { afterEach, expect, test, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@/test/render'
import { activeRemoteAtom } from '@/plugin-api'
import { createStore, Provider } from 'jotai'

const calls = vi.hoisted(() => ({
  list: vi.fn(),
  connect: vi.fn(),
  reconnect: vi.fn(),
  unlink: vi.fn(),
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

test('connects configured endpoints and displays partial service results', async () => {
  calls.list.mockResolvedValue({ connections: [], failures: {} })
  calls.connect.mockResolvedValue({
    connections: [
      {
        account: 'mail:ada',
        kind: 'mail',
        label: 'Ada Mail',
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
  expect(await screen.findByText('Ada Mail')).toBeTruthy()
  expect(screen.getByRole('status').textContent).toContain('calendar: service not found')
})
