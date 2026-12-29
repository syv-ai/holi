import {
  act,
  fireEvent,
  render as rtlRender,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Provider, createStore } from 'jotai'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SandboxedHtml } from '../renderer/sandboxed-html'
import { refreshGoogleAtom, useGoogleAccount } from '../renderer/account'
import { ConnectionsSection } from '../renderer/connections-section'
import { activeRemoteAtom, loadVaultSettingsAtom, registerBuffer } from '@/plugin-api'
import { vaultWorkflow } from '@/test/vault-workflow'
import { emptyVaultSnapshot } from '@holi/shared'

const render = async (visible = true) => {
  const store = createStore()
  store.set(activeRemoteAtom, 'syv-ai/vault')
  await vaultWorkflow(store).open('syv-ai/vault')
  const result = rtlRender(
    <Provider store={store}>
      <ConnectionsSection visible={visible} />
    </Provider>,
  )
  return { ...result, store }
}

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

const status = vi.fn()
const forgetExpired = vi.fn()
const disconnectVault = vi.fn()
const removeAccount = vi.fn()
const chooseAccountMock = vi.fn()
const client = vi.fn()
const setClient = vi.fn()
const connect = vi.fn()
const awaitConnect = vi.fn()
const cancelConnect = vi.fn()
const setAllImages = vi.fn()
const mailMarkerPreferences = vi.fn()
const setMailMarkerPreferences = vi.fn()
const mailLabelPreferences = vi.fn()
const settingsRead = vi.fn()
let allImages = false
let connectedAccountSubs: string[] = []

const google: Record<string, (params: unknown, remote?: string) => unknown> = {
  'google.status': async () => {
    const result = (await status()) as ReturnType<typeof statusResult>
    connectedAccountSubs = result.accounts.map(({ sub }) => sub)
    return result
  },
  'google.forgetExpired': () => forgetExpired(),
  'google.disconnectVault': (p) => disconnectVault(p),
  'google.removeAccount': (p) => removeAccount(p),
  'google.useAccount': (p) => chooseAccountMock(p),
  'google.connect': (_p, remote) => connect(remote),
  'google.awaitConnect': (_p, remote) => awaitConnect(remote),
  'google.cancelConnect': (p) => cancelConnect(p),
  'google.imageSenders': async () => ({ senders: [], allSenders: false }),
  'google.setImagesFromAllSenders': async (p) => {
    const result = await setAllImages(p)
    allImages = (p as { enabled: boolean }).enabled
    return result
  },
  'google.mailMarkerPreferences': (p) => mailMarkerPreferences(p),
  'google.mailLabelPreferences': (p) => {
    const expectedAccountSub = (p as { expectedAccountSub: string }).expectedAccountSub
    if (!connectedAccountSubs.includes(expectedAccountSub))
      throw new Error('Google account changed')
    return mailLabelPreferences(p)
  },
  'google.setMailMarkerPreferences': (p) => setMailMarkerPreferences(p),
  'google.client': (_p, remote) => client(remote),
  'google.setClient': (p) => setClient(p),
}

vi.mock('@/lib/trpc', () => ({
  trpc: {
    vaults: { open: { mutate: async () => emptyVaultSnapshot() } },
    settings: { read: { query: () => settingsRead() } },
    cap: {
      run: {
        mutate: async ({
          name,
          paramsJson,
          remote,
        }: {
          name: string
          paramsJson?: string
          remote?: string
        }) => {
          const verb = google[name]
          if (verb === undefined) throw new Error(`unexpected ${name}`)
          return verb(paramsJson === undefined ? undefined : JSON.parse(paramsJson), remote)
        },
      },
    },
  },
}))

const ADA = { sub: 'sub-1', email: 'ada@syv.ai' }
const WORK = { sub: 'sub-2', email: 'work@syv.ai' }

afterEach(() => vi.useRealTimers())

