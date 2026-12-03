import { screen, waitFor } from '@testing-library/react'
import { render } from '@/test/render'
import { expect, test } from 'vitest'
import { Dialog, DialogBody, DialogContent, DialogHeader, DialogTitle } from '../dialog'

test('a dialog opens on its first field, not on the header’s close button', async () => {
  render(
    <Dialog open>
      <DialogContent aria-describedby={undefined}>
        <DialogHeader>
          <DialogTitle>Add an agent</DialogTitle>
        </DialogHeader>
        <DialogBody>
          <input aria-label="Name" />
        </DialogBody>
      </DialogContent>
    </Dialog>,
  )
  await waitFor(() => expect(screen.getByLabelText('Name')).toHaveFocus())
})
