import { fireEvent, render, screen, within } from '@/test/render'
import { describe, expect, test, vi } from 'vitest'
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

  test('accepts typed off-grid minutes and retains quarter-hour presets', () => {
    const onChange = vi.fn()
    render(<TimeSelect id="start-time" value="09:00" onChange={onChange} />)
    const input = screen.getByRole('combobox')

    expect(input).toHaveAttribute('type', 'text')
    expect(document.getElementById('start-time-presets')?.querySelectorAll('option')).toHaveLength(
      96,
    )

    fireEvent.change(input, { target: { value: '09:07' } })
    expect(onChange).toHaveBeenCalledWith('09:07')
  })

  test('formats typed time and presets in the selected 12-hour clock', () => {
    clock.format = '12h'
    const onChange = vi.fn()
    render(<TimeSelect id="start-time" value="13:00" onChange={onChange} />)
    const input = screen.getByRole('combobox')

    fireEvent.change(input, { target: { value: '1:07 PM' } })

    expect(onChange).toHaveBeenCalledWith('13:07')
    expect(document.getElementById('start-time-presets')?.querySelector('option')?.value).toMatch(
      /12.00 AM/i,
    )
    clock.format = '24h'
  })
})
