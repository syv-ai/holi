import { expect, test } from 'vitest'
import { render, screen, waitFor } from '@/test/render'
import userEvent from '@testing-library/user-event'
import { MailLabelIndicators } from '../renderer/mail/mail-label-indicators'
import { MAIL_LABELS, MAIL_LABEL_NAMES } from '../shared/mail-labels'

test('all personal mail labels are informational icons with focusable name tooltips', async () => {
  const user = userEvent.setup()
  render(<MailLabelIndicators labels={[...MAIL_LABELS]} visible />)

  const indicators = MAIL_LABELS.map((label) =>
    screen.getByRole('img', { name: MAIL_LABEL_NAMES[label] }),
  )
  expect(indicators).toHaveLength(6)
  await user.tab()
  expect(indicators[0]).toHaveFocus()
  expect(await screen.findByRole('tooltip')).toHaveTextContent(MAIL_LABEL_NAMES[MAIL_LABELS[0]])
})

test('parking mail dismisses its classification tooltip without reopening it on return', async () => {
  const user = userEvent.setup()
  const { rerender } = render(<MailLabelIndicators labels={['fyi']} visible />)
  await user.hover(screen.getByRole('img', { name: 'FYI' }))
  expect(await screen.findByRole('tooltip')).toHaveTextContent('FYI')
  rerender(<MailLabelIndicators labels={['fyi']} visible={false} />)
  await waitFor(() => expect(screen.queryByRole('tooltip')).not.toBeInTheDocument())
  rerender(<MailLabelIndicators labels={['fyi']} visible />)
  expect(screen.queryByRole('tooltip')).not.toBeInTheDocument()
  await user.unhover(screen.getByRole('img', { name: 'FYI' }))
  await user.hover(screen.getByRole('img', { name: 'FYI' }))
  expect(await screen.findByRole('tooltip')).toHaveTextContent('FYI')
})
