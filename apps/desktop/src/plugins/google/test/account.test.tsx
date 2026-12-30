import { Provider, createStore } from 'jotai'
import { StrictMode } from 'react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { act, render, waitFor } from '@/test/render'
import {
  calendarServiceAccountAtom,
  googleConnectedAtom,
  mailServiceAccountAtom,
  selectedGoogleAccountIdAtom,
  refreshGoogleAtom,
  useGoogleAccount,
} from '../renderer/account'
import { activeRemoteAtom, readyVaultAtom } from '@/plugin-api'
import { vaultWorkflow } from '@/test/vault-workflow'
import { emptyVaultSnapshot } from '@holi/shared'

function statusResult(value: {
  account: { email: string } | null
  currentSub: string | null
  missingScopes: string[]
  needsReconnect?: boolean
}) {
  return {
    ...value,
    needsReconnect: value.needsReconnect ?? false,
    defaultSub: value.currentSub,
    accounts:
      value.account && value.currentSub
        ? [{ ...value.account, sub: value.currentSub, missingScopes: value.missingScopes }]
        : [],
  }
}

const statusMock = vi.fn()
const accountsMock = vi.fn()
const openMock = vi.fn()
const listMock = vi.fn()
vi.mock('@/lib/trpc', () => ({
  trpc: {
    vaults: {
      open: { mutate: (...args: unknown[]) => openMock(...args) },
      list: { query: () => listMock() },
    },
    cap: {
      run: {
        mutate: async ({ name }: { name: string }) =>
          name === 'google.status'
            ? statusMock()
            : name === 'google.allAccounts'
              ? accountsMock()
              : Promise.reject(new Error(`unexpected ${name}`)),
      },
    },
  },
}))

function Probe() {
  const { account, missingScopes, currentSub, defaultSub, selectAccount } = useGoogleAccount()
  return (
    <>
      <span data-testid="account">
        {account === undefined ? 'unknown' : (account?.email ?? 'none')}
      </span>
      <span data-testid="selected">{currentSub}</span>
      <span data-testid="default">{defaultSub}</span>
      <button onClick={() => selectAccount('b')}>Select B</button>
      <span data-testid="missing">{missingScopes.length}</span>
    </>
  )
}

let remoteCounter = 0
const renderProbe = async (store = createStore(), remote = `syv-ai/vault-${remoteCounter++}`) => {
  store.set(activeRemoteAtom, remote)
  if (store.get(readyVaultAtom)?.remote !== remote) await vaultWorkflow(store).open(remote)
  const view = render(
    <Provider store={store}>
      <Probe />
    </Provider>,
  )
  return { ...view, store }
}

beforeEach(() => {
  accountsMock.mockReset().mockResolvedValue({ accounts: [], current: null })
  openMock.mockReset().mockResolvedValue(emptyVaultSnapshot())
  listMock.mockReset().mockResolvedValue([])
  statusMock.mockReset()
})

afterEach(() => {
  vi.useRealTimers()
})

test('a selected-account subscriber starts the cold Google connection read', async () => {
  statusMock.mockResolvedValue(
    statusResult({
      account: { email: 'cold@example.test' },
      currentSub: 'cold-sub',
      missingScopes: [],
    }),
  )
  const store = createStore()
  store.set(activeRemoteAtom, 'cold/vault')
  await vaultWorkflow(store).open('cold/vault')
  const unsubscribe = store.sub(selectedGoogleAccountIdAtom, () => undefined)

  await vi.waitFor(() => expect(store.get(selectedGoogleAccountIdAtom)).toBe('cold-sub'))
  expect(statusMock).toHaveBeenCalledTimes(1)
  unsubscribe()
})

test('clearing a Google service account does not require Google status', async () => {
  const store = createStore()
  store.set(activeRemoteAtom, 'disabled/vault')
  await vaultWorkflow(store).open('disabled/vault')

  await expect(
    store.set(mailServiceAccountAtom, { account: null, isCurrent: () => true }),
  ).resolves.toBe(true)
  expect(store.get(mailServiceAccountAtom)).toBeNull()
  expect(statusMock).not.toHaveBeenCalled()
})

