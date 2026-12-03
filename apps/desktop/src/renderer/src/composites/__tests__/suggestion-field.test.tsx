import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { expect, test, vi } from 'vitest'

import { Input } from '@/components/ui/input'
import { InputGroup, InputGroupInput } from '@/components/ui/input-group'
import { render, screen } from '@/test/render'

import { SuggestionField } from '../suggestion-field'

const PLACES = ['Café Ada', 'Café Bo']

/** A free-text field, as the event card's location is, that reports Enter. */
function Place({ onEnter = () => undefined }: { onEnter?: (text: string) => void }) {
  const [text, setText] = useState('')
  return (
    <SuggestionField
      label="Places"
      suggestions={PLACES.filter((place) => place !== text && place.includes(text))}
      getKey={(place) => place}
      renderSuggestion={(place) => place}
      onPick={setText}
      highlight="none"
    >
      <Input
        aria-label="Place"
        value={text}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && !event.defaultPrevented) onEnter(text)
        }}
      />
    </SuggestionField>
  )
}

const field = () => screen.getByRole('combobox', { name: 'Place' })

test('Enter keeps the typed text while nothing is highlighted', async () => {
  const user = userEvent.setup()
  const onEnter = vi.fn()
  render(<Place onEnter={onEnter} />)

  await user.type(field(), 'Caf')
  expect(screen.getAllByRole('option')).toHaveLength(2)
  await user.keyboard('{Enter}')

  expect(field()).toHaveValue('Caf')
  expect(onEnter).toHaveBeenCalledWith('Caf')
})

test('the arrows move the highlight and Enter picks it', async () => {
  const user = userEvent.setup()
  const onEnter = vi.fn()
  render(<Place onEnter={onEnter} />)

  await user.type(field(), 'Caf')
  await user.keyboard('{ArrowDown}{ArrowDown}')
  expect(screen.getByRole('option', { name: 'Café Bo' })).toHaveAttribute('aria-selected', 'true')
  await user.keyboard('{Enter}')

  expect(field()).toHaveValue('Café Bo')
  expect(onEnter).not.toHaveBeenCalled()
  expect(screen.queryByRole('listbox')).not.toBeInTheDocument()
})

test('keeps an input-group control identified while it anchors suggestions', async () => {
  const user = userEvent.setup()
  render(
    <InputGroup>
      <SuggestionField
        label="Places"
        suggestions={PLACES}
        getKey={(place) => place}
        renderSuggestion={(place) => place}
        onPick={() => undefined}
        highlight="first"
      >
        <InputGroupInput aria-label="Place" data-slot="input-group-control" />
      </SuggestionField>
    </InputGroup>,
  )

  await user.type(field(), 'Caf')

  expect(field()).toHaveAttribute('data-slot', 'input-group-control')
})

test('Escape closes the list alone, and typing brings it back', async () => {
  const user = userEvent.setup()
  const onEscape = vi.fn()
  render(
    <div onKeyDown={(event) => event.key === 'Escape' && !event.defaultPrevented && onEscape()}>
      <Place />
    </div>,
  )

  await user.type(field(), 'Caf')
  await user.keyboard('{Escape}')

  expect(screen.queryByRole('listbox')).not.toBeInTheDocument()
  expect(field()).toHaveFocus()
  expect(onEscape).not.toHaveBeenCalled()

  await user.type(field(), 'é')
  expect(screen.getByRole('listbox')).toBeInTheDocument()
})
