import { render, screen } from '@/test/render'
import userEvent from '@testing-library/user-event'
import { Toaster } from 'sonner'
import { expect, test, vi } from 'vitest'
import { useErrorToast } from '../renderer/use-error-toast'

function ErrorToastHarness() {
  useErrorToast('mail-save-test', 'Could not save this message.', {
    action: { label: 'Retry', onClick: vi.fn() },
  })
  return <Toaster />
}

test('an actionable error toast can be dismissed without taking its action', async () => {
  const user = userEvent.setup()
  render(<ErrorToastHarness />)

  const message = await screen.findByText('Could not save this message.')
  const toast = message.closest('[data-sonner-toast]')
  expect(toast).not.toBeNull()
  const dismiss = toast!.querySelector('button[aria-label*="close" i]')
  expect(dismiss).toBeInstanceOf(HTMLButtonElement)
  if (!(dismiss instanceof HTMLButtonElement)) throw new Error('Toast has no dismiss button')
  dismiss.focus()
  await user.keyboard('{Enter}')

  expect(screen.queryByText('Could not save this message.')).not.toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument()
})