beforeEach(() => {
  vi.clearAllMocks()
  connectedAccountSubs = []
  status.mockResolvedValue(statusResult({ account: null, currentSub: null, missingScopes: [] }))
  disconnectVault.mockResolvedValue({ ok: true })
  removeAccount.mockResolvedValue({ ok: true })
  chooseAccountMock.mockReset().mockResolvedValue({ ok: true })
  client.mockResolvedValue({ id: 'holi.apps.googleusercontent.com', source: 'shipped' })
  setClient.mockResolvedValue({ ok: true })
  connect.mockResolvedValue(undefined)
  awaitConnect.mockResolvedValue({ kind: 'granted' })
  cancelConnect.mockResolvedValue(undefined)
  setAllImages.mockResolvedValue({ ok: true })
  mailMarkerPreferences.mockResolvedValue({ enabledOrder: ['yellow-star'] })
  mailLabelPreferences.mockResolvedValue({
    enabled: [
      'reply-needed',
      'action-needed',
      'decision-needed',
      'subscriptions',
      'notification',
      'fyi',
    ],
    automatic: false,
    boardSync: true,
    revision: 0,
  })
  setMailMarkerPreferences.mockResolvedValue({ ok: true })
  allImages = false
  settingsRead.mockImplementation(async () => ({
    pluginValues: { google: { imageSenders: [], imagesFromAllSenders: allImages } },
    plugins: { vault: {}, localOff: [] },
  }))
})

