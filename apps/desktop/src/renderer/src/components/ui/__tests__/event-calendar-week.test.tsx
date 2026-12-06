import { render, screen } from '@/test/render'
import userEvent from '@testing-library/user-event'
import { enGB } from 'date-fns/locale'
import { expect, test } from 'vitest'
import { EventCalendar } from '../event-calendar/event-calendar'
import { EventCalendarNavNext, EventCalendarNavPrev } from '../event-calendar/event-calendar-nav'
import { EventCalendarDayView, EventCalendarWeekView } from '../event-calendar/event-calendar-time-grid'

test('week navigation follows ISO week numbering across the year boundary', async () => {
  const user = userEvent.setup()
  render(
    <EventCalendar defaultView="week" defaultDate={new Date('2020-12-31T12:00:00Z')} timeZone="UTC" weekStartsOn={1} locale={enGB} showWeekNumbers>
      <EventCalendarNavPrev />
      <EventCalendarNavNext />
      <EventCalendarWeekView />
    </EventCalendar>,
  )
  expect(screen.getByText('W53', { exact: true })).toBeVisible()
  await user.click(screen.getByRole('button', { name: 'Next' }))
  expect(screen.getByText('W1', { exact: true })).toBeVisible()
  expect(screen.queryByText('W53', { exact: true })).not.toBeInTheDocument()
  await user.click(screen.getByRole('button', { name: 'Previous' }))
  expect(screen.getByText('W53', { exact: true })).toBeVisible()
})

test.each([['Europe/Copenhagen', 'W1'], ['America/New_York', 'W53']])('week labels use the calendar time zone %s', (timeZone, label) => {
  render(
    <EventCalendar defaultView="week" defaultDate={new Date('2021-01-03T23:30:00Z')} timeZone={timeZone} weekStartsOn={1} locale={enGB} showWeekNumbers>
      <EventCalendarWeekView />
    </EventCalendar>,
  )
  expect(screen.getByText(label, { exact: true })).toBeVisible()
})

test('week numbers can be disabled and enabled without navigating away', () => {
  const date = new Date('2020-12-31T12:00:00Z')
  const { rerender } = render(
    <EventCalendar defaultView="week" defaultDate={date} weekStartsOn={1} showWeekNumbers={false}>
      <EventCalendarWeekView />
    </EventCalendar>,
  )
  expect(screen.queryByText('W53', { exact: true })).not.toBeInTheDocument()
  rerender(
    <EventCalendar defaultView="week" defaultDate={date} weekStartsOn={1} showWeekNumbers>
      <EventCalendarWeekView />
    </EventCalendar>,
  )
  expect(screen.getByText('W53', { exact: true })).toBeVisible()
})

test('day view does not gain a week-number label', () => {
  render(
    <EventCalendar defaultView="day" defaultDate={new Date('2020-12-31T12:00:00Z')} showWeekNumbers>
      <EventCalendarDayView />
    </EventCalendar>,
  )
  expect(screen.queryByText('W53', { exact: true })).not.toBeInTheDocument()
})
