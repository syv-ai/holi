import userEvent from '@testing-library/user-event'
import { fireEvent, render, screen, within } from '@/test/render'
import { describe, expect, test, vi } from 'vitest'
import { SendLaterDialog } from '../renderer/send-later-dialog'
import { DateField, TimeSelect } from '../renderer/calendar/event-fields'

const clock = vi.hoisted(() => ({ format: '24h' as '12h' | '24h' }))
vi.mock('../renderer/calendar/calendar-settings', () => ({ useTimeFormat: () => clock.format }))

describe('calendar event fields', () => {
  test('selecting a date updates the value and closes the calendar', async () => {
    const onSelect = vi.fn()
    render(<DateField value="2027-01-12" onSelect={onSelect} />)

    fireEvent.click(screen.getByRole('button'))
    const calendar = await screen.findByRole('grid')
    fireEvent.click(within(calendar).getByRole('button', { name: /Friday, January 15th, 2027/ }))

    expect(onSelect).toHaveBeenCalledWith('2027-01-15')
    expect(screen.queryByRole('grid')).not.toBeInTheDocument()
  })

  test.each([
    ['24h', '14:07'],
    ['12h', '2:07 PM'],
  ] as const)('accepts keystrokes between presets in %s', async (format, time) => {
    clock.format = format
    const user = userEvent.setup()
    const onChange = vi.fn()
    render(<TimeSelect id="start-time" value="09:00" onChange={onChange} />)
    const input = screen.getByRole('combobox')
    await user.clear(input)
    await user.type(input, time)
    expect(input).toHaveValue(time)
    await user.tab()
    expect(onChange).toHaveBeenLastCalledWith('14:07')
  })
})

test('scheduling waits for a complete time and uses the correction', async () => {
  const user = userEvent.setup()
  const onSchedule = vi.fn(async () => null)
  render(
    <SendLaterDialog
      open
      title="Send later"
      confirmLabel="Schedule"
      onOpenChange={() => {}}
      onSchedule={onSchedule}
    />,
  )
  const time = screen.getByRole('combobox', { name: 'Time' })
  await user.clear(time)
  await user.type(time, '14:')
  await user.click(screen.getByRole('button', { name: 'Schedule' }))
  expect(onSchedule).not.toHaveBeenCalled()
  await user.clear(time)
  await user.type(time, '14:07')
  await user.click(screen.getByRole('button', { name: 'Schedule' }))
  const expected = new Date()
  expected.setDate(expected.getDate() + 1)
  expected.setHours(14, 7, 0, 0)
  expect(onSchedule).toHaveBeenCalledWith(expected.getTime())
})