describe('ConnectionsSection', () => {
  it('names only attachment and sharing features when the Drive grant is missing', async () => {
    status.mockResolvedValue(
      statusResult({
        account: ADA,
        currentSub: ADA.sub,
        missingScopes: ['https://www.googleapis.com/auth/drive'],
      }),
    )
    render()
    expect(await screen.findByRole('button', { name: 'Reconnect' })).toBeEnabled()
    const warning = screen.getByRole('alert')
    expect(warning).toHaveTextContent(/attaching Google Drive files to events.*sharing.*guests/i)
    expect(warning).not.toHaveTextContent(/Gmail|marking read|contacts/i)
  })

  it('shows a settings read retry and retries a failed write without racing the switch', async () => {
    const store = createStore()
    store.set(activeRemoteAtom, 'syv-ai/vault')
    await vaultWorkflow(store).open('syv-ai/vault')
    status.mockResolvedValue(statusResult({ account: ADA, currentSub: ADA.sub, missingScopes: [] }))
    settingsRead.mockRejectedValueOnce(new Error('read failed'))
    await expect(store.set(loadVaultSettingsAtom, { force: true })).rejects.toThrow('read failed')
    setAllImages.mockRejectedValueOnce(new Error('write failed'))
    rtlRender(
      <Provider store={store}>
        <ConnectionsSection />
      </Provider>,
    )

    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: 'Retry' }))
    const toggle = await screen.findByRole('switch', {
      name: 'Always load images from all senders',
    })
    expect(toggle).toBeEnabled()
    await user.click(toggle)
    expect(await screen.findByText('write failed')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Retry' }))
    await waitFor(() => expect(setAllImages).toHaveBeenCalledTimes(2))
    expect(setAllImages).toHaveBeenNthCalledWith(2, { enabled: true })
    expect(screen.queryByText('write failed')).toBeNull()

    setAllImages.mockRejectedValueOnce(new Error('disable failed'))
    await user.click(toggle)
    expect(await screen.findByText('disable failed')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Retry' }))
    await waitFor(() => expect(setAllImages).toHaveBeenCalledTimes(4))
    expect(setAllImages).toHaveBeenNthCalledWith(4, { enabled: false })
  })
  it('shares pending consent between the banner and actual settings controls', async () => {
    const store = createStore()
    store.set(activeRemoteAtom, 'syv-ai/vault')
    await vaultWorkflow(store).open('syv-ai/vault')
    await store.set(loadVaultSettingsAtom, { force: true })
    status.mockResolvedValue(statusResult({ account: ADA, currentSub: ADA.sub, missingScopes: [] }))
    let finish!: (value: { ok: true }) => void
    setAllImages.mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve
      }),
    )
    rtlRender(
      <Provider store={store}>
        <ConnectionsSection />
        <SandboxedHtml
          html='<img src="https://cdn.test/logo.png">'
          label="Message"
          identity={{ key: 'm1', sender: 'new@example.com' }}
        />
      </Provider>,
    )
    const user = userEvent.setup()
    const toggle = await screen.findByRole('switch', {
      name: 'Always load images from all senders',
    })
    await user.click(screen.getByRole('button', { name: 'Always from all senders' }))
    expect(toggle).toBeDisabled()
    await act(async () => finish({ ok: true }))
    await waitFor(() => expect(toggle).toBeChecked())
    await waitFor(() => expect(toggle).toBeEnabled())
    setAllImages.mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve
      }),
    )
    await user.click(toggle)
    expect(await screen.findByRole('button', { name: 'Always from all senders' })).toBeDisabled()
    await act(async () => finish({ ok: true }))
    await waitFor(() => expect(toggle).not.toBeChecked())
    expect(screen.getByRole('button', { name: 'Always from all senders' })).toBeEnabled()
  })

  it('closes the OAuth dialog when its Settings page is hidden and preserves its draft', async () => {
    const mounted = await render()
    await screen.findByRole('button', { name: 'Use your own client…' })
    await userEvent.click(screen.getByRole('button', { name: 'Use your own client…' }))
    const id = screen.getByLabelText('Client ID')
    await userEvent.type(id, 'unfinished-client')
    expect(screen.getByRole('dialog', { name: 'Your own OAuth client' })).toBeInTheDocument()

    mounted.rerender(
      <Provider store={mounted.store}>
        <ConnectionsSection visible={false} />
      </Provider>,
    )
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()

    mounted.rerender(
      <Provider store={mounted.store}>
        <ConnectionsSection visible />
      </Provider>,
    )
    await userEvent.click(await screen.findByRole('button', { name: 'Use your own client…' }))
    expect(screen.getByLabelText('Client ID')).toHaveValue('unfinished-client')
  })

  it('ignores a delayed connect phase after Settings hides and returns', async () => {
    let finishConnect!: () => void
    connect.mockReturnValueOnce(new Promise<void>((resolve) => (finishConnect = resolve)))
    const mounted = await render()
    const button = await screen.findByRole('button', { name: 'Connect' })
    await userEvent.click(button)
    expect(button).toBeDisabled()

    mounted.rerender(
      <Provider store={mounted.store}>
        <ConnectionsSection visible={false} />
      </Provider>,
    )
    mounted.rerender(
      <Provider store={mounted.store}>
        <ConnectionsSection visible />
      </Provider>,
    )
    await act(async () => finishConnect())

    await waitFor(() => expect(screen.getByRole('button', { name: 'Connect' })).toBeEnabled())
    expect(awaitConnect).not.toHaveBeenCalled()
  })

  it('keeps the current attempt cancellable when an older attempt settles late', async () => {
    let settleFirst!: (value: { kind: 'cancelled' }) => void
    let settleSecond!: (value: { kind: 'granted' | 'cancelled' }) => void
    awaitConnect
      .mockReturnValueOnce(new Promise((resolve) => (settleFirst = resolve)))
      .mockReturnValueOnce(new Promise((resolve) => (settleSecond = resolve)))

    const mounted = await render()
    const label = 'Connect'
    await userEvent.click(await screen.findByRole('button', { name: label }))
    await waitFor(() => expect(awaitConnect).toHaveBeenCalledTimes(1))

    mounted.rerender(
      <Provider store={mounted.store}>
        <ConnectionsSection visible={false} />
      </Provider>,
    )
    expect(cancelConnect).toHaveBeenCalledTimes(1)
    mounted.rerender(
      <Provider store={mounted.store}>
        <ConnectionsSection visible />
      </Provider>,
    )
    await userEvent.click(await screen.findByRole('button', { name: label }))
    await waitFor(() => expect(awaitConnect).toHaveBeenCalledTimes(2))

    await act(async () => settleFirst({ kind: 'cancelled' }))
    expect(screen.getByRole('button', { name: 'Connecting…' })).toBeDisabled()

    mounted.rerender(
      <Provider store={mounted.store}>
        <ConnectionsSection visible={false} />
      </Provider>,
    )
    expect(cancelConnect).toHaveBeenCalledTimes(2)
    await act(async () => settleSecond({ kind: 'cancelled' }))
  })

  it('invalidates a pending connect when unmounted', async () => {
    let settle!: (value: { kind: 'granted' }) => void
    awaitConnect.mockReturnValueOnce(new Promise((resolve) => (settle = resolve)))
    const mounted = await render()
    const button = await screen.findByRole('button', { name: 'Connect' })
    await userEvent.click(button)
    await waitFor(() => expect(awaitConnect).toHaveBeenCalledTimes(1))

    mounted.unmount()
    expect(cancelConnect).toHaveBeenCalledTimes(1)
    await act(async () => settle({ kind: 'granted' }))
    expect(status).toHaveBeenCalledTimes(1)
  })

  it('keeps foreign machine accounts out of the vault and connects only through consent', async () => {
    await render()

    await waitFor(() => expect(screen.getByRole('button', { name: 'Connect' })).toBeEnabled())
    expect(screen.queryByText(ADA.email)).not.toBeInTheDocument()
    expect(screen.queryByText(WORK.email)).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /use in this vault/i })).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Connect' }))
    await waitFor(() => expect(connect).toHaveBeenCalledWith('syv-ai/vault'))
    expect(awaitConnect).toHaveBeenCalledWith('syv-ai/vault')
  })

  it('exposes a failed status read with Retry and recovers without switching vaults', async () => {
    vi.useFakeTimers()
    status.mockRejectedValue(new Error('main is still starting'))
    await render()
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_250)
    })
    expect(screen.getByRole('alert')).toHaveTextContent(/could not read/i)
    expect(screen.getByRole('button', { name: 'Retry' })).toBeEnabled()
    expect(screen.getByRole('button', { name: /^Connect$/ })).toBeDisabled()

    status.mockResolvedValue(
      statusResult({
        account: { email: 'ada@syv.ai' },
        currentSub: 'sub-1',
        missingScopes: [],
      }),
    )
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_250)
    })
    expect(screen.getByText(/Mail and Calendar, as/)).toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    vi.useRealTimers()
  })

  it('treats a successful disconnected read as authoritative, not a read error', async () => {
    let finishRead!: (value: ReturnType<typeof statusResult>) => void
    status.mockReturnValueOnce(new Promise((resolve) => (finishRead = resolve)))
    await render()
    const connect = screen.getByRole('button', { name: /^Connect$/ })
    expect(connect).toBeDisabled()
    await act(async () =>
      finishRead(statusResult({ account: null, currentSub: null, missingScopes: [] })),
    )
    await waitFor(() => expect(connect).toBeEnabled())
    expect(status).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument()
  })

  it('keeps every account/client lifecycle change behind a successful draft flush', async () => {
    status.mockResolvedValue(statusResult({ account: null, currentSub: null, missingScopes: [] }))
    await render()
    const unregister = registerBuffer(async () => {
      throw new Error('offline')
    })
    try {
      await userEvent.click(await screen.findByRole('button', { name: 'Connect' }))
      expect(await screen.findByRole('alert')).toBeInTheDocument()
      expect(connect).not.toHaveBeenCalled()
      expect(disconnectVault).not.toHaveBeenCalled()
      expect(screen.getByRole('button', { name: 'Connect' })).toBeEnabled()

      await userEvent.click(screen.getByRole('button', { name: 'Use your own client…' }))
      await userEvent.type(screen.getByLabelText('Client ID'), 'new-client')
      await userEvent.type(screen.getByLabelText('Client secret'), 'secret')
      await userEvent.click(screen.getByRole('button', { name: /^Save/ }))
      expect(setClient).not.toHaveBeenCalled()
      expect(await screen.findByRole('alert')).toBeInTheDocument()
      expect(screen.getByLabelText('Client ID')).toHaveValue('new-client')
      expect(screen.getByLabelText('Client secret')).toHaveValue('secret')
    } finally {
      unregister()
    }
  })

  it('unlinks the vault rather than revoking the account', async () => {
    status.mockResolvedValue(
      statusResult({
        account: { email: 'ada@syv.ai' },
        currentSub: 'sub-1',
        missingScopes: [],
      }),
    )
    await render()

    await userEvent.click(await screen.findByRole('button', { name: 'Disconnect this vault' }))
    const confirmation = screen.getByRole('alertdialog')
    expect(confirmation).toHaveTextContent('ada@syv.ai')
    expect(confirmation).toHaveTextContent('syv-ai/vault')
    expect(disconnectVault).not.toHaveBeenCalled()
    await userEvent.click(screen.getByRole('button', { name: 'Disconnect' }))
    await waitFor(() => expect(disconnectVault).toHaveBeenCalledWith({ sub: 'sub-1' }))
  })

  it('cancels account removal and removes only after confirming the named account', async () => {
    status.mockResolvedValue(statusResult({ account: ADA, currentSub: ADA.sub, missingScopes: [] }))
    await render()
    const user = userEvent.setup()
    await user.click(
      await screen.findByRole('button', { name: 'Remove ada@syv.ai from this vault' }),
    )
    const confirmation = screen.getByRole('alertdialog')
    expect(confirmation).toHaveTextContent('ada@syv.ai')
    expect(confirmation).toHaveTextContent('syv-ai/vault')
    expect(confirmation).toHaveTextContent('retired only when no vault uses it')
    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(removeAccount).not.toHaveBeenCalled()

    await user.click(screen.getByRole('button', { name: 'Remove ada@syv.ai from this vault' }))
    await user.click(screen.getByRole('button', { name: 'Remove account' }))
    await waitFor(() => expect(removeAccount).toHaveBeenCalledWith({ sub: 'sub-1' }))
  })

  it('identifies the issuing client when two connections share an email', async () => {
    const account = { ...ADA, missingScopes: [] }
    status.mockResolvedValue({
      ...statusResult({ account: ADA, currentSub: ADA.sub, missingScopes: [] }),
      accounts: [
        { ...account, clientId: 'personal' },
        { ...account, sub: 'work-sub', clientId: 'work' },
      ],
    })
    await render()
    await userEvent.click(await screen.findByRole('button', { name: /Remove ada@syv.ai · work/ }))
    expect(screen.getByRole('alertdialog')).toHaveTextContent('ada@syv.ai · work')
    await userEvent.click(screen.getByRole('button', { name: 'Remove account' }))
    await waitFor(() => expect(removeAccount).toHaveBeenCalledWith({ sub: 'work-sub' }))
  })

  it('lets a vault whose grant Google refused forget it', async () => {
    status.mockResolvedValue(
      statusResult({ account: null, currentSub: null, missingScopes: [], needsReconnect: true }),
    )
    await render()

    await userEvent.click(
      await screen.findByRole('button', { name: "Forget this vault's connection" }),
    )
    await userEvent.click(screen.getByRole('button', { name: 'Forget' }))
    await waitFor(() => expect(forgetExpired).toHaveBeenCalled())
    expect(disconnectVault).not.toHaveBeenCalled()
  })
})

