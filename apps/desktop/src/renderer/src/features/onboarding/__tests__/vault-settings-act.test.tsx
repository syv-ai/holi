import { render, screen, within } from '@/test/render'
import userEvent from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import {
  CORE_TRANSFORMS,
  RITUAL_SETTING_DESCRIPTORS,
  SETTINGS_FILE,
  VAULT_SETTING_DEFAULTS,
} from '@holi/shared'
import { VaultSettingsAct } from '../vault-settings-act'

function setup(over: Record<string, unknown> = {}) {
  const onChange = vi.fn()
  const settings = Object.fromEntries(RITUAL_SETTING_DESCRIPTORS.map((d) => [d.key, d.default]))
  render(<VaultSettingsAct settings={{ ...settings, ...over }} onChange={onChange} />)
  return { onChange }
}

test('renders one row per descriptor, in the list’s own order', () => {
  setup()
  const rows = screen.getAllByRole('group')
  expect(rows).toHaveLength(RITUAL_SETTING_DESCRIPTORS.length)
  expect(rows.map((r) => r.getAttribute('data-setting'))).toEqual(
    RITUAL_SETTING_DESCRIPTORS.map((d) => d.key),
  )
})

test('every row says what it is, and the act says where to change them later', () => {
  setup()
  for (const d of RITUAL_SETTING_DESCRIPTORS) {
    const row = screen.getByRole('group', { name: d.label })
    expect(within(row).getByText(d.explanation)).toBeInTheDocument()
  }
  expect(screen.getByText(SETTINGS_FILE)).toBeInTheDocument()
})

test('a toggle reports its key and its new value', async () => {
  const { onChange } = setup()
  const row = screen.getByRole('group', { name: 'Keep a daily note' })
  await userEvent.click(within(row).getByRole('switch'))
  expect(onChange).toHaveBeenCalledWith('dailyNotes', false)
})

test('a choice shows which option is currently selected', () => {
  setup({ colorScheme: 'dark' })
  const row = screen.getByRole('group', { name: 'Appearance' })
  expect(within(row).getByRole('radio', { name: 'Dark' })).toBeChecked()
  expect(within(row).getByRole('radio', { name: 'Light' })).not.toBeChecked()
})

test('a choice reports the option’s value, not its label', async () => {
  const { onChange } = setup()
  const row = screen.getByRole('group', { name: 'Appearance' })
  await userEvent.click(within(row).getByRole('radio', { name: 'Dark' }))
  expect(onChange).toHaveBeenCalledWith('colorScheme', 'dark')
})

test('the transforms are one row of several switches', async () => {
  const { onChange } = setup()
  const row = screen.getByRole('group', { name: 'Run on every commit' })
  expect(within(row).getAllByRole('switch')).toHaveLength(CORE_TRANSFORMS.length)

  await userEvent.click(within(row).getByRole('switch', { name: /Fix links when a file moves/ }))
  expect(onChange).toHaveBeenCalledWith('hooks', {
    relink: false,
    'normalize-md': true,
    'shrink-images': true,
    'memory-index': true,
  })
})

test('a transform switch shows the vault’s current answer', () => {
  setup({ hooks: { ...VAULT_SETTING_DEFAULTS.hooks, relink: false } })
  const row = screen.getByRole('group', { name: 'Run on every commit' })
  expect(within(row).getByRole('switch', { name: /Fix links when a file moves/ })).not.toBeChecked()
  expect(within(row).getByRole('switch', { name: /Tidy markdown/ })).toBeChecked()
})

test('warns about the shared-vault collision on the daily-note row', () => {
  setup()
  const row = screen.getByRole('group', { name: 'Keep a daily note' })
  expect(within(row).getByText(/everyone writes the same file/i)).toBeInTheDocument()
})

test('falls back to the descriptor default when an answer is missing', () => {
  setup({ colorScheme: undefined })
  const row = screen.getByRole('group', { name: 'Appearance' })
  const fallback = RITUAL_SETTING_DESCRIPTORS.find((d) => d.key === 'colorScheme')!
  const label =
    fallback.control.kind === 'choice'
      ? fallback.control.options.find((o) => o.value === VAULT_SETTING_DEFAULTS.colorScheme)!.label
      : ''
  expect(within(row).getByRole('radio', { name: label })).toBeChecked()
})
