import { expect, test } from 'vitest'
import { render, screen } from '@/test/render'
import userEvent from '@testing-library/user-event'
import { MailLabelIndicators } from '../renderer/mail/mail-label-indicators'
import { MAIL_LABELS, MAIL_LABEL_NAMES } from '../shared/mail-labels'

test('all personal mail labels are informational icons with focusable name tooltips', async () => {
  const user = userEvent.setup()
  render(<MailLabelIndicators labels={[...MAIL_LABELS]} />)

  const indicators = MAIL_LABELS.map((label) =>
    screen.getByRole('img', { name: MAIL_LABEL_NAMES[label] }),
  )
  expect(indicators).toHaveLength(6)
  await user.tab()
  expect(indicators[0]).toHaveFocus()
  expect(await screen.findByRole('tooltip')).toHaveTextContent(MAIL_LABEL_NAMES[MAIL_LABELS[0]])
})
