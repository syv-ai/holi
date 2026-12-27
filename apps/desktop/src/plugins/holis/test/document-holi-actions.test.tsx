import { render, screen } from '@/test/render'
import userEvent from '@testing-library/user-event'
import { Provider, createStore } from 'jotai'
import { Toaster } from 'sonner'
import { afterEach, expect, test, vi } from 'vitest'
import { activeRemoteAtom, toast } from '@/plugin-api'
import { ApproveHoliDialog } from '../renderer/approve-holi-dialog'
import { DocumentHoliActions } from '../renderer/document-holi-actions'
import {
  approvePendingAtom,
  holisAtom,
  holiWizardAtom,
  pendingApprovalAtom,
  sendToHoliAtom,
  type HoliSummary,
} from '../renderer/state'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'

const { send, create, approve, openSession } = vi.hoisted(() => ({
  send: vi.fn(),
  create: vi.fn(),
  approve: vi.fn(),
  openSession: vi.fn(),
}))
vi.mock('@/plugin-api', async (original) => {
  const { atom } = await import('jotai')
  return {
    ...(await original<typeof import('@/plugin-api')>()),
    showAgentSessionAtom: atom(null, (...args: unknown[]) => openSession(...args)),
  }
})

vi.mock('../renderer/holis-cap', () => ({
  holiCap: {
    list: vi.fn(),
    send: (...a: unknown[]) => send(...a),
    create: (...a: unknown[]) => create(...a),
    approve: (...a: unknown[]) => approve(...a),
  },
}))

afterEach(() => {
  toast.dismiss()
  vi.clearAllMocks()
})

const holi = (over: Partial<HoliSummary>): HoliSummary => ({
  id: 'x',
  path: '.holi/holis/x/holi.yaml',
  dir: '.holi/holis/x',
  local: false,
  folder: true,
  name: 'X',
  status: 'approved',
  provider: 'claude',
  accepts: [],
  allow: [],
  soul: 'Do it.',
  unknownKeys: [],
  fingerprint: 'f',
  runs: [],
  ...over,
})

function setup(holis?: HoliSummary[]) {
  const store = createStore()
  store.set(activeRemoteAtom, 'o/vault')
  store.set(
    holisAtom,
    holis ?? [
      holi({ id: 'proposal', name: 'Proposal', accepts: ['kunder/**/*.md'], status: 'new' }),
      holi({ id: 'notes', name: 'Notes tidy', accepts: ['Notes/**'] }),
      holi({ id: 'any', name: 'Any document' }),
      holi({ id: 'broken', name: 'Broken', status: 'invalid' }),
    ],
  )
  render(
    <Provider store={store}>
      <DropdownMenu>
        <DropdownMenuTrigger aria-label="More with this document">More</DropdownMenuTrigger>
        <DropdownMenuContent>
          <DocumentHoliActions path="kunder/nordlys.md" />
        </DropdownMenuContent>
      </DropdownMenu>
      <ApproveHoliDialog />
      <Toaster />
    </Provider>,
  )
  return store
}

test('lists the Holis that take the document first, broken ones never', async () => {
  setup()
  await userEvent.click(screen.getByLabelText('More with this document'))
  expect(screen.getByText('Send to Holi')).toBeTruthy()
  expect(screen.getByRole('menuitem', { name: /Proposal/ })).toBeTruthy()
  expect(screen.getByRole('menuitem', { name: /All Holis/ })).toBeTruthy()
  expect(screen.queryByText('Broken')).toBeNull()
})

test('says why when no Holi can be sent to because the default agent is unknown', async () => {
  const reason = 'the reason main gave'
  setup([
    holi({ id: 'broken', status: 'invalid', error: 'its own fault' }),
    holi({ status: 'invalid', error: reason, agentUnknown: reason }),
  ])
  await userEvent.click(screen.getByLabelText('More with this document'))
  expect(screen.getByRole('menuitem', { name: reason })).toBeTruthy()
})

test('a Holi not approved here asks first, showing its soul', async () => {
  const store = setup()
  await userEvent.click(screen.getByLabelText('More with this document'))
  await userEvent.click(screen.getByRole('menuitem', { name: /Proposal/ }))
  expect(send).not.toHaveBeenCalled()
  expect(store.get(pendingApprovalAtom)?.path).toBe('kunder/nordlys.md')
  expect(await screen.findByText('Run Proposal on this machine?')).toBeTruthy()
  expect(screen.getByText('Do it.')).toBeTruthy()
})

test('New Holi opens the wizard from the document folder', async () => {
  const store = setup()
  await userEvent.click(screen.getByLabelText('More with this document'))
  await userEvent.click(screen.getByRole('menuitem', { name: /New Holi/ }))
  expect(create).not.toHaveBeenCalled()
  expect(store.get(holiWizardAtom)).toEqual({
    mode: 'create',
    draft: { accepts: ['kunder/**/*.md'] },
  })
})

test('a refused send says why', async () => {
  send.mockRejectedValueOnce(new Error('It is busy.'))
  setup()
  await userEvent.click(screen.getByLabelText('More with this document'))
  await userEvent.click(screen.getByRole('menuitem', { name: /Any document/ }))
  expect(send).toHaveBeenCalledWith('o/vault', { holi: 'any', path: 'kunder/nordlys.md' })
  expect(await screen.findByText('It is busy.')).toBeVisible()
})

