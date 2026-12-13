import { act, fireEvent, render, screen, waitFor } from '@/test/render'
import { beforeEach, expect, test, vi } from 'vitest'
import { MailLabelsSettings } from '../renderer/mail-labels-settings'
import { MAIL_LABELS, type MailLabelPreferences } from '../shared/mail-labels'

const { read, write } = vi.hoisted(() => ({ read: vi.fn(), write: vi.fn() }))
vi.mock('../renderer/google-cap', () => ({
  googleCap: { mailLabelPreferences: read, setMailLabelPreferences: write },
}))
const initial: MailLabelPreferences = {
  enabled: [...MAIL_LABELS],
  automatic: false,
  boardSync: true,
  revision: 1,
}

beforeEach(() => {
  vi.clearAllMocks()
  read.mockResolvedValue(initial)
  write.mockImplementation(async (_vault, input) => ({
    ...initial,
    ...input.preferences,
    revision: input.expectedRevision + 1,
  }))
})

test('automatic classification starts off and enabling grants general consent', async () => {
  render(<MailLabelsSettings vault="owner/vault" accountSub="account-a" />)
  const automatic = await screen.findByRole('switch', {
    name: 'Enable automatic mail classification',
  })
  expect(automatic).not.toBeChecked()
  await act(async () => fireEvent.click(automatic))
  await waitFor(() =>
    expect(write).toHaveBeenCalledWith('owner/vault', {
      expectedAccountSub: 'account-a',
      preferences: { enabled: [...MAIL_LABELS], automatic: true, boardSync: true },
      expectedRevision: 1,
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
      preferences: { enabled: [], automatic: false, boardSync: true },
      expectedRevision: 1,
    }),
  )
  expect(reply).not.toBeChecked()
})

test('refused approval leaves automatic classification off and lets the person try again', async () => {
  write.mockRejectedValueOnce(new Error('Could not save'))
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

test('board sync saves independently of automatic classification and labels', async () => {
  let saved = { ...initial, automatic: true }
  read.mockImplementation(async () => saved)
  write.mockImplementation(async (_vault, input) => {
    if (input.expectedRevision !== saved.revision) throw new Error('Preferences changed')
    saved = { ...saved, ...input.preferences, revision: saved.revision + 1 }
    return saved
  })
  const first = render(<MailLabelsSettings vault="owner/vault" accountSub="account-a" />)
  const boardSync = await screen.findByRole('switch', { name: 'Sync actionable mail to board' })
  expect(boardSync).toBeChecked()
  await act(async () => fireEvent.click(boardSync))
  await waitFor(() => expect(boardSync).not.toBeChecked())
  expect(screen.getByRole('switch', { name: 'Enable automatic mail classification' })).toBeChecked()
  expect(screen.getByRole('switch', { name: 'Enable Reply needed' })).toBeChecked()
  first.unmount()
  render(<MailLabelsSettings vault="owner/vault" accountSub="account-a" />)
  expect(
    await screen.findByRole('switch', { name: 'Sync actionable mail to board' }),
  ).not.toBeChecked()
  const automatic = screen.getByRole('switch', { name: 'Enable automatic mail classification' })
  await act(async () => fireEvent.click(automatic))
  await waitFor(() => expect(automatic).not.toBeChecked())
  expect(screen.getByRole('switch', { name: 'Sync actionable mail to board' })).not.toBeChecked()
})