test('mail and calendar selections remain independent between vaults', async () => {
  statusMock.mockImplementation(async () => ({
    account: { email: 'a@example.test' },
    currentSub: 'a',
    defaultSub: 'a',
    missingScopes: [],
    needsReconnect: false,
    accounts: [
      { sub: 'a', email: 'a@example.test', missingScopes: [] },
      { sub: 'b', email: 'b@example.test', missingScopes: [] },
    ],
  }))
  const store = createStore()
  const first = 'syv-ai/service-vault-one'
  const second = 'syv-ai/service-vault-two'
  const one = await renderProbe(store, first)
  await waitFor(() => expect(one.getByTestId('account').textContent).toBe('a@example.test'))
  await act(async () => {
    expect(await store.set(mailServiceAccountAtom, { account: 'b', isCurrent: () => true })).toBe(
      true,
    )
    expect(
      await store.set(calendarServiceAccountAtom, { account: 'a', isCurrent: () => true }),
    ).toBe(true)
  })
  expect(store.get(mailServiceAccountAtom)).toBe('b')
  expect(store.get(calendarServiceAccountAtom)).toBe('a')
  one.unmount()
  store.set(activeRemoteAtom, second)
  await vaultWorkflow(store).open(second)
  expect(store.get(mailServiceAccountAtom)).toBeUndefined()
  expect(store.get(calendarServiceAccountAtom)).toBeUndefined()
})

test('starts unknown, then reports the connected account', async () => {
  statusMock.mockResolvedValue(
    statusResult({
      account: { email: 'ada@syv.ai' },
      currentSub: 'ada@syv.ai',
      missingScopes: [],
    }),
  )

  const { getByTestId } = await renderProbe()

  expect(getByTestId('account').textContent).toBe('unknown')
  await waitFor(() => expect(getByTestId('account').textContent).toBe('ada@syv.ai'))
})

test('a successful disconnected result is authoritative and does not retry', async () => {
  vi.useFakeTimers()
  statusMock.mockResolvedValue(statusResult({ account: null, currentSub: null, missingScopes: [] }))

  const { getByTestId } = await renderProbe()

  await act(async () => {
    await Promise.resolve()
  })
  expect(getByTestId('account').textContent).toBe('none')
  expect(statusMock).toHaveBeenCalledTimes(1)
  expect(vi.getTimerCount()).toBe(0)
})

test('recovers from a transient status failure and reveals the sidebar connection', async () => {
  statusMock.mockRejectedValueOnce(new Error('Google is not ready yet')).mockResolvedValue(
    statusResult({
      account: { email: 'ada@syv.ai' },
      currentSub: 'ada@syv.ai',
      missingScopes: [],
    }),
  )

  vi.useFakeTimers()
  const { getByTestId, store } = await renderProbe()

  expect(getByTestId('account').textContent).toBe('unknown')
  expect(store.get(googleConnectedAtom)).toBe(false)
  await act(async () => {
    await vi.advanceTimersByTimeAsync(250)
    await Promise.resolve()
  })
  expect(getByTestId('account').textContent).toBe('ada@syv.ai')
  expect(store.get(googleConnectedAtom)).toBe(true)
  expect(statusMock).toHaveBeenCalledTimes(2)
})

test('a persistent read failure stays unknown after bounded retries', async () => {
  vi.useFakeTimers()
  statusMock.mockRejectedValue(new Error('Google is unavailable'))

  const { getByTestId } = await renderProbe()

  await act(async () => {
    await vi.advanceTimersByTimeAsync(1_250)
    await Promise.resolve()
  })
  expect(getByTestId('account').textContent).toBe('unknown')
  expect(statusMock).toHaveBeenCalledTimes(3)
  expect(vi.getTimerCount()).toBe(0)
})

test('an exhausted read is an error and an explicit refresh starts a fresh sequence', async () => {
  vi.useFakeTimers()
  statusMock.mockRejectedValue(new Error('Google is unavailable'))
  const { getByTestId, store } = await renderProbe()
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1_250)
    await Promise.resolve()
  })
  expect(getByTestId('account').textContent).toBe('unknown')
  statusMock.mockResolvedValue(
    statusResult({
      account: { email: 'recovered@syv.ai' },
      currentSub: 'recovered@syv.ai',
      missingScopes: [],
    }),
  )
  store.set(refreshGoogleAtom)
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1_250)
    await Promise.resolve()
  })
  expect(getByTestId('account').textContent).toBe('recovered@syv.ai')
  expect(statusMock).toHaveBeenCalledTimes(4)
})

