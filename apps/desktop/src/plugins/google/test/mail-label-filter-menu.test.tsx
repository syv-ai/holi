import { render, screen } from '@/test/render'
import userEvent from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import { MailLabelFilter } from '../renderer/mail/mail-header'

test('all six personal labels remain available as filters without enabled-label preferences', async () => {
  const select = vi.fn()
  const user = userEvent.setup()
  render(<MailLabelFilter mail={{ label: null, setLabel: select }} visible />)
  await user.click(screen.getByRole('button', { name: 'Personal mail label: All labels' }))
  for (const name of [
    'Reply needed',
    'Action needed',
    'Decision needed',
    'Subscriptions',
    'Notification',
    'FYI',
  ]) {
    expect(screen.getByRole('menuitemradio', { name })).not.toHaveAttribute('data-disabled')
  }
  await user.click(screen.getByRole('menuitemradio', { name: 'FYI' }))
  expect(select).toHaveBeenCalledWith('fyi')
})
