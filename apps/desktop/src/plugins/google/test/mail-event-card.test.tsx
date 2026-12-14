import { render, screen } from '@/test/render'
import userEvent from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import { MailEventCard } from '../renderer/mail/mail-event-card'
import type { MailEvent } from '../renderer/mail/use-mail-events'

const event: MailEvent = {
  uid: 'event-1',
  title: 'Planning session',
  start: '2027-01-12T10:00:00Z',
  end: '2027-01-12T11:00:00Z',
  allDay: false,
  floating: false,
  location: null,
  organizer: null,
  recurring: false,
  refusal: null,
  inCalendar: {
    htmlLink: 'https://calendar.google.com/calendar/event?eid=event-1',
    conferenceUrl: 'https://meet.google.com/abc-defg-hij',
  },
}

test('keeps the conference action without a Google Calendar shortcut', async () => {
  const user = userEvent.setup()
  const open = vi.fn(async () => {})
  render(<MailEventCard event={event} clock="24h" add={vi.fn()} open={open} />)

  expect(screen.queryByRole('button', { name: 'Open in Google Calendar' })).not.toBeInTheDocument()
  await user.click(screen.getByRole('button', { name: 'Join meeting' }))
  expect(open).toHaveBeenCalledWith('https://meet.google.com/abc-defg-hij')
})