describe('the OAuth client', () => {
  it.each([
    { source: 'shipped', hinted: 1 },
    { source: 'own', hinted: 0 },
    { source: 'environment', hinted: 0 },
  ])(
    'hints at the own client around a connect Google never answered: $source',
    async ({ source, hinted }) => {
      const user = userEvent.setup()
      let readClient!: (value: { id: string; source: string }) => void
      client.mockReturnValue(new Promise((resolve) => (readClient = resolve)))
      status.mockResolvedValue(statusResult({ account: null, currentSub: null, missingScopes: [] }))
      let settle!: (result: { kind: string }) => void
      awaitConnect.mockReturnValueOnce(new Promise((resolve) => (settle = resolve)))
      await render()

      await user.click(await screen.findByRole('button', { name: 'Connect' }))
      await screen.findByRole('button', { name: 'Connecting…' })
      expect(screen.queryAllByRole('note')).toHaveLength(0)

      await act(async () => readClient({ id: 'holi.apps.googleusercontent.com', source }))
      expect(screen.queryAllByRole('note')).toHaveLength(hinted)
      expect(document.querySelector('[data-oauth-client]')!.querySelector('button')).toBeEnabled()

      await act(async () => settle({ kind: 'timeout' }))
      await screen.findByRole('alert')
      expect(screen.queryAllByRole('note')).toHaveLength(hinted)
    },
  )

  it('changes the future-connect client without disconnecting existing accounts', async () => {
    const user = userEvent.setup()
    status.mockResolvedValue(
      statusResult({ account: ADA, currentSub: ADA.sub, missingScopes: ['calendar'] }),
    )
    await render()
    expect(
      await screen.findByText(/Holi’s client, which accepts syv.ai accounts only/),
    ).toBeTruthy()
    await user.click(screen.getByRole('button', { name: 'Use your own client…' }))
    const setup = screen.getByRole('dialog', { name: 'Your own OAuth client' })
    expect(setup).toHaveAccessibleDescription(/enable.*Google Drive.*APIs/i)
    expect(setup).toHaveAccessibleDescription(
      /consent screen.*https:\/\/www\.googleapis\.com\/auth\/drive(?=\.?(?:\s|$))/i,
    )
    expect(setup).toHaveAccessibleDescription(/drive\.file.*list and share.*existing files/i)
    await user.type(screen.getByLabelText('Client ID'), 'mine.apps.googleusercontent.com')
    await user.type(screen.getByLabelText('Client secret'), 's3cret')
    await user.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() =>
      expect(setClient).toHaveBeenCalledWith({
        id: 'mine.apps.googleusercontent.com',
        secret: 's3cret',
      }),
    )
    expect(disconnectVault).not.toHaveBeenCalled()
    expect(await screen.findByRole('group', { name: ADA.email })).toBeInTheDocument()
  })

  it('says a refusal in the form, and keeps what was typed', async () => {
    const user = userEvent.setup()
    setClient.mockRejectedValue(new Error('a client id ends in .apps.googleusercontent.com'))
    await render()
    await user.click(await screen.findByRole('button', { name: 'Use your own client…' }))
    await user.type(screen.getByLabelText('Client ID'), 'nope')
    await user.type(screen.getByLabelText('Client secret'), 'x')
    await user.click(screen.getByRole('button', { name: 'Save' }))
    expect(await screen.findByText(/a client id ends in/)).toBeTruthy()
    expect((screen.getByLabelText('Client ID') as HTMLInputElement).value).toBe('nope')
  })
})

