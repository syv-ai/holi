import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor } from '@/test/render'
import type { ProviderService } from '@holi/shared'
import type { ServiceProps } from '../renderer/service-cap'
import { MailView } from '../renderer/mail-view'

const { execute, contactSuggestions } = vi.hoisted(() => ({
  execute: vi.fn(),
  contactSuggestions: vi.fn<typeof import('../renderer/service-cap').contactSuggestions>(),
}))

vi.mock('../renderer/service-cap', () => ({
  execute,
  ProviderExecutionError: class ProviderExecutionError extends Error {
    constructor(readonly error: { code: string; message: string }) {
      super(error.message)
    }
  },
  createTask: vi.fn(),
  contactSuggestions,
}))

vi.mock('@/plugin-api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/plugin-api')>()
  return { ...actual, useHasCapability: () => false }
})

const scope = { vault: 'vault', provider: 'limited', account: 'mailbox' }
const thread = {
  ...scope,
  id: 'thread-1',
  subject: 'A note',
  messageIds: ['message-1'],
  folderIds: ['inbox'],
  labelIds: [],
  unread: true,
}
const message = {
  ...scope,
  id: 'message-1',
  threadId: 'thread-1',
  from: { address: 'sender@example.test' },
  to: [{ address: 'me@example.test' }],
  subject: 'A note',
  bodyText: 'Hello there',
  attachments: [
    {
      ...scope,
      id: 'file-1',
      parentId: 'message-1',
      filename: 'agenda.pdf',
      mediaType: 'application/pdf',
      size: 2048,
    },
  ],
  folderIds: ['inbox'],
  labelIds: [],
}

function props(provider: string): ServiceProps<'mail'> {
  const service: ProviderService<'mail'> = {
    kind: 'mail',
    provider,
    account: 'mailbox',
    operations: ['folders', 'threads', 'messages', 'triage'],
  }
  execute.mockImplementation(async (_remote, _service, operation, request) => {
    if (operation === 'folders') return [{ ...scope, id: 'inbox', name: 'Inbox', role: 'inbox' }]
    if (operation === 'threads') return { items: [thread], nextCursor: null }
    if (operation === 'messages' && request.threadId === 'thread-1') return [message]
    return undefined
  })
  return { service, remote: 'vault' }
}

beforeEach(() => {
  execute.mockReset()
  contactSuggestions.mockReset().mockResolvedValue([])
})

