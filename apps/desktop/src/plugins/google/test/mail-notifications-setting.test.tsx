import { render, screen, waitFor } from '@/test/render'
import userEvent from '@testing-library/user-event'
import { Provider, createStore } from 'jotai'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { activeRemoteAtom, loadVaultSettingsAtom } from '@/plugin-api'
import { vaultWorkflow } from '@/test/vault-workflow'
import { emptyVaultSnapshot } from '@holi/shared'
import { MailNotificationsSetting } from '../renderer/mail-notifications-setting'

const read = vi.fn()
const write = vi.fn()
let readState: ReturnType<typeof initial>

vi.mock('@/lib/trpc', () => ({
  trpc: {
    vaults: { open: { mutate: async () => emptyVaultSnapshot() } },
    settings: {
      read: { query: (params: unknown) => read(params) },
      write: { mutate: (params: unknown) => write(params) },
    },
  },
}))

const initial = () => ({
  pluginValues: { google: { mailNotifications: false, anonymizeMailNotifications: false } },
  plugins: { vault: {}, localOff: [] },
})

async function mount() {
  const store = createStore()
  store.set(activeRemoteAtom, 'syv-ai/vault')
  await vaultWorkflow(store).open('syv-ai/vault')
  await store.set(loadVaultSettingsAtom, { force: true })
  const result = render(
    <Provider store={store}>
      <MailNotificationsSetting />
    </Provider>,
  )
  return { ...result, store }
}

describe('mail notification settings', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    read.mockImplementation(async () => readState)
    write.mockImplementation(async ({ localJson }: { localJson: string }) => {
      const patch = JSON.parse(localJson) as { google: Record<string, boolean> }
      Object.assign(readState.pluginValues.google, patch.google)
      return { warnings: [] }
    })
    readState = initial()
  })

  afterEach(() => vi.restoreAllMocks())

  it('persists opt-in and privacy independently across reload and remount', async () => {
    const user = userEvent.setup()
    const view = await mount()
    await user.click(screen.getByRole('switch', { name: 'Show desktop mail notifications' }))
    await waitFor(() => expect(readState.pluginValues.google.mailNotifications).toBe(true))
    await user.click(
      screen.getByRole('switch', { name: 'Hide sender and subject in email notifications' }),
    )
    await waitFor(() => expect(readState.pluginValues.google.anonymizeMailNotifications).toBe(true))
    view.unmount()
    await view.store.set(loadVaultSettingsAtom, { force: true })
    render(
      <Provider store={view.store}>
        <MailNotificationsSetting />
      </Provider>,
    )
    expect(
      await screen.findByRole('switch', { name: 'Show desktop mail notifications' }),
    ).toBeChecked()
    expect(
      screen.getByRole('switch', { name: 'Hide sender and subject in email notifications' }),
    ).toBeChecked()
  })

  it('does not show unsaved privacy as enabled after notifications are enabled', async () => {
    const user = userEvent.setup()
    await mount()
    write.mockRejectedValueOnce(new Error('write failed'))
    await user.click(
      screen.getByRole('switch', { name: 'Hide sender and subject in email notifications' }),
    )
    await screen.findByRole('alert')
    await user.click(screen.getByRole('switch', { name: 'Show desktop mail notifications' }))
    await waitFor(() => expect(readState.pluginValues.google.mailNotifications).toBe(true))
    expect(
      screen.getByRole('switch', { name: 'Hide sender and subject in email notifications' }),
    ).not.toBeChecked()
    expect(readState.pluginValues.google.anonymizeMailNotifications).toBe(false)
  })

  it('retries a failed privacy write as privacy without changing opt-in', async () => {
    const user = userEvent.setup()
    await mount()
    write.mockRejectedValueOnce(new Error('write failed'))
    await user.click(
      screen.getByRole('switch', { name: 'Hide sender and subject in email notifications' }),
    )
    await screen.findByRole('alert')
    await user.click(screen.getByRole('button', { name: 'Retry desktop mail notifications' }))
    await waitFor(() => expect(write).toHaveBeenCalledTimes(2))
    expect(JSON.parse(write.mock.calls[1]![0].localJson)).toEqual({
      google: { anonymizeMailNotifications: true },
    })
    expect(readState.pluginValues.google).toEqual({
      mailNotifications: false,
      anonymizeMailNotifications: true,
    })
  })
})