it('drops unsaved OAuth client fields when the active vault changes', async () => {
  client.mockImplementation(async (remote: string) => ({
    source: 'own',
    id:
      remote === 'syv-ai/vault'
        ? 'vault-a.apps.googleusercontent.com'
        : 'vault-b.apps.googleusercontent.com',
  }))
  const { store } = await render()
  const user = userEvent.setup()
  await screen.findByText(/vault-a\.apps\.googleusercontent\.com/)
  await user.click(screen.getByRole('button', { name: 'Change client…' }))
  await user.type(screen.getByLabelText('Client ID'), 'unsaved-vault-a.apps.googleusercontent.com')
  await user.type(screen.getByLabelText('Client secret'), 'synthetic-vault-a-secret')
  await vaultWorkflow(store).open('syv-ai/second-vault')
  await screen.findByText(/vault-b\.apps\.googleusercontent\.com/)
  expect(screen.queryByRole('dialog')).toBeNull()
  await user.click(screen.getByRole('button', { name: 'Change client…' }))
  expect(screen.getByLabelText('Client ID')).toHaveValue('')
  expect(screen.getByLabelText('Client secret')).toHaveValue('')
  expect(setClient).not.toHaveBeenCalled()
})

function SelectedAccount() {
  const { currentSub } = useGoogleAccount()
  return <output aria-label="Selected account">{currentSub}</output>
}