test('remount after cancelling a retry starts a fresh request in the same store', async () => {
  vi.useFakeTimers()
  statusMock.mockRejectedValue(new Error('Google is unavailable'))
  const { unmount, store } = await renderProbe(createStore(), 'syv-ai/remount-test')
  await act(async () => {
    await Promise.resolve()
  })
  expect(statusMock).toHaveBeenCalledTimes(1)
  unmount()
  statusMock.mockResolvedValue(
    statusResult({
      account: { email: 'remounted@syv.ai' },
      currentSub: 'remounted-sub',
      missingScopes: [],
    }),
  )
  const view = await renderProbe(store, 'syv-ai/remount-test')
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1_250)
  })
  expect(view.getByTestId('account').textContent).toBe('remounted@syv.ai')
  expect(statusMock).toHaveBeenCalledTimes(2)
})

test('late rejection after unmount cannot start retries', async () => {
  vi.useFakeTimers()
  let rejectOld!: (error: Error) => void
  statusMock.mockImplementationOnce(
    () =>
      new Promise((_, reject) => {
        rejectOld = reject
      }),
  )
  const { unmount } = await renderProbe()
  expect(statusMock).toHaveBeenCalledTimes(1)
  unmount()
  expect(statusMock).toHaveBeenCalledTimes(1)
  await act(async () => {
    rejectOld(new Error('late failure'))
    await vi.advanceTimersByTimeAsync(1_250)
  })
  expect(statusMock).toHaveBeenCalledTimes(1)
})

test('Google account reads safely under React StrictMode', async () => {
  statusMock.mockResolvedValue(
    statusResult({
      account: { email: 'strict@syv.ai' },
      currentSub: 'strict@syv.ai',
      missingScopes: [],
    }),
  )
  const store = createStore()
  store.set(activeRemoteAtom, 'strict/remount')
  await vaultWorkflow(store).open('strict/remount')
  const view = render(
    <StrictMode>
      <Provider store={store}>
        <Probe />
      </Provider>
    </StrictMode>,
  )
  await waitFor(() => expect(view.getByTestId('account').textContent).toBe('strict@syv.ai'))
  expect(statusMock).toHaveBeenCalled()
})

test('independent stores do not share a same-vault result', async () => {
  statusMock
    .mockResolvedValueOnce(
      statusResult({
        account: { email: 'first@syv.ai' },
        currentSub: 'first-sub',
        missingScopes: [],
      }),
    )
    .mockResolvedValueOnce(
      statusResult({
        account: { email: 'second@syv.ai' },
        currentSub: 'second-sub',
        missingScopes: [],
      }),
    )
  const first = await renderProbe(createStore(), 'same/remote')
  const second = await renderProbe(createStore(), 'same/remote')
  await waitFor(() =>
    expect(first.container.querySelector('[data-testid="account"]')?.textContent).toBe(
      'first@syv.ai',
    ),
  )
  await waitFor(() =>
    expect(second.container.querySelector('[data-testid="account"]')?.textContent).toBe(
      'second@syv.ai',
    ),
  )
  expect(statusMock).toHaveBeenCalledTimes(2)
})

test('unmounting one store does not cancel another same-remote request', async () => {
  vi.useFakeTimers()
  let rejectFirst!: (error: Error) => void
  let resolveSecond!: (value: ReturnType<typeof statusResult>) => void
  statusMock
    .mockImplementationOnce(
      () =>
        new Promise((_, reject) => {
          rejectFirst = reject
        }),
    )
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveSecond = resolve
        }),
    )
  const first = await renderProbe(createStore(), 'same/remote')
  const second = await renderProbe(createStore(), 'same/remote')
  expect(statusMock).toHaveBeenCalledTimes(2)
  first.unmount()
  await act(async () => {
    resolveSecond(
      statusResult({
        account: { email: 'second@syv.ai' },
        currentSub: 'second@syv.ai',
        missingScopes: [],
      }),
    )
    await Promise.resolve()
  })
  expect(second.container.querySelector('[data-testid="account"]')?.textContent).toBe(
    'second@syv.ai',
  )
  await act(async () => {
    rejectFirst(new Error('late failure'))
    await vi.advanceTimersByTimeAsync(1_250)
  })
  expect(statusMock).toHaveBeenCalledTimes(2)
})

test('unmounting one of several same-store readers does not cancel the other', async () => {
  vi.useFakeTimers()
  statusMock
    .mockRejectedValueOnce(new Error('temporary'))
    .mockResolvedValue(statusResult({ account: null, currentSub: null, missingScopes: [] }))
  const store = createStore()
  store.set(activeRemoteAtom, 'same/store')
  await vaultWorkflow(store).open('same/store')
  const first = render(
    <Provider store={store}>
      <Probe />
    </Provider>,
  )
  const second = render(
    <Provider store={store}>
      <Probe />
    </Provider>,
  )
  await act(async () => {
    await Promise.resolve()
  })
  first.unmount()
  await act(async () => {
    await vi.advanceTimersByTimeAsync(250)
  })
  expect(second.getByTestId('account').textContent).toBe('none')
  expect(statusMock).toHaveBeenCalledTimes(2)
})

