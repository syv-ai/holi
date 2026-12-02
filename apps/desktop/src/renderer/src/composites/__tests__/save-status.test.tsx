import userEvent from '@testing-library/user-event'
import { expect, test } from 'vitest'

import { render, screen } from '@/test/render'

import { SaveStatus } from '../save-status'

test('keyboard focus reveals the reason a file is not saved', async () => {
  const user = userEvent.setup()
  render(<SaveStatus kind="held" label="Not saved until it parses" name="config.json" />)

  await user.tab()

  expect(screen.getByLabelText('Not saved until it parses')).toHaveFocus()
  expect(await screen.findByRole('tooltip')).toHaveTextContent('Not saved until it parses')
})