const memberStatus = (defaultSub: string | null, members = [ADA, WORK]) => ({
  account: members.find((entry) => entry.sub === defaultSub) ?? null,
  currentSub: defaultSub,
  defaultSub,
  needsReconnect: false,
  missingScopes: [],
  accounts: members.map((entry) => ({ ...entry, missingScopes: [] })),
})

it('uses B only after buffers and mutation finish, preserving both members', async () => {
  status.mockResolvedValue(memberStatus(ADA.sub))
  const mounted = await render()
  rtlRender(
    <Provider store={mounted.store}>
      <SelectedAccount />
    </Provider>,
  )
  await screen.findByText(WORK.email)
  const row = screen.getByRole('group', { name: WORK.email })
  let saved!: () => void
  let mutated!: () => void
  const unregister = registerBuffer(
    () =>
      new Promise<void>((resolve) => {
        saved = resolve
      }),
  )
  chooseAccountMock.mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        mutated = resolve
      }),
  )
  try {
    await userEvent.click(within(row).getByRole('button', { name: 'Use account' }))
    expect(screen.getByLabelText('Selected account')).toHaveTextContent(ADA.sub)
    expect(chooseAccountMock).not.toHaveBeenCalled()
    await act(async () => saved())
    expect(chooseAccountMock).toHaveBeenCalledWith({ sub: WORK.sub })
    expect(screen.getByLabelText('Selected account')).toHaveTextContent(ADA.sub)
    status.mockResolvedValue(memberStatus(WORK.sub))
    await act(async () => mutated())
    await waitFor(() =>
      expect(screen.getByLabelText('Selected account')).toHaveTextContent(WORK.sub),
    )
    expect(within(row).getByText('Default')).toBeInTheDocument()
    expect(screen.getByText(ADA.email)).toBeInTheDocument()
  } finally {
    unregister()
  }
})