test('asks once, however many components read it', async () => {
  statusMock.mockResolvedValue(statusResult({ account: null, currentSub: null, missingScopes: [] }))
  const store = createStore()

  const remote = 'syv-ai/shared-vault'
  const { getByTestId } = await renderProbe(store, remote)
  await waitFor(() => expect(getByTestId('account').textContent).toBe('none'))
  await renderProbe(store, remote)

  await waitFor(() => expect(statusMock).toHaveBeenCalledTimes(1))
})

test('carries the scopes a stored grant is missing — connected is not the same as sufficient', async () => {
  statusMock.mockResolvedValue(
    statusResult({
      account: { email: 'ada@syv.ai' },
      currentSub: 'ada-sub',
      missingScopes: ['https://www.googleapis.com/auth/gmail.modify'],
    }),
  )

  const { getByTestId } = await renderProbe()

  await waitFor(() => expect(getByTestId('missing').textContent).toBe('1'))
  expect(getByTestId('account').textContent).toBe('ada@syv.ai')
})

test('retries a status failure and reveals the connected account', async () => {
  statusMock.mockRejectedValueOnce(new Error('Google is not ready yet')).mockResolvedValue(
    statusResult({
      account: { email: 'ada@syv.ai' },
      currentSub: 'ada-sub',
      missingScopes: [],
      needsReconnect: false,
    }),
  )

  vi.useFakeTimers()
  const { getByTestId } = await renderProbe()
  expect(getByTestId('account').textContent).toBe('unknown')
  await act(async () => {
    await vi.advanceTimersByTimeAsync(250)
    await Promise.resolve()
  })
  expect(getByTestId('account').textContent).toBe('ada@syv.ai')
  expect(statusMock).toHaveBeenCalledTimes(2)
})

test('unmounting cancels a pending retry', async () => {
  vi.useFakeTimers()
  statusMock.mockRejectedValue(new Error('Google is not ready yet'))

  const { unmount } = await renderProbe()
  await act(async () => {
    await Promise.resolve()
  })
  expect(vi.getTimerCount()).toBe(1)
  act(() => unmount())
  expect(vi.getTimerCount()).toBe(0)
})

test('a vault switch does not let a late prior answer overwrite the new vault', async () => {
  let resolveOld!: (value: ReturnType<typeof statusResult>) => void
  statusMock
    .mockImplementationOnce(() => new Promise((resolve) => (resolveOld = resolve)))
    .mockResolvedValue(
      statusResult({
        account: { email: 'new@syv.ai' },
        currentSub: 'new@syv.ai',
        missingScopes: [],
      }),
    )
  const store = createStore()
  const { getByTestId } = await renderProbe(store)

  store.set(activeRemoteAtom, 'other/vault')
  await vaultWorkflow(store).open('other/vault')
  await waitFor(() => expect(getByTestId('account').textContent).toBe('new@syv.ai'))
  await act(async () => {
    resolveOld(
      statusResult({
        account: { email: 'old@syv.ai' },
        currentSub: 'old@syv.ai',
        missingScopes: [],
      }),
    )
    await Promise.resolve()
  })
  expect(getByTestId('account').textContent).toBe('new@syv.ai')
})

test('the sidebar subscription preserves a connection without a React account reader', async () => {
  vi.useFakeTimers()
  statusMock.mockResolvedValue(
    statusResult({
      account: { email: 'ada@syv.ai' },
      currentSub: 'ada@syv.ai',
      missingScopes: [],
    }),
  )
  const store = createStore()
  store.set(activeRemoteAtom, 'syv-ai/sidebar-only')
  await vaultWorkflow(store).open('syv-ai/sidebar-only')
  const unsubscribe = store.sub(googleConnectedAtom, () => undefined)
  await vi.waitFor(() => expect(store.get(googleConnectedAtom)).toBe(true))

  statusMock.mockRejectedValue(new Error('Google is unavailable'))
  store.set(refreshGoogleAtom)
  await vi.advanceTimersByTimeAsync(1_250)
  expect(store.get(googleConnectedAtom)).toBe(true)

  statusMock.mockResolvedValue(statusResult({ account: null, currentSub: null, missingScopes: [] }))
  store.set(refreshGoogleAtom)
  await vi.advanceTimersByTimeAsync(1_250)
  expect(store.get(googleConnectedAtom)).toBe(false)
  unsubscribe()
})

