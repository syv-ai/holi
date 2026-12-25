import userEvent from '@testing-library/user-event'
import { expect, test } from 'vitest'

import { Toaster } from '@/components/ui/sonner'
import { render, screen, waitFor } from '@/test/render'

import { SaveStatus } from '../save-status'

test('keyboard focus reveals the reason a file is not saved', async () => {
  const user = userEvent.setup()
  render(<SaveStatus kind="held" label="Not saved until it parses" name="config.json" />)

  await user.tab()

  expect(screen.getByLabelText('Not saved until it parses')).toHaveFocus()
  expect(await screen.findByRole('tooltip')).toHaveTextContent('Not saved until it parses')
})

test('a save that lands closes the error of the one that failed', async () => {
  const status = (kind: 'saved' | 'error') => (
    <>
      <Toaster />
      <SaveStatus kind={kind} label={kind} name="config.json" />
    </>
  )
  const { rerender } = render(status('saved'))
  rerender(status('error'))
  expect(await screen.findByText(/config\.json/)).toBeInTheDocument()

  rerender(status('saved'))

  await waitFor(() => expect(screen.queryByText(/config\.json/)).toBeNull())
})
