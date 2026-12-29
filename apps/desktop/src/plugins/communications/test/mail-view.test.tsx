import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@/test/render'
import type { ProviderService } from '@holi/shared'
import type { ServiceProps } from '../renderer/service-cap'
import { MailView } from '../renderer/mail-view'

const { execute } = vi.hoisted(() => ({ execute: vi.fn() }))

vi.mock('../renderer/service-cap', () => ({
  execute,
  createTask: vi.fn(),
  contactSuggestions: vi.fn(async () => []),
}))

vi.mock('@/plugin-api', () => ({
  useHasCapability: () => false,
}))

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

beforeEach(() => execute.mockReset())

describe('MailView', () => {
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