test('refresh failures preserve the last connected account', async () => {
  statusMock.mockResolvedValueOnce(
    statusResult({
      account: { email: 'ada@syv.ai' },
      currentSub: 'ada@syv.ai',
      missingScopes: [],
    }),
  )
  const store = createStore()
  const { getByTestId } = await renderProbe(store)
  await waitFor(() => expect(getByTestId('account').textContent).toBe('ada@syv.ai'))

  vi.useFakeTimers()
  statusMock.mockRejectedValue(new Error('Google is unavailable'))
  store.set(refreshGoogleAtom)
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1_250)
    await Promise.resolve()
  })
  expect(getByTestId('account').textContent).toBe('ada@syv.ai')
  expect(store.get(googleConnectedAtom)).toBe(true)
  expect(statusMock).toHaveBeenCalledTimes(4)
  expect(vi.getTimerCount()).toBe(0)
})

test('an explicit refresh prevents an older in-flight answer from winning', async () => {
  let resolveOld!: (value: ReturnType<typeof statusResult>) => void
  statusMock
    .mockImplementationOnce(() => new Promise((resolve) => (resolveOld = resolve)))
    .mockResolvedValue(
      statusResult({
        account: { email: 'refreshed@syv.ai' },
        currentSub: 'refreshed@syv.ai',
        missingScopes: [],
      }),
    )
  const store = createStore()
  const { getByTestId } = await renderProbe(store)

  store.set(refreshGoogleAtom)
  await waitFor(() => expect(getByTestId('account').textContent).toBe('refreshed@syv.ai'))
  await act(async () => {
    resolveOld(
      statusResult({
        account: { email: 'stale@syv.ai' },
        currentSub: 'stale@syv.ai',
        missingScopes: [],
      }),
    )
    await Promise.resolve()
  })
  expect(getByTestId('account').textContent).toBe('refreshed@syv.ai')
})

test('switching vaults cancels a scheduled retry', async () => {
  vi.useFakeTimers()
  statusMock.mockRejectedValueOnce(new Error('Google is not ready yet')).mockResolvedValue(
    statusResult({
      account: { email: 'new@syv.ai' },
      currentSub: 'new@syv.ai',
      missingScopes: [],
    }),
  )
  const store = createStore()
  const { getByTestId } = await renderProbe(store)
  await act(async () => {
    await Promise.resolve()
  })
  expect(vi.getTimerCount()).toBe(1)

  store.set(activeRemoteAtom, 'other/vault')
  await vaultWorkflow(store).open('other/vault')
  await act(async () => {
    await Promise.resolve()
  })
  expect(getByTestId('account').textContent).toBe('new@syv.ai')
  expect(vi.getTimerCount()).toBe(0)
  expect(statusMock).toHaveBeenCalledTimes(2)
})

test('a refresh is visible to every reader: connecting lights the nav up', async () => {
  statusMock.mockResolvedValue(statusResult({ account: null, currentSub: null, missingScopes: [] }))
  const store = createStore()

  const { getByTestId } = await renderProbe(store)
  await waitFor(() => expect(getByTestId('account').textContent).toBe('none'))
  expect(store.get(googleConnectedAtom)).toBe(false)

  statusMock.mockResolvedValue(
    statusResult({
      account: { email: 'ada@syv.ai' },
      currentSub: 'ada@syv.ai',
      missingScopes: [],
    }),
  )
  store.set(refreshGoogleAtom)

  await waitFor(() => expect(getByTestId('account').textContent).toBe('ada@syv.ai'))
  expect(store.get(googleConnectedAtom)).toBe(true)

  statusMock.mockResolvedValue(statusResult({ account: null, currentSub: null, missingScopes: [] }))
  store.set(refreshGoogleAtom)
  await waitFor(() => expect(getByTestId('account').textContent).toBe('none'))
  expect(store.get(googleConnectedAtom)).toBe(false)
})