test('switching vaults before approval cannot approve the next vault’s Holi', async () => {
  const store = setup()
  store.set(pendingApprovalAtom, { holi: holi({ id: 'proposal', status: 'new' }) })
  store.set(activeRemoteAtom, 'o/other')
  await store.set(approvePendingAtom)
  expect(approve).not.toHaveBeenCalled()
  expect(store.get(pendingApprovalAtom)).toBeNull()
})

test('an approval does not dispatch after its request is replaced', async () => {
  let finishApproval!: (value: HoliSummary) => void
  approve.mockImplementationOnce(
    () => new Promise<HoliSummary>((resolve) => (finishApproval = resolve)),
  )
  const store = setup()
  const original = holi({ id: 'proposal', status: 'new' })
  const replacement = holi({ id: 'any', status: 'new' })
  store.set(pendingApprovalAtom, { holi: original, path: 'kunder/nordlys.md' })
  const result = store.set(approvePendingAtom)
  store.set(pendingApprovalAtom, { holi: replacement, path: 'other.md' })
  finishApproval(holi({ id: 'proposal', status: 'approved' }))
  await result
  expect(send).not.toHaveBeenCalled()
  expect(store.get(pendingApprovalAtom)?.holi.id).toBe('any')
})

test('a late approval failure does not replace the current request error', async () => {
  let failApproval!: (reason: Error) => void
  approve.mockImplementationOnce(
    () => new Promise<HoliSummary>((_resolve, reject) => (failApproval = reject)),
  )
  const store = setup()
  store.set(pendingApprovalAtom, {
    holi: holi({ id: 'proposal', status: 'new' }),
    path: 'kunder/nordlys.md',
  })
  const result = store.set(approvePendingAtom)
  const replacement = holi({ id: 'any', status: 'new' })
  store.set(pendingApprovalAtom, { holi: replacement, path: 'other.md' })
  failApproval(new Error('The old request failed.'))
  expect(await result).toEqual({ ok: true })
  expect(store.get(pendingApprovalAtom)?.holi.id).toBe('any')
})

test('an approval does not dispatch into a different active vault', async () => {
  let finishApproval!: (value: HoliSummary) => void
  approve.mockImplementationOnce(
    () => new Promise<HoliSummary>((resolve) => (finishApproval = resolve)),
  )
  const store = setup()
  store.set(pendingApprovalAtom, {
    holi: holi({ id: 'proposal', status: 'new' }),
    path: 'kunder/nordlys.md',
  })
  const result = store.set(approvePendingAtom)
  store.set(activeRemoteAtom, 'o/another-vault')
  finishApproval(holi({ id: 'proposal', status: 'approved' }))
  await result
  expect(send).not.toHaveBeenCalled()
  expect(store.get(pendingApprovalAtom)).toBeNull()
  store.set(activeRemoteAtom, 'o/vault')
  expect(store.get(pendingApprovalAtom)?.holi.id).toBe('proposal')
})

test('a cancelled approval does not dispatch when it completes', async () => {
  let finishApproval!: (value: HoliSummary) => void
  approve.mockImplementationOnce(
    () => new Promise<HoliSummary>((resolve) => (finishApproval = resolve)),
  )
  const store = setup()
  store.set(pendingApprovalAtom, {
    holi: holi({ id: 'proposal', status: 'new' }),
    path: 'kunder/nordlys.md',
  })
  const result = store.set(approvePendingAtom)
  store.set(pendingApprovalAtom, null)
  finishApproval(holi({ id: 'proposal', status: 'approved' }))
  await result
  expect(send).not.toHaveBeenCalled()
  expect(store.get(pendingApprovalAtom)).toBeNull()
})

test('a send completing after a vault switch does not open the session in the new vault', async () => {
  const store = setup()
  let finish!: (value: { sessionId: string }) => void
  send.mockImplementationOnce(() => new Promise((resolve) => (finish = resolve)))
  const result = store.set(sendToHoliAtom, { holi: holi({ id: 'any' }), path: 'kunder/nordlys.md' })
  store.set(activeRemoteAtom, 'o/another-vault')
  finish({ sessionId: 'original' })
  await result
  expect(openSession).not.toHaveBeenCalled()
})

test('a session opening failure reports why after the send succeeds', async () => {
  send.mockResolvedValueOnce({ sessionId: 'session' })
  openSession.mockRejectedValueOnce(new Error('The session is unavailable.'))
  setup()
  await userEvent.click(screen.getByLabelText('More with this document'))
  await userEvent.click(screen.getByRole('menuitem', { name: /Any document/ }))
  expect(await screen.findByText('The session is unavailable.')).toBeVisible()
  expect(send).toHaveBeenCalledTimes(1)
})

test('a send refused after the approval says why once its dialog has closed', async () => {
  approve.mockResolvedValueOnce(holi({ id: 'proposal', name: 'Proposal' }))
  send.mockRejectedValueOnce(new Error('It is busy.'))
  setup()
  await userEvent.click(screen.getByLabelText('More with this document'))
  await userEvent.click(screen.getByRole('menuitem', { name: /Proposal/ }))
  await userEvent.click(await screen.findByRole('button', { name: /Approve/ }))
  expect(await screen.findByText('It is busy.')).toBeVisible()
  expect(screen.queryByRole('dialog')).toBeNull()
})
