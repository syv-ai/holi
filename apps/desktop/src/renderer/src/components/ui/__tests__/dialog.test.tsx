import { screen, waitFor } from '@testing-library/react'
import { render } from '@/test/render'
import { expect, test } from 'vitest'
import { Dialog, DialogBody, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '../dialog'

function renderDialog(footer: boolean) {
  render(
    <Dialog open>
      <DialogContent aria-describedby={undefined}>
        <DialogHeader>
          <DialogTitle>Add an agent</DialogTitle>
        </DialogHeader>
        <DialogBody>
          <input aria-label="Name" />
        </DialogBody>
        {footer && (
          <DialogFooter>
            <button type="button">Cancel</button>
          </DialogFooter>
        )}
      </DialogContent>
    </Dialog>,
  )
}

test('a dialog opens on its first field, not on the header’s close button', async () => {
  renderDialog(false)
  await waitFor(() => expect(screen.getByLabelText('Name')).toHaveFocus())
})

test('a dialog without a footer has the ✕ as its way out', () => {
  renderDialog(false)
  expect(screen.getByRole('button', { name: 'Close' })).toBeInTheDocument()
})

test('a dialog with a footer leaves its way out to the footer and draws no ✕', () => {
  renderDialog(true)
  expect(screen.getByRole('button', { name: 'Cancel' })).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'Close' })).toBeNull()
})