test('observes stored Google account when deferred vault opening completes after the startup retry budget', async () => {
  vi.useFakeTimers()
  const store = createStore()
  const remote = 'startup/vault'
  listMock.mockResolvedValue([{ remote, name: 'vault', path: '/unused', lastOpenedAt: '' }])
  await vaultWorkflow(store).loadRegistered()
  let completeOpen!: () => void
  let ready = false
  openMock.mockImplementation(
    () =>
      new Promise((resolve) => {
        completeOpen = () => {
          ready = true
          resolve(emptyVaultSnapshot())
        }
      }),
  )
  const read = (value: unknown) => {
    if (!ready) return Promise.reject(new Error('BAD_REQUEST: method unavailable'))
    return Promise.resolve(value)
  }
  statusMock.mockImplementation(() =>
    read(
      statusResult({
        account: { email: 'stored@example.test' },
        currentSub: 'stored-sub',
        missingScopes: [],
      }),
    ),
  )
  accountsMock.mockImplementation(() =>
    read({ accounts: [{ sub: 'stored', email: 'stored@example.test' }], current: 'stored' }),
  )
  const opening = vaultWorkflow(store).open(remote)
  const view = render(
    <Provider store={store}>
      <Probe />
    </Provider>,
  )
  await act(async () => {
    await vi.advanceTimersByTimeAsync(2_000)
  })
  expect(view.getByTestId('account').textContent).toBe('unknown')
  expect(statusMock).not.toHaveBeenCalled()
  expect(accountsMock).not.toHaveBeenCalled()
  await act(async () => {
    completeOpen()
    await opening
  })
  expect(view.getByTestId('account').textContent).toBe('stored@example.test')
})

test.each(['switch back', 'reopen'] as const)(
  'a stale account read cannot populate a new activation after %s',
  async (transition) => {
    let finishOld!: (value: unknown) => void
    let finishNew!: (value: unknown) => void
    statusMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishOld = resolve
        }),
    )
    const store = createStore()
    const remote = 'owner/a'
    const view = await renderProbe(store, remote)
    if (transition === 'switch back') {
      statusMock.mockResolvedValueOnce(
        statusResult({ account: null, currentSub: null, missingScopes: [] }),
      )
      act(() => store.set(activeRemoteAtom, 'owner/b'))
      await act(async () => {
        await vaultWorkflow(store).open('owner/b')
      })
      act(() => store.set(activeRemoteAtom, remote))
    }
    statusMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishNew = resolve
        }),
    )
    await act(async () => {
      await vaultWorkflow(store).open(remote)
    })
    await act(async () => {
      finishOld(
        statusResult({
          account: { email: 'stale@example.test' },
          currentSub: 'stale-sub',
          missingScopes: [],
        }),
      )
    })
    expect(view.getByTestId('account').textContent).toBe('unknown')
    expect(store.get(googleConnectedAtom)).toBe(false)
    await act(async () => {
      finishNew(
        statusResult({
          account: { email: 'current@example.test' },
          currentSub: 'current-sub',
          missingScopes: [],
        }),
      )
    })
    expect(view.getByTestId('account').textContent).toBe('current@example.test')
  },
)

test('shared selection survives additive consent and default changes; removal stays unavailable', async () => {
  const a = { sub: 'a', email: 'a@example.test', missingScopes: [] }
  const b = { sub: 'b', email: 'b@example.test', missingScopes: ['calendar'] }
  const response = (
    accounts: Array<{ sub: string; email: string; missingScopes: string[] }>,
    defaultSub: string | null,
  ) => ({
    accounts,
    defaultSub,
    currentSub: defaultSub,
    account: accounts.find((account) => account.sub === defaultSub) ?? null,
    missingScopes: [],
    needsReconnect: false,
  })
  statusMock.mockResolvedValue(response([a], 'a'))
  const view = await renderProbe()
  await waitFor(() => expect(view.getByTestId('selected')).toHaveTextContent('a'))
  for (const defaultSub of ['a', 'b']) {
    statusMock.mockResolvedValue(response([a, b], defaultSub))
    act(() => view.store.set(refreshGoogleAtom))
    await waitFor(() => expect(view.getByTestId('default')).toHaveTextContent(defaultSub))
    expect(view.getByTestId('account')).toHaveTextContent(a.email)
  }
  statusMock.mockResolvedValue(response([b], 'b'))
  act(() => view.store.set(refreshGoogleAtom))
  await waitFor(() => expect(view.getByTestId('account')).toHaveTextContent('none'))
  expect(view.getByTestId('selected')).toHaveTextContent('a')
  expect(view.store.get(googleConnectedAtom)).toBe(false)
  act(() => view.getByText('Select B').click())
  expect(view.getByTestId('account')).toHaveTextContent(b.email)
  expect(view.getByTestId('missing')).toHaveTextContent('1')
  expect(view.store.get(googleConnectedAtom)).toBe(true)
})
