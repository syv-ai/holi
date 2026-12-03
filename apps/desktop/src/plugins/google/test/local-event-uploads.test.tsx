import { act, render, screen, waitFor } from '@/test/render'
import { emptyVaultSnapshot } from '@holi/shared'
import userEvent from '@testing-library/user-event'
import { createStore, Provider } from 'jotai'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { vaultWorkflow } from '@/test/vault-workflow'
import { Toaster } from '@/components/ui/sonner'
import { EventAttachments } from '../renderer/calendar/event-attachments'
import { googleAccountRevisionAtom } from '../renderer/account'
import type { EventAttachmentTarget } from '../shared/event-attachments'

const caps = vi.hoisted(() => ({
  status: vi.fn(),
  attachments: vi.fn(),
  choose: vi.fn(),
  submit: vi.fn(),
  uploadStatus: vi.fn(),
  cancel: vi.fn(),
}))

vi.mock('@/lib/trpc', () => ({
  trpc: {
    vaults: { open: { mutate: async () => emptyVaultSnapshot() } },
    cap: {
      names: { query: async () => [] },
      run: {
        mutate: async ({
          name,
          remote,
          paramsJson,
        }: {
          name: string
          remote: string
          paramsJson?: string
        }) => {
          const methods: Record<
            string,
            (remote: string, params: Record<string, unknown>) => unknown
          > = {
            'google.status': caps.status,
            'google.eventAttachments': caps.attachments,
            'google.chooseLocalEventFile': caps.choose,
            'google.submitLocalEventFile': caps.submit,
            'google.localEventFileStatus': caps.uploadStatus,
            'google.cancelLocalEventFile': caps.cancel,
          }
          const method = methods[name]
          if (!method) throw new Error(`Unexpected capability: ${name}`)
          return method(remote, JSON.parse(paramsJson ?? '{}') as Record<string, unknown>)
        },
      },
    },
  },
}))

const remote = 'git@github.com:syv-ai/notes.git'
const target: EventAttachmentTarget = {
  expectedAccountSub: 'user-1',
  calendarId: 'owner@example.test',
  eventId: 'event-1',
}
const selection = {
  operationId: '00000000-0000-4000-8000-000000000001',
  name: 'minutes.pdf',
  size: 2_048,
  mimeType: 'application/pdf',
}
function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const unknownStatus = {
  operationId: selection.operationId,
  name: selection.name,
  size: selection.size,
  upload: 'unknown' as const,
  phase: 'unknown' as const,
  pending: false,
  cancelled: false,
  reconnect: false,
  attachment: null,
  driveUrl: null,
  message:
    'Google may have received this file. Check Drive; this operation will not upload it again.',
}

let store: ReturnType<typeof createStore>

beforeEach(async () => {
  store = createStore()
  caps.status.mockReset().mockResolvedValue({
    account: { sub: 'user-1', email: 'person@example.test' },
    currentSub: 'user-1',
    defaultSub: 'user-1',
    accounts: [{ sub: 'user-1', email: 'person@example.test', missingScopes: [] }],
    needsReconnect: false,
    missingScopes: [],
  })
  caps.attachments.mockReset().mockResolvedValue({ attachments: [], canAttach: true })
  caps.choose.mockReset().mockResolvedValue(selection)
  caps.submit.mockReset().mockRejectedValue(new Error('The reply was lost.'))
  caps.uploadStatus.mockReset().mockResolvedValue(null)
  caps.cancel.mockReset().mockResolvedValue(undefined)
  await vaultWorkflow(store).open(remote)
  // @ts-expect-error the preload bridge is not typed onto the test window.
  window.holi = { openExternal: vi.fn() }
})

afterEach(() => {
  // @ts-expect-error as above.
  delete window.holi
})

function renderAttachments() {
  return render(
    <Provider store={store}>
      <EventAttachments
        remote={remote}
        target={target}
        eventTitle="Team sync"
        onOpenExternal={vi.fn()}
        onOpenConnections={vi.fn()}
        openCalendar={vi.fn()}
      />
    </Provider>,
  )
}