it('lets a removed local selection recover to the vault default explicitly', async () => {
  status.mockResolvedValue(memberStatus(ADA.sub))
  const mounted = await render()
  await screen.findByRole('group', { name: ADA.email })
  status.mockResolvedValue(memberStatus(WORK.sub, [WORK]))
  await act(async () => mounted.store.set(refreshGoogleAtom))
  await waitFor(() => expect(screen.queryByRole('group', { name: ADA.email })).toBeNull())
  const row = await screen.findByRole('group', { name: WORK.email })
  expect(within(row).getByText('Default')).toBeInTheDocument()
  const use = within(row).getByRole('button', { name: 'Use account' })
  await waitFor(() => expect(use).toBeEnabled())
  await userEvent.click(use)
  await waitFor(() => expect(chooseAccountMock).toHaveBeenCalledWith({ sub: WORK.sub }))
})

it('blocks Use B on a failed buffer save', async () => {
  status.mockResolvedValue(memberStatus(ADA.sub))
  await render()
  await screen.findByText(WORK.email)
  const unregister = registerBuffer(async () => {
    throw new Error('offline')
  })
  try {
    const row = screen.getByRole('group', { name: WORK.email })
    await userEvent.click(within(row).getByRole('button', { name: 'Use account' }))
    expect(await screen.findByRole('alert')).toBeInTheDocument()
    expect(chooseAccountMock).not.toHaveBeenCalled()
    expect(screen.getByText(/Mail and Calendar, as/)).toHaveTextContent(ADA.email)
    expect(screen.getByText('Default')).toBeInTheDocument()
  } finally {
    unregister()
  }
})

it('disconnects just A without promoting B and keeps additive consent accessible', async () => {
  status.mockResolvedValue(memberStatus(ADA.sub))
  await render()
  await screen.findByText(WORK.email)
  expect(screen.getByRole('button', { name: 'Add account' })).toBeEnabled()
  disconnectVault.mockImplementationOnce(async () => {
    status.mockResolvedValue(memberStatus(null, [WORK]))
    return { ok: true }
  })
  await userEvent.click(screen.getByRole('button', { name: `Disconnect ${ADA.email}` }))
  await userEvent.click(screen.getByRole('button', { name: 'Disconnect' }))
  await waitFor(() => expect(disconnectVault).toHaveBeenCalledWith({ sub: ADA.sub }))
  await waitFor(() => expect(screen.queryByText(ADA.email)).not.toBeInTheDocument())
  expect(screen.getByText(WORK.email)).toBeInTheDocument()
  expect(screen.queryByText('Default')).not.toBeInTheDocument()
  await userEvent.click(screen.getByRole('button', { name: 'Add account' }))
  await waitFor(() => expect(connect).toHaveBeenCalledWith('syv-ai/vault'))
})
