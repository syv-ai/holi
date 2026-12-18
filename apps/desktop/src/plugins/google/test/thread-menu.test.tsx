import { act, render, screen } from '@/test/render'
import userEvent from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import { ThreadMenu, type ThreadActions } from '../renderer/thread-menu'

const actions: ThreadActions = {
  setRead: vi.fn(),
  toggleStar: vi.fn(),
  archive: vi.fn(),
  trash: vi.fn(),
  linkToTask: vi.fn(),
  canLinkToTask: true,
  openExternal: vi.fn(),
}

test('retires an open thread menu when retained mail becomes hidden', async () => {
  const user = userEvent.setup()
  const props = {
    thread: {
      id: 'thread-1',
      subject: 'A message',
      webUrl: 'https://mail.google.com/thread-1',
      unread: true,
      starred: false,
      unsubscribeUrl: null,
    },
    actions,
    onOpen: vi.fn(),
    children: <button type="button">Message row</button>,
  }
  const view = render(<ThreadMenu {...props} />)

  await user.pointer({
    target: screen.getByRole('button', { name: 'Message row' }),
    keys: '[MouseRight]',
  })
  expect(await screen.findByRole('menu')).toBeInTheDocument()
  expect(screen.queryByRole('menuitem', { name: 'Open in Gmail' })).not.toBeInTheDocument()

  view.rerender(<ThreadMenu {...props} visible={false} />)
  await act(async () => {})
  expect(screen.queryByRole('menu')).not.toBeInTheDocument()
})
