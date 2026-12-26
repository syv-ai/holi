import { createStore, Provider } from 'jotai'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, test, vi } from 'vitest'
import { emptyVaultSnapshot, VAULT_SETTING_DEFAULTS } from '@holi/shared'
import { act, cleanup, render, screen, waitFor } from '@/test/render'
import { activeRemoteAtom, openedRemoteAtom, vaultsAtom } from '@/state/vaults'
import { toast } from '@/lib/toast'
import { switchVaultAtom } from '@/state/vault-switch'
import { installFakeHoli, type FakeHoli } from '@/test/fake-holi'

vi.mock('@/components/ui/resizable', () => ({
  ResizablePanelGroup: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  ResizablePanel: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  ResizableHandle: () => <div />,
}))
const { VaultHost } = await import('@/features/shell/vault-host')

let holi: FakeHoli | null = null
afterEach(() => {
  cleanup()
  holi?.restore()
  holi = null
  vi.restoreAllMocks()
})

function answer(path: string): unknown {
  if (path === 'settings.read') return { ...VAULT_SETTING_DEFAULTS, warnings: [] }
  if (path === 'settings.pluginFailures') return {}
  if (path === 'github.collaborators') return { visibility: 'private', collaborators: [] }
  if (path === 'history.list') return []
  return null
}

test('the view and the files show the reason, and Retry opens the vault', async () => {
  let broken = true
  let open = false
  holi = installFakeHoli((op) => {
    if (op.path === 'vaults.open') {
      if (broken) throw new Error('EPERM: operation not permitted, rename')
      open = true
      return { ...emptyVaultSnapshot(), files: [{ path: 'kept.txt', updatedAt: 'one' }] }
    }
    if (op.path === 'subscriptions.list') {
      if (!open) throw new Error('no vault is open')
      return []
    }
    return answer(op.path)
  })
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const store = createStore()
  store.set(vaultsAtom, [{ remote: 'owner/repo', path: '/vault', name: 'repo', lastOpenedAt: '' }])
  store.set(activeRemoteAtom, 'owner/repo')
  render(
    <Provider store={store}>
      <VaultHost />
    </Provider>,
  )

  expect((await screen.findAllByText(/EPERM: operation not permitted/)).length).toBe(2)
  expect(screen.getAllByText('Could not open owner/repo')).toHaveLength(2)
  expect(screen.queryByRole('status', { name: 'Loading view' })).toBeNull()
  expect(screen.queryByLabelText('Loading files')).toBeNull()
  expect(screen.queryByText('no vault is open')).toBeNull()
  expect(holi.calls.some((call) => call.path === 'subscriptions.list')).toBe(false)

  broken = false
  await userEvent.click(screen.getAllByRole('button', { name: 'Retry' })[0]!)

  await waitFor(() => expect(store.get(openedRemoteAtom)).toBe('owner/repo'))
  await waitFor(() => expect(screen.queryByText('Could not open owner/repo')).toBeNull())
  await waitFor(() =>
    expect(holi!.calls.some((call) => call.path === 'subscriptions.list')).toBe(true),
  )
})

test('a failed switch leaves no refused subscription request behind', async () => {
  let selected = 'owner/repo'
  holi = installFakeHoli((op) => {
    if (op.path === 'vaults.open') {
      const { remote } = op.input as { remote: string }
      if (remote === 'owner/other') throw new Error('EPERM: operation not permitted, rename')
      return { ...emptyVaultSnapshot(), files: [{ path: 'kept.txt', updatedAt: 'one' }] }
    }
    if (op.path === 'subscriptions.list') {
      if ((op.input as { remote: string }).remote !== 'owner/repo')
        throw new Error('The vault changed; retry in the active vault.')
      return []
    }
    return answer(op.path)
  })
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const store = createStore()
  store.set(vaultsAtom, [
    { remote: selected, path: '/vault', name: 'repo', lastOpenedAt: '' },
    { remote: 'owner/other', path: '/other', name: 'other', lastOpenedAt: '' },
  ])
  store.set(activeRemoteAtom, selected)
  render(
    <Provider store={store}>
      <VaultHost />
    </Provider>,
  )
  await waitFor(() => expect(store.get(openedRemoteAtom)).toBe(selected))

  selected = 'owner/other'
  await act(() => store.set(switchVaultAtom, selected))

  expect((await screen.findAllByText(/EPERM: operation not permitted/)).length).toBe(2)
  await waitFor(() =>
    expect(screen.queryByText('The vault changed; retry in the active vault.')).toBeNull(),
  )
})

test('an error raised in one vault is not shown in the next', async () => {
  holi = installFakeHoli((op) => {
    if (op.path === 'vaults.open') return emptyVaultSnapshot()
    if (op.path === 'subscriptions.list') return []
    return answer(op.path)
  })
  const store = createStore()
  store.set(vaultsAtom, [
    { remote: 'owner/repo', path: '/vault', name: 'repo', lastOpenedAt: '' },
    { remote: 'owner/other', path: '/other', name: 'other', lastOpenedAt: '' },
  ])
  store.set(activeRemoteAtom, 'owner/repo')
  render(
    <Provider store={store}>
      <VaultHost />
    </Provider>,
  )
  await waitFor(() => expect(store.get(openedRemoteAtom)).toBe('owner/repo'))
  toast.error('Couldn’t save the first vault’s note')
  await screen.findByText('Couldn’t save the first vault’s note')

  await act(() => store.set(switchVaultAtom, 'owner/other'))

  await waitFor(() => expect(store.get(openedRemoteAtom)).toBe('owner/other'))
  await waitFor(() => expect(screen.queryByText('Couldn’t save the first vault’s note')).toBeNull())
})