describe('MailView', () => {
  it('replaces loaded threads after a foreground refresh so remote deletions disappear', async () => {
    vi.useFakeTimers()
    const binding = props('proton')
    const view = render(<MailView {...binding} />)
    await act(async () => {
      await Promise.resolve()
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(screen.getByRole('button', { name: 'A note' })).toBeInTheDocument()
    execute.mockImplementation(async (_remote, _service, operation) => {
      if (operation === 'threads') return { items: [], nextCursor: null }
      return undefined
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000)
    })
    expect(screen.queryByRole('button', { name: 'A note' })).toBeNull()
    view.unmount()
    vi.useRealTimers()
  })

  it('keeps previously loaded threads visible with a stale notice after refresh fails', async () => {
    vi.useFakeTimers()
    const binding = props('proton')
    render(<MailView {...binding} />)
    await act(async () => {
      await Promise.resolve()
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(screen.getByRole('button', { name: 'A note' })).toBeInTheDocument()
    execute.mockImplementation(async (_remote, _service, operation) => {
      if (operation === 'threads') throw new Error('Offline')
      return undefined
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000)
    })
    expect(screen.getByText('Offline')).toBeInTheDocument()
    expect(screen.getByText(/Previously loaded mail is shown/)).toBeInTheDocument()
    vi.useRealTimers()
  })

  it('keeps an open compose action bound to the account that opened it', async () => {
    const binding = props('limited')
    binding.service = { ...binding.service, operations: [...binding.service.operations, 'send'] }
    const view = render(<MailView {...binding} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Compose' }))
    view.rerender(<MailView {...binding} service={{ ...binding.service, account: 'account-b' }} />)
    fireEvent.change(screen.getByRole('combobox', { name: 'To' }), {
      target: { value: 'recipient@example.test' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    await waitFor(() =>
      expect(execute).toHaveBeenCalledWith('vault', binding.service, 'send', expect.anything()),
    )
  })

  it('keeps the compose draft and prevents replay after an uncertain send', async () => {
    const binding = props('limited')
    binding.service = { ...binding.service, operations: [...binding.service.operations, 'send'] }
    execute.mockImplementation(async (_remote, _service, operation) => {
      if (operation === 'send')
        throw new (await import('../renderer/service-cap')).ProviderExecutionError({
          code: 'uncertain',
          message: 'Send status uncertain',
        })
      if (operation === 'folders') return [{ ...scope, id: 'inbox', name: 'Inbox', role: 'inbox' }]
      if (operation === 'threads') return { items: [thread], nextCursor: null }
      return undefined
    })
    render(<MailView {...binding} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Compose' }))
    fireEvent.change(screen.getByRole('combobox', { name: 'To' }), {
      target: { value: 'recipient@example.test' },
    })
    fireEvent.change(screen.getByRole('textbox', { name: 'Message' }), {
      target: { value: 'Keep this draft' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))

    expect(await screen.findAllByText(/may have completed/i)).toHaveLength(1)
    expect(screen.getByRole('textbox', { name: 'Message' })).toHaveValue('Keep this draft')
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    expect(execute.mock.calls.filter((call) => call[2] === 'send')).toHaveLength(1)
  })

  it.each(['google', 'limited'])('reads mail from the %s service binding', async (provider) => {
    const binding = props(provider)
    render(<MailView {...binding} />)

    const item = await screen.findByRole('button', { name: 'A note' })
    fireEvent.click(item)

    expect(await screen.findByText('Hello there')).toBeTruthy()
    expect(screen.getByText('agenda.pdf · 2048 bytes')).toBeTruthy()
    expect(execute).toHaveBeenCalledWith('vault', binding.service, 'threads', expect.anything())
    await waitFor(() =>
      expect(execute).toHaveBeenCalledWith('vault', binding.service, 'messages', {
        threadId: 'thread-1',
      }),
    )
  })
})

it('shows contact lookup failures while keeping manual recipient entry available', async () => {
  const binding = props('limited')
  binding.service = { ...binding.service, operations: [...binding.service.operations, 'send'] }
  binding.contacts = {
    kind: 'contacts',
    provider: 'dav',
    account: 'contacts-a',
    operations: ['addressBooks', 'contacts'],
  }
  contactSuggestions.mockRejectedValueOnce(
    new (await import('../renderer/service-cap')).ProviderExecutionError({
      code: 'offline',
      message: 'Contacts are offline.',
    }),
  )
  render(<MailView {...binding} />)
  fireEvent.click(await screen.findByRole('button', { name: 'Compose' }))
  fireEvent.change(screen.getByRole('combobox', { name: 'To' }), { target: { value: 'ada' } })
  expect(await screen.findByRole('alert')).toHaveTextContent(/contacts are unavailable/i)
  expect(screen.getByRole('combobox', { name: 'To' })).toHaveValue('ada')
  expect(screen.getByRole('button', { name: 'Send' })).toBeEnabled()
})

it('aborts contact suggestions when the account changes', async () => {
  const binding = props('limited')
  binding.service = { ...binding.service, operations: [...binding.service.operations, 'send'] }
  binding.contacts = {
    kind: 'contacts',
    provider: 'dav',
    account: 'contacts-a',
    operations: ['addressBooks', 'contacts'],
  }
  contactSuggestions.mockResolvedValueOnce([{ name: 'Ada', address: 'ada@example.test' }])
  const view = render(<MailView {...binding} />)
  fireEvent.click(await screen.findByRole('button', { name: 'Compose' }))
  fireEvent.change(screen.getByRole('combobox', { name: 'To' }), { target: { value: 'ada' } })
  await waitFor(() =>
    expect(
      view.container.ownerDocument.querySelector('option[value="ada@example.test"]'),
    ).not.toBeNull(),
  )
  const signal = contactSuggestions.mock.calls.at(-1)?.[3]
  expect(signal?.aborted).toBe(false)

  const next = {
    ...binding,
    contacts: { ...binding.contacts, account: 'contacts-b' },
  }
  view.rerender(<MailView {...next} />)

  expect(signal?.aborted).toBe(true)
  expect(view.container.ownerDocument.querySelector('option[value="ada@example.test"]')).toBeNull()
  expect(screen.getByRole('combobox', { name: 'To' })).toHaveValue('ada')
})

it('forwards the selected attachment references without changing their message identity', async () => {
  const binding = props('limited')
  binding.service = {
    ...binding.service,
    operations: [...binding.service.operations, 'createDraft'],
  }
  render(<MailView {...binding} />)
  fireEvent.click(await screen.findByRole('button', { name: 'A note' }))
  await screen.findByText('Hello there')
  fireEvent.click(screen.getByRole('button', { name: 'Forward' }))
  fireEvent.click(screen.getByRole('button', { name: 'Save draft' }))
  await waitFor(() =>
    expect(execute).toHaveBeenCalledWith('vault', binding.service, 'createDraft', {
      draft: expect.objectContaining({ attachments: [{ id: 'file-1', parentId: 'message-1' }] }),
    }),
  )
})

it('keeps the newly opened message when an older list refresh finishes', async () => {
  vi.useFakeTimers()
  const binding = props('proton')
  const first = { ...thread, unread: false }
  const second = { ...first, id: 'thread-2', subject: 'Another note' }
  const page = { items: [first, second], nextCursor: null }
  let finish: ((value: typeof page) => void) | undefined
  let pause = false
  execute.mockImplementation(async (_remote, _service, operation, request) => {
    if (operation === 'threads')
      return pause
        ? new Promise<typeof page>((resolve) => {
            finish = resolve
          })
        : page
    if (operation === 'folders') return [{ ...scope, id: 'inbox', name: 'Inbox', role: 'inbox' }]
    if (operation === 'messages') {
      if (request.threadId === first.id) return [message]
      return [
        {
          ...message,
          id: 'message-2',
          threadId: 'thread-2',
          subject: 'Another note',
          bodyText: 'Second message body',
        },
      ]
    }
    return undefined
  })
  try {
    render(<MailView {...binding} />)
    await act(async () => {})
    fireEvent.click(screen.getByRole('button', { name: 'A note' }))
    await act(async () => {})
    expect(screen.getByText('Hello there')).toBeVisible()
    pause = true
    await act(() => vi.advanceTimersByTimeAsync(60_000))
    fireEvent.click(screen.getByRole('button', { name: 'Another note' }))
    await act(async () => {
      finish!(page)
    })
    expect(screen.getByText('Second message body')).toBeVisible()
    expect(screen.queryByText('Hello there')).not.toBeInTheDocument()
  } finally {
    vi.useRealTimers()
  }
})