describe('local event file upload flow', () => {
  test('requires explicit confirmation and recovers a lost reply with read-only status', async () => {
    const user = userEvent.setup()
    renderAttachments()
    await user.click(await screen.findByRole('button', { name: 'Upload from this machine' }))
    const review = await screen.findByRole('dialog', { name: 'Upload and attach this file?' })
    expect(review).toHaveTextContent(selection.name)
    expect(review).toHaveTextContent(/2[,.]048 bytes/)
    expect(review).toHaveTextContent(/current eligible guests/i)
    expect(review).toHaveTextContent(/private viewer access/i)
    expect(review).toHaveTextContent(/preserving existing stronger access/i)
    expect(review).toHaveTextContent(/no public access will be granted/i)
    expect(review).toHaveTextContent(/may email guests/i)
    expect(caps.submit).not.toHaveBeenCalled()

    const upload = screen.getByRole('button', { name: 'Upload, attach and share' })
    upload.focus()
    await user.keyboard('{Enter}')
    expect(caps.submit).not.toHaveBeenCalled()
    await user.click(upload)
    expect(caps.submit).toHaveBeenCalledTimes(1)
    await waitFor(() => expect(screen.getByText(/outcome is unknown/i)).toBeInTheDocument())

    caps.uploadStatus.mockResolvedValue(unknownStatus)
    await user.click(screen.getByRole('button', { name: 'Check upload status (read-only)' }))
    await waitFor(() => expect(screen.getByText(/will not upload it again/i)).toBeInTheDocument())
    expect(caps.submit).toHaveBeenCalledTimes(1)
    expect(caps.uploadStatus).toHaveBeenCalledWith(remote, target)
  })

  test('a failed read-only status check is raised again and can be retried after remount', async () => {
    const user = userEvent.setup()
    caps.submit.mockResolvedValue(unknownStatus)
    render(<Toaster />)
    const first = renderAttachments()
    await user.click(await screen.findByRole('button', { name: 'Upload from this machine' }))
    await user.click(await screen.findByRole('button', { name: 'Upload, attach and share' }))
    await screen.findByText(/outcome is unknown/i)

    caps.uploadStatus.mockRejectedValueOnce(new Error('Status is unavailable.'))
    await user.click(await screen.findByRole('button', { name: 'Check upload status (read-only)' }))
    expect(await screen.findByText('Status is unavailable.')).toBeInTheDocument()
    first.unmount()

    renderAttachments()
    expect(await screen.findByText('Status is unavailable.')).toBeInTheDocument()
    const retry = await screen.findByRole('button', { name: 'Retry' })
    expect(retry).toBeEnabled()
    caps.uploadStatus.mockResolvedValueOnce(unknownStatus)
    await user.click(retry)
    expect(await screen.findByText(/will not upload it again/i)).toBeInTheDocument()
    expect(caps.submit).toHaveBeenCalledTimes(1)
  })

  test('late cancellation status cannot resurrect a settled upload operation', async () => {
    const user = userEvent.setup()
    const submitted = deferred<typeof unknownStatus>()
    const cancelled = deferred<void>()
    const status = deferred<typeof unknownStatus>()
    caps.submit.mockReturnValueOnce(submitted.promise)
    caps.cancel.mockReturnValueOnce(cancelled.promise)
    caps.uploadStatus.mockReturnValueOnce(status.promise)
    renderAttachments()
    await user.click(await screen.findByRole('button', { name: 'Upload from this machine' }))
    await user.click(await screen.findByRole('button', { name: 'Upload, attach and share' }))
    await user.click(await screen.findByRole('button', { name: 'Stop remaining work' }))
    await waitFor(() => expect(caps.cancel).toHaveBeenCalledTimes(1))

    await act(async () => submitted.resolve(unknownStatus))
    expect(await screen.findByText(/outcome is unknown/i)).toBeInTheDocument()
    await act(async () => cancelled.resolve())
    await act(async () =>
      status.resolve({ ...unknownStatus, message: 'Stale cancellation result.' }),
    )
    expect(screen.queryByText('Stale cancellation result.')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Upload from this machine' })).toBeEnabled()
    expect(caps.submit).toHaveBeenCalledTimes(1)
  })

  test('a second event view cannot start another write while local selection is staged', async () => {
    const user = userEvent.setup()
    const attachmentCard = (key: string) => (
      <EventAttachments
        key={key}
        remote={remote}
        target={target}
        eventTitle="Team sync"
        onOpenExternal={vi.fn()}
        onOpenConnections={vi.fn()}
        openCalendar={vi.fn()}
      />
    )
    render(<Provider store={store}>{[attachmentCard('first'), attachmentCard('second')]}</Provider>)
    const buttons = await screen.findAllByRole('button', { name: 'Upload from this machine' })
    await user.click(buttons[0]!)
    await screen.findByRole('dialog', { name: 'Upload and attach this file?' })
    expect(
      screen.getAllByRole('button', { name: 'Upload from this machine', hidden: true })[1],
    ).toBeDisabled()
    expect(caps.submit).not.toHaveBeenCalled()
  })

  test('unmounting an unsubmitted selection cancels it without uploading', async () => {
    const user = userEvent.setup()
    const { unmount } = renderAttachments()
    await user.click(await screen.findByRole('button', { name: 'Upload from this machine' }))
    await screen.findByRole('dialog', { name: 'Upload and attach this file?' })
    unmount()
    await waitFor(() => expect(caps.cancel).toHaveBeenCalled())
    expect(caps.submit).not.toHaveBeenCalled()
  })

  test('an account revision closes and cancels an unsubmitted selection', async () => {
    const user = userEvent.setup()
    renderAttachments()
    await user.click(await screen.findByRole('button', { name: 'Upload from this machine' }))
    await screen.findByRole('dialog', { name: 'Upload and attach this file?' })
    await act(async () => store.set(googleAccountRevisionAtom, (value) => value + 1))
    await waitFor(() => expect(caps.cancel).toHaveBeenCalled())
    expect(
      screen.queryByRole('dialog', { name: 'Upload and attach this file?' }),
    ).not.toBeInTheDocument()
    expect(caps.submit).not.toHaveBeenCalled()
  })

  test('dialog cancellation cancels staged work without submitting it', async () => {
    const user = userEvent.setup()
    renderAttachments()
    await user.click(await screen.findByRole('button', { name: 'Upload from this machine' }))
    await screen.findByRole('dialog', { name: 'Upload and attach this file?' })
    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    await waitFor(() =>
      expect(caps.cancel).toHaveBeenCalledWith(remote, {
        ...target,
        operationId: selection.operationId,
      }),
    )
    expect(caps.submit).not.toHaveBeenCalled()
  })
})
