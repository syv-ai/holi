import { act, fireEvent, render, screen, waitFor } from '@/test/render'
import { beforeEach, expect, test, vi } from 'vitest'
import { MailLabelsSettings } from '../renderer/mail-labels-settings'
import { MAIL_LABELS, type MailLabelPreferences } from '../shared/mail-labels'

const { read, write } = vi.hoisted(() => ({ read: vi.fn(), write: vi.fn() }))
vi.mock('../renderer/google-cap', () => ({
  googleCap: { mailLabelPreferences: read, setMailLabelPreferences: write },
}))
const initial: MailLabelPreferences & { currentProvider: string } = {
  enabled: [...MAIL_LABELS],
  automatic: false,
  approvedProvider: null,
  revision: 1,
  currentProvider: 'pi',
}

beforeEach(() => {
  vi.clearAllMocks()
  read.mockResolvedValue(initial)
  write.mockImplementation(async (_vault, input) => ({
    ...initial,
    ...input.preferences,
    revision: input.expectedRevision + 1,
    approvedProvider: input.preferences.automatic
      ? (input.expectedProvider ?? initial.approvedProvider)
      : null,
  }))
})

test('automatic classification starts off and approves the current provider rather than an absent approval', async () => {
  render(<MailLabelsSettings vault="owner/vault" accountSub="account-a" />)
  const automatic = await screen.findByRole('switch', {
    name: 'Enable automatic mail classification',
  })
  expect(automatic).not.toBeChecked()
  await act(async () => fireEvent.click(automatic))
  await waitFor(() =>
    expect(write).toHaveBeenCalledWith('owner/vault', {
      expectedAccountSub: 'account-a',
      preferences: { enabled: [...MAIL_LABELS], automatic: true },
      expectedRevision: 1,
      expectedProvider: 'pi',
    }),
  )
  expect(automatic).toBeChecked()
})

test('turning off the last label saves an empty enabled list without restoring defaults', async () => {
  read.mockResolvedValue({ ...initial, enabled: ['reply-needed'] })
  render(<MailLabelsSettings vault="owner/vault" accountSub="account-a" />)
  const reply = await screen.findByRole('switch', { name: 'Enable Reply needed' })
  await act(async () => fireEvent.click(reply))
  await waitFor(() =>
    expect(write).toHaveBeenCalledWith('owner/vault', {
      expectedAccountSub: 'account-a',
      preferences: { enabled: [], automatic: false },
      expectedRevision: 1,
      expectedProvider: undefined,
    }),
  )
  expect(reply).not.toBeChecked()
})

test('refused approval leaves automatic classification off and lets the person try again', async () => {
  write.mockRejectedValueOnce(new Error('Provider changed'))
  render(<MailLabelsSettings vault="owner/vault" accountSub="account-a" />)
  const automatic = await screen.findByRole('switch', {
    name: 'Enable automatic mail classification',
  })
  await act(async () => fireEvent.click(automatic))
  expect(await screen.findByRole('alert')).toBeInTheDocument()
  expect(automatic).not.toBeChecked()
  await act(async () => fireEvent.click(automatic))
  await waitFor(() => expect(automatic).toBeChecked())
})

test('label edits keep a drifted provider paused until its named approval action', async () => {
  const drifted = { ...initial, automatic: true, approvedProvider: 'pi', currentProvider: 'codex' }
  read.mockResolvedValue(drifted)
  write.mockImplementation(async (_vault, input) => ({
    ...drifted,
    ...input.preferences,
    approvedProvider: input.expectedProvider ?? drifted.approvedProvider,
    revision: input.expectedRevision + 1,
  }))
  render(<MailLabelsSettings vault="owner/vault" accountSub="account-a" />)
  const reply = await screen.findByRole('switch', { name: 'Enable Reply needed' })
  expect(screen.getByText('Automatic classification paused')).toBeInTheDocument()
  await act(async () => fireEvent.click(reply))
  await waitFor(() => expect(reply).not.toBeChecked())
  expect(write.mock.calls.at(-1)?.[1]).toMatchObject({ expectedProvider: undefined })
  expect(screen.getByText('Automatic classification paused')).toBeInTheDocument()
  await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Approve codex' })))
  await waitFor(() =>
    expect(screen.queryByText('Automatic classification paused')).not.toBeInTheDocument(),
  )
  expect(write.mock.calls.at(-1)?.[1]).toMatchObject({ expectedProvider: 'codex' })
})
